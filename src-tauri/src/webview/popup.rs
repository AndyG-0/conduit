use tauri::{command, AppHandle, Manager, WebviewUrl};
use url::Url;

use super::compat::tile_compat_scripts;
use super::policy::{check_navigation, nav_policy};

/// A fresh, process-unique suffix for popup window labels — `tile.id` itself
/// is already taken by the tile's own window/webview, and a second popup
/// triggered before an earlier one closes would otherwise collide on a fixed
/// label.
fn next_popup_label(tile_id: &str) -> String {
    use std::sync::atomic::{AtomicU64, Ordering};
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    format!(
        "{tile_id}-popup-{}",
        COUNTER.fetch_add(1, Ordering::Relaxed)
    )
}

/// An init script for a tile's own (opener) webview that closes that tile's
/// popup window(s) once one of them `postMessage`s the opener — which is how
/// OAuth relay pages (e.g. Google Identity Services' `gis_transform` popup
/// flow) report completion back to the page that opened them.
///
/// This works around a real gap in the installed `wry` (0.55.1): its
/// `WKUIDelegate` never implements `webViewDidClose:`, so neither a same-
/// origin `self.close()` nor a cross-origin `popup.close()` call made by the
/// popup's own JS ever reaches Tauri/wry — the native popup window is simply
/// never told to close, leaving a blank leftover window behind once the
/// relay page has done its job. Listening for the `postMessage` the relay
/// page already sends (that's the whole point of `window.opener`/
/// `window_features` being wired up) and closing the popup from the opener
/// side via `close_tile_popups` sidesteps that gap entirely, rather than
/// depending on WebKit's (missing) close-delegate plumbing.
///
/// Matches on `event.source` (identity of the window that posted the
/// message) rather than `event.origin` (its hostname): wrapping `window.open`
/// to remember every window it hands back, then checking incoming messages
/// against that set, correctly catches a completion message from *any* popup
/// this page opened regardless of which exact host Google (or another SSO
/// provider) happens to serve the relay page from — no need to hardcode or
/// guess that host up front the way an origin allowlist would.
///
/// The tile page is a remote origin, so this `invoke` only works because
/// `capabilities/tile-remote.json` grants it `close_tile_popups`, which takes
/// no arguments: the tile is whichever webview called it.
pub(super) fn popup_close_listener_script() -> &'static str {
    r#"(() => {
  const openedWindows = new Set();
  const nativeOpen = window.open;
  window.open = function (...args) {
    const win = nativeOpen.apply(window, args);
    if (win) openedWindows.add(win);
    return win;
  };
  window.addEventListener('message', (event) => {
    if (openedWindows.has(event.source)) {
      window.__TAURI__.core.invoke('close_tile_popups').catch(() => {});
    }
  });
})();"#
}

/// Whether `url` is Google Identity Services' popup-relay completion page
/// (`https://accounts.google.com/gsi/transform`).
///
/// Confirmed from a captured HAR of a live "Continue with Google" flow: after
/// the user picks an account, the popup does a `POST` (`form_post` response
/// mode) landing on this exact path — Google's own documented internal
/// redirect target for this specific popup flow, not something guessed or
/// reverse-engineered from unrelated behavior. The relay bundle it loads
/// there (`transform_layer_library`) hands the credential to the opener via
/// `window.opener.postMessage(JSON.stringify({params: {type: "authResult",
/// ...}}), targetOrigin)` and then calls `window.close()` on itself once that
/// succeeds — confirmed live via [`popup_opener_shim_script`]; an earlier
/// guess that it called `window.opener.gis.provider.relayCredentialResponse`
/// directly was wrong (kept as a defensive fallback in
/// [`handle_captured_credential`] in case some other flow does use it, but
/// it's never actually been observed). A JS-side `invoke()` from this page
/// can't be relied on to reach Rust either way: it fails with a WebKit "Fetch
/// API cannot load ipc://... access control checks" error (also observed
/// worded as "Not allowed to request resource" / "insecure content"), because
/// it executes in the JS realm of this page's real origin
/// (`accounts.google.com`), which Tauri's IPC transport does not trust the
/// way it trusts the tile's own webview. Detecting this navigation natively,
/// from the Rust side, sidesteps that entirely.
#[cfg(target_os = "macos")]
fn is_gsi_transform_relay(url: &Url) -> bool {
    url.host_str() == Some("accounts.google.com") && url.path() == "/gsi/transform"
}

/// An init script injected into every popup webview that fakes `window.opener`
/// well enough for Google Identity Services' popup relay
/// (`accounts.google.com/gsi/transform`, see [`is_gsi_transform_relay`]) to
/// hand off a completed sign-in, even though the real `window.opener` this
/// popup gets from wry (0.55.1) is `null` — confirmed via a live diagnostic
/// capture, despite the popup being built with `.window_features(features)`
/// sharing the opener's real `WKWebViewConfiguration`. Root-causing that
/// wiring gap looked like it'd mean digging into wry's WKUIDelegate/objc2
/// internals with no guaranteed fix, so this works around it instead.
///
/// Scoped to `accounts.google.com` (checked at the top, a no-op everywhere
/// else) so it can't change behavior for other SSO popups (Facebook, Apple,
/// Microsoft, etc.) that might have their own, different expectations of a
/// real `window.opener`.
///
/// Confirmed live (via a since-removed console-capture script) that Google's
/// relay bundle calls `window.opener.postMessage(JSON.stringify({params:
/// {type: "authResult", ...}}), targetOrigin)`, then `window.close()` once
/// that succeeds — not `window.opener.gis.provider.relayCredentialResponse`
/// as originally guessed, though that hook is kept here too as a harmless,
/// unconfirmed fallback in case some other relay path does use it. Per the
/// `HTML` spec's `[Replaceable]` semantics for `window.opener`, assigning to
/// it creates a shadowing own property rather than mutating internal browser
/// state, so faking it doesn't need any private API.
///
/// The captured `postMessage` call (and any `relayCredentialResponse` call)
/// is stashed on `window.__conduit`, a plain same-realm JS object, rather
/// than `invoke()`d straight to Rust — `invoke()` from inside this popup
/// can't reach Rust at all: the popup is built with `WebviewUrl::External`,
/// so it's showing `accounts.google.com` content from its very first
/// navigation, and WebKit blocks `fetch`-based `ipc://` calls from a page
/// whose origin differs from the app's own trusted origin (see
/// [`is_gsi_transform_relay`]'s doc comment). Rust instead reads
/// `window.__conduit` back natively via `Webview::eval_with_callback`
/// (`evaluateJavaScript:completionHandler:` under the hood on macOS), which
/// isn't subject to that restriction since it never goes through `ipc://` at
/// all — see [`handle_captured_credential`] for the Rust-side relay onto the
/// opener tile's own page. Re-injected fresh at the start of every
/// navigation inside the popup (that's what an initialization script does),
/// so whichever page inside `accounts.google.com` actually performs the
/// handoff gets the fake opener too.
///
/// macOS only. On Windows, wry hands WebView2 the popup via `SetNewWindow`,
/// so `window.opener` is real and the relay's `postMessage` reaches the tile
/// directly. There the fake would shadow the real opener and swallow the
/// message, and wry's `WindowCloseRequested` handler destroys the popup as
/// soon as Google calls `window.close()`, before the capture ever runs.
#[cfg(target_os = "macos")]
fn popup_opener_shim_script() -> &'static str {
    r#"(() => {
  if (window.location.hostname !== 'accounts.google.com') return;
  window.__conduit = { credential: null, postMessagePayload: null };
  const fakeOpener = {
    gis: {
      provider: {
        relayCredentialResponse(credential) {
          try { window.__conduit.credential = credential; } catch (e) {}
        },
      },
    },
    postMessage(data, targetOrigin) {
      try { window.__conduit.postMessagePayload = { data, targetOrigin: String(targetOrigin) }; } catch (e) {}
    },
  };
  try {
    window.opener = fakeOpener;
  } catch (e) {
    try {
      Object.defineProperty(window, 'opener', { configurable: true, get: () => fakeOpener });
    } catch (e2) {}
  }
})();"#
}

/// Parses the JSON string `eval_with_callback` handed back for
/// `window.__conduit` (see [`popup_opener_shim_script`]) and, if the fake
/// opener caught a hand-off, relays it onto the *opener* tile's own webview
/// so Tubi's page actually completes sign-in.
///
/// Two hand-off shapes are relayed, confirmed live:
/// - `postMessagePayload` (the common case): Google's relay bundle called
///   `window.opener.postMessage(data, targetOrigin)`. Re-dispatched on the
///   opener tile as a synthetic `MessageEvent` with `origin` set to
///   `https://accounts.google.com` — what a real cross-window postMessage
///   from the popup would have reported — so whatever `message` listener
///   Tubi's own GSI client library registered on its page (already loaded
///   there for its separate, working inline One Tap/FedCM prompt) sees
///   exactly what it expects, without needing a real `window.opener`.
/// - `credential` (unconfirmed fallback, never actually observed): calls
///   `window.gis.provider.relayCredentialResponse` on the opener's page, in
///   case some other relay path uses that hook instead of `postMessage`.
#[cfg(target_os = "macos")]
fn handle_captured_credential(app: &AppHandle, tile_id: &str, eval_result: &str) {
    let Ok(inner_json) = serde_json::from_str::<serde_json::Value>(eval_result) else {
        return;
    };
    let Some(inner_str) = inner_json.as_str() else {
        return;
    };
    let Ok(mut captured) = serde_json::from_str::<serde_json::Value>(inner_str) else {
        return;
    };

    let credential = captured
        .get_mut("credential")
        .filter(|v| !v.is_null())
        .cloned();
    let post_message_payload = captured
        .get_mut("postMessagePayload")
        .filter(|v| !v.is_null())
        .cloned();

    if credential.is_none() && post_message_payload.is_none() {
        return;
    }

    let Some(opener) = app.get_webview(tile_id) else {
        return;
    };

    if let Some(credential) = credential {
        let relay_script = format!(
            r#"try {{
  if (window.gis && window.gis.provider && window.gis.provider.relayCredentialResponse) {{
    window.gis.provider.relayCredentialResponse({credential});
    console.log('[conduit] relayed captured Google credential to window.gis.provider.relayCredentialResponse');
  }} else {{
    console.warn('[conduit] captured Google credential but window.gis.provider.relayCredentialResponse is not present on this page');
  }}
}} catch (e) {{
  console.error('[conduit] credential relay threw', String(e));
}}"#
        );
        let _ = opener.eval(&relay_script);
    }

    if let Some(payload) = post_message_payload {
        // Real GSI relay data is always a JSON string (see the doc comment
        // above), so pass it through as the MessageEvent's `data` verbatim
        // rather than round-tripping through serde — this only needs to be
        // valid to embed as a JS string literal, not re-parsed as JSON here.
        let data_str = payload
            .get("data")
            .and_then(|v| v.as_str())
            .unwrap_or_default();
        let data_literal = serde_json::to_string(data_str).unwrap_or_else(|_| "\"\"".to_string());
        // The real popup's postMessage would report `event.origin` as
        // `https://accounts.google.com` (the popup's own origin) to
        // whatever listener Tubi's GSI client library registered on its
        // page — dispatching a synthetic MessageEvent with that origin
        // reproduces exactly what that listener would have seen from a
        // real cross-window call, without needing a real window.opener.
        let relay_script = format!(
            r#"try {{
  window.dispatchEvent(new MessageEvent('message', {{ data: {data_literal}, origin: 'https://accounts.google.com' }}));
  console.log('[conduit] relayed captured opener.postMessage payload as a synthetic message event');
}} catch (e) {{
  console.error('[conduit] postMessage relay threw', String(e));
}}"#
        );
        let _ = opener.eval(&relay_script);
    }
}

/// Handles the popup once it reaches [`is_gsi_transform_relay`]: on a
/// deferred thread (matches this codebase's established pattern elsewhere —
/// spawn a thread, hop back onto the main thread rather than doing
/// window/webview work synchronously inside a callback), gives the relay
/// bundle a moment to attempt its `window.opener` hand-off (end-to-end well
/// under 300ms in a captured HAR), then reads back `window.__conduit`
/// (populated by [`popup_opener_shim_script`]) via `eval_with_callback`,
/// hands the result to [`handle_captured_credential`] to relay onto the
/// opener tile, and closes the now-finished popup.
#[cfg(target_os = "macos")]
fn schedule_credential_capture(app: AppHandle, tile_id: String, popup_label: String) {
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(1500));
        let _ = app.clone().run_on_main_thread(move || {
            let Some(popup) = app.get_webview(&popup_label) else {
                close_popups_for_tile(&app, &tile_id);
                return;
            };
            let capture_app = app.clone();
            let capture_tile_id = tile_id.clone();
            let eval_result =
                popup.eval_with_callback("JSON.stringify(window.__conduit || {})", move |result| {
                    handle_captured_credential(&capture_app, &capture_tile_id, &result);
                    close_popups_for_tile(&capture_app, &capture_tile_id);
                });
            if eval_result.is_err() {
                close_popups_for_tile(&app, &tile_id);
            }
        });
    });
}

/// Invoked from `popup_close_listener_script` inside a tile's page once an
/// SSO popup signals completion back to the opener. Takes no tile id from the
/// page: a tile webview's label *is* its tile id (see `launch_tile`), so a
/// page can only ever close its own popups.
#[command]
pub fn close_tile_popups(webview: tauri::Webview) {
    close_popups_for_tile(webview.app_handle(), webview.label());
}

/// Force-closes any popup window(s) opened for `tile_id` via `handle_new_window`
/// (labeled `"{tile_id}-popup-{n}"`). See `popup_close_listener_script`'s doc
/// comment for why this bypasses wry's own close handling instead of relying
/// on it.
fn close_popups_for_tile(app: &AppHandle, tile_id: &str) {
    let prefix = format!("{tile_id}-popup-");
    for (label, window) in app.webview_windows() {
        if label.starts_with(&prefix) {
            let _ = window.close();
        }
    }
}

/// Handles a tile webview's `window.open()` request (Tauri/wry's
/// `on_new_window`). Without a handler installed at all, wry's WKWebView
/// delegate returns `nil` for every popup request, which is indistinguishable
/// on the JS side from the browser blocking it — exactly what Google Identity
/// Services (GSI) logs as `Failed to open popup window ... Maybe blocked by
/// the browser?` for Tubi's "Continue with Google". That failure happens
/// entirely inside WKWebView/wry, before `on_navigation`/`domain_allowed`
/// ever runs, so a disallowed popup target used to fail silently instead of
/// showing up in the Settings "recently blocked" list the way a blocked
/// navigation does.
///
/// Applies the exact same allowlist (`domain_allowed`) used for in-place
/// navigation, through the same `check_navigation`, so a disallowed target is
/// recorded just like a blocked `on_navigation` is, closing that gap; an allowed target gets a real
/// popup window, sharing the tile's own data-directory partition and (macOS)
/// user-agent override so it behaves like an extension of the tile's own
/// webview rather than an isolated browser profile. `window_features(features)`
/// wires up the platform-specific "related to the opener" requirement (shared
/// `WKWebViewConfiguration` on macOS, shared WebView2 environment on Windows,
/// `with_related_view` on Linux) that popup-based OAuth flows rely on for
/// `window.opener`/`postMessage` back to the tile and `window.close()` to
/// work once sign-in finishes.
pub(super) fn handle_new_window(
    app: &AppHandle,
    tile_id: &str,
    allowed_domains: &[String],
    data_dir: &std::path::Path,
    user_agent: Option<&'static str>,
    url: Url,
    features: tauri::webview::NewWindowFeatures,
) -> tauri::webview::NewWindowResponse<tauri::Wry> {
    if !check_navigation(app, tile_id, allowed_domains, &url) {
        return tauri::webview::NewWindowResponse::<tauri::Wry>::Deny;
    }

    let label = next_popup_label(tile_id);
    let policy = nav_policy(app, tile_id, allowed_domains.to_vec());
    #[cfg(target_os = "macos")]
    let popup_tile_id = tile_id.to_string();
    #[cfg(target_os = "macos")]
    let popup_app = app.clone();
    #[cfg(target_os = "macos")]
    let popup_label = label.clone();
    let mut builder = tauri::WebviewWindowBuilder::new(app, &label, WebviewUrl::External(url))
        .title("Conduit")
        .window_features(features)
        .data_directory(data_dir.to_path_buf())
        .on_navigation(move |nav_url| {
            if !policy(nav_url) {
                return false;
            }
            // macOS only: see `popup_opener_shim_script` for why Windows
            // doesn't need (and is broken by) the credential capture.
            #[cfg(target_os = "macos")]
            if is_gsi_transform_relay(nav_url) {
                schedule_credential_capture(
                    popup_app.clone(),
                    popup_tile_id.clone(),
                    popup_label.clone(),
                );
            }
            true
        });
    #[cfg(target_os = "macos")]
    {
        builder = builder.initialization_script(popup_opener_shim_script());
    }
    for script in tile_compat_scripts(user_agent) {
        builder = builder.initialization_script(script);
    }
    if let Some(ua) = user_agent {
        builder = builder.user_agent(ua);
    }

    match builder.build() {
        Ok(window) => {
            #[cfg(debug_assertions)]
            window.open_devtools();
            tauri::webview::NewWindowResponse::Create { window }
        }
        Err(e) => {
            eprintln!("[popup:{tile_id}] failed to create popup window: {e}");
            tauri::webview::NewWindowResponse::Deny
        }
    }
}

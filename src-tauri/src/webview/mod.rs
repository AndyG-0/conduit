mod compat;
pub(crate) mod pip;
pub(crate) mod policy;
pub(crate) mod popup;

use std::sync::Mutex;

use tauri::{
    command, AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, State, Webview,
    WebviewBuilder, WebviewUrl, Window,
};
use url::Url;

use crate::app_config::{AppTile, RegistryState};
use crate::{paths, shortcuts};

use compat::{tile_compat_scripts, tile_user_agent};
use policy::{effective_allowed_domains, nav_policy};
use popup::{handle_new_window, popup_close_listener_script};

pub(crate) use pip::close_pip_if_empty;
pub use pip::toggle_pip;
pub use policy::BlockedDomainsState;

/// The label of the tile currently shown in the main window, if any. A child
/// `Webview` has no OS-reported visibility of its own the way a top-level
/// `Window` does, so this is tracked explicitly rather than queried.
pub type ActiveTileState = Mutex<Option<String>>;

/// Relays user activity from inside a tile's own webview back to Rust, so
/// the screensaver's idle timer (`screensaver.ts`) — which only listens on
/// the launcher page's own `window` — doesn't misread someone actively
/// watching a tile in fullscreen as idle. A tile is a genuinely separate
/// native child `Webview` (see `launch_tile`), not part of the launcher's
/// DOM, so its own input events never reach the launcher page any other
/// way. Throttled client-side to one `invoke` per `THROTTLE_MS`, since
/// `mousemove` alone would otherwise flood IPC; the idle timer only needs a
/// "still active" ping well inside its multi-minute timeout, not a live
/// per-event feed. Mirrors exactly the event set `screensaver.ts`'s own
/// `onActivity` listens for on the launcher side.
fn tile_activity_listener_script() -> String {
    r#"(() => {
  const THROTTLE_MS = 5000;
  let last = 0;
  const report = () => {
    const now = Date.now();
    if (now - last < THROTTLE_MS) return;
    last = now;
    window.__TAURI__.core.invoke('report_tile_activity').catch(() => {});
  };
  window.addEventListener('mousemove', report);
  window.addEventListener('mousedown', report);
  window.addEventListener('keydown', report);
})();"#
        .to_string()
}

/// Invoked from `tile_activity_listener_script`, running inside a tile's own
/// webview, to report user activity there back to the launcher page —
/// otherwise invisible to it, since a tile is a separate native webview with
/// no DOM relationship to the launcher's own `window`. Just re-emits as an
/// event; `screensaver.ts` treats it as an idle-timer reset, the same way it
/// already treats `return-to-grid`.
#[command]
pub fn report_tile_activity(app: AppHandle) {
    let _ = app.emit("tile-activity", ());
}

/// The position/size a tile's child webview should have to fill the main
/// window's content area.
fn tile_bounds(main_window: &Window) -> tauri::Result<(PhysicalPosition<i32>, PhysicalSize<u32>)> {
    Ok((PhysicalPosition::new(0, 0), main_window.inner_size()?))
}

/// A tile's `base_url`, parsed. The settings UI only saves valid URLs, so an
/// error here means a hand-edited `registry.json`; it is returned to the
/// caller rather than panicking.
fn tile_base_url(tile: &AppTile) -> tauri::Result<Url> {
    tile.base_url.parse().map_err(tauri::Error::InvalidUrl)
}

/// The URL a tile's webview is currently showing, if it has one open
/// anywhere (main window or floating in picture-in-picture). Used to resume
/// on the same page when a webview is destroyed and rebuilt across a PiP
/// transition, rather than resetting to the tile's `base_url`.
fn tile_url(app: &AppHandle, id: &str) -> Option<Url> {
    app.get_webview(id).and_then(|w| w.url().ok())
}

/// Embeds (or re-shows) a tile as a child webview filling the main window.
/// The webview is created once and kept alive (hidden, not destroyed) across
/// grid/tile switches so playback/session state survives; `add_child`'s
/// `auto_resize` keeps it filling the main window on later resizes without
/// any manual geometry sync.
///
/// `resume_url` is used instead of the tile's `base_url` when a fresh
/// webview has to be built (rather than reusing an already-open one) — the
/// PiP-exit paths pass the page the tile was actually showing so leaving PiP
/// doesn't reset it back to the tile's home page. Pass `None` for a genuine
/// first launch.
fn launch_tile(
    main_window: &Window,
    app: &AppHandle,
    tile: &AppTile,
    resume_url: Option<Url>,
) -> tauri::Result<()> {
    // Parsed before anything is hidden or closed, so a hand-edited
    // `registry.json` with a bad URL fails cleanly instead of panicking.
    let base_url = tile_base_url(tile)?;
    let (position, size) = tile_bounds(main_window)?;

    let previous = app.state::<ActiveTileState>().lock().unwrap().clone();
    if let Some(previous_id) = previous {
        if previous_id != tile.id {
            if let Some(previous_webview) = app.get_webview(&previous_id) {
                previous_webview.hide()?;
            }
        }
    }

    let mut resume_url = resume_url;
    if let Some(existing) = app.get_webview(&tile.id) {
        if existing.window().label() == "pip" {
            // The tile is currently floating in picture-in-picture. Geometry
            // setters don't reparent a webview between windows (that's the
            // exact class of bug documented on `enter_pip_fallback`), so repositioning
            // it in place here would just corrupt its frame rather than move
            // it. Destroy it and the now-empty "pip" window instead, then
            // fall through to create a fresh instance in the main window
            // below, same as if it had never existed. Capture its current
            // page first so the fresh instance resumes there instead of
            // resetting to base_url.
            resume_url = resume_url.or_else(|| tile_url(app, &tile.id));
            close_tile_window(app, &tile.id);
            close_pip_if_empty(app);
        }
    }

    let webview = if let Some(webview) = app.get_webview(&tile.id) {
        webview.set_auto_resize(true)?;
        webview.set_position(position)?;
        webview.set_size(size)?;
        webview.show()?;
        webview
    } else {
        let url = resume_url.unwrap_or_else(|| base_url.clone());
        let data_dir = paths::data_dir(app)?.join("partitions").join(&tile.id);
        let allowed_domains = effective_allowed_domains(tile, &base_url);
        let user_agent = tile_user_agent(&base_url);

        let popup_tile_id = tile.id.clone();
        let popup_app = app.clone();
        let popup_allowed_domains = allowed_domains.clone();
        let popup_data_dir = data_dir.clone();
        let mut webview_builder = WebviewBuilder::new(&tile.id, WebviewUrl::External(url))
            .data_directory(data_dir)
            .on_navigation(nav_policy(app, &tile.id, allowed_domains))
            .on_new_window(move |url, features| {
                handle_new_window(
                    &popup_app,
                    &popup_tile_id,
                    &popup_allowed_domains,
                    &popup_data_dir,
                    user_agent,
                    url,
                    features,
                )
            })
            .initialization_script(popup_close_listener_script())
            .initialization_script(tile_activity_listener_script());
        for script in tile_compat_scripts(user_agent) {
            webview_builder = webview_builder.initialization_script(script);
        }
        if let Some(ua) = user_agent {
            webview_builder = webview_builder.user_agent(ua);
        }
        main_window.add_child(webview_builder.auto_resize(), position, size)?
    };

    webview.set_focus()?;
    *app.state::<ActiveTileState>().lock().unwrap() = Some(tile.id.clone());
    Ok(())
}

/// Opens (or re-shows) the named tile, embedded in the main window, looked
/// up from the app registry. `async` because creating a tile's child webview
/// for the first time deadlocks on Windows if run synchronously on the
/// invoke handler's thread (wry issue #583).
#[command]
pub async fn launch_app(
    window: Window,
    app: AppHandle,
    registry: State<'_, RegistryState>,
    id: String,
) -> Result<(), String> {
    let tile = registry
        .lock()
        .unwrap()
        .get(&id)
        .cloned()
        .ok_or_else(|| format!("no tile with id {id}"))?;
    launch_tile(&window, &app, &tile, None).map_err(|e| e.to_string())?;
    shortcuts::register(&app)
}

/// The currently-active tile's webview, if any (tracked via `ActiveTileState`
/// rather than queried, since a child `Webview` has no OS-reported
/// visibility of its own).
pub fn visible_tile_webview(app: &AppHandle) -> Option<Webview> {
    let label = app.state::<ActiveTileState>().lock().unwrap().clone()?;
    app.get_webview(&label)
}

/// Reloads whichever tile is currently active. No-op if none is. The
/// primary trigger is the global refresh shortcut
/// (`shortcuts::REFRESH_SHORTCUT`) and the "Refresh" menu item, since tiles
/// run no Conduit JS to call this as a command from inside themselves;
/// exposed as a command too for a possible future UI button.
#[command]
pub fn refresh_active_tile(app: AppHandle) -> Result<(), String> {
    if let Some(webview) = visible_tile_webview(&app) {
        webview.reload().map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Navigates the active tile's webview one step back in its own in-page
/// history. Tauri's `Webview` has no native `back()`/`forward()` (confirmed
/// against the installed tauri crate), so this evaluates the same
/// `history.back()`/`history.forward()` a browser's own back button would
/// run, in-page — the same eval-injection approach `NATIVE_PIP_TOGGLE_SCRIPT`
/// already uses elsewhere in this file. No-op if no tile is active.
#[command]
pub fn navigate_active_tile_back(app: AppHandle) -> Result<(), String> {
    if let Some(webview) = visible_tile_webview(&app) {
        webview.eval("history.back()").map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// See `navigate_active_tile_back`; the forward-history equivalent.
#[command]
pub fn navigate_active_tile_forward(app: AppHandle) -> Result<(), String> {
    if let Some(webview) = visible_tile_webview(&app) {
        webview
            .eval("history.forward()")
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Navigates the active tile's webview back to its registry `base_url`
/// (the "Site Home" menu item — distinct from "Home", which returns to the
/// tile grid via `return_to_grid`) — unlike `refresh_active_tile`, which
/// reloads whatever page is currently showing, this discards it in favor of
/// the tile's own home page.
#[command]
pub fn navigate_active_tile_home(app: AppHandle) -> Result<(), String> {
    let Some(tile) = active_tile(&app) else {
        return Ok(());
    };
    let Some(webview) = visible_tile_webview(&app) else {
        return Ok(());
    };
    let url: Url = tile
        .base_url
        .parse()
        .map_err(|e| format!("tile {} has an invalid base_url: {e}", tile.id))?;
    webview.navigate(url).map_err(|e| e.to_string())
}

/// The tile currently active in the main window, if any, looked up from the
/// app registry via `ActiveTileState`.
fn active_tile(app: &AppHandle) -> Option<AppTile> {
    let label = app.state::<ActiveTileState>().lock().unwrap().clone()?;
    app.state::<RegistryState>()
        .lock()
        .unwrap()
        .get(&label)
        .cloned()
}

/// Closes (destroys) a tile's webview if it's currently loaded, wherever it
/// currently lives (the main window or floating in picture-in-picture). Used
/// when a tile is deleted from the registry, unlike `return_to_grid_impl`
/// which only hides a webview so playback/session state survives.
pub fn close_tile_window(app: &AppHandle, id: &str) {
    if let Some(webview) = app.get_webview(id) {
        let _ = webview.close();
    }
}

/// Immediately resizes the currently-active tile's webview (if any) to fill
/// the main window. `auto_resize` already keeps this in sync on ordinary
/// resizes, but macOS's fullscreen transition animation delays the
/// `Resized` event it relies on, so `window::toggle_fullscreen` calls this
/// directly for an immediate result. No-op while picture-in-picture is
/// active, since then no tile is embedded in the main window at all.
pub fn sync_active_tile_bounds(app: &AppHandle) -> tauri::Result<()> {
    let Some(webview) = visible_tile_webview(app) else {
        return Ok(());
    };
    let Some(main_window) = app.get_window("main") else {
        return Ok(());
    };
    let (position, size) = tile_bounds(&main_window)?;
    webview.set_position(position)?;
    webview.set_size(size)?;
    Ok(())
}

/// Hides whichever tile is currently active (without destroying it, so
/// playback position and session state survive) and returns input focus to
/// the launcher grid.
pub fn return_to_grid_impl(app: &AppHandle) -> tauri::Result<()> {
    let Some(label) = app.state::<ActiveTileState>().lock().unwrap().take() else {
        return Ok(());
    };

    if let Some(main_window) = app.get_window("main") {
        main_window.set_focus()?;
    }

    if let Some(webview) = app.get_webview(&label) {
        webview.set_auto_resize(true)?;
        webview.hide()?;
    }

    Ok(())
}

/// JS-callable entry point for returning to the grid. The primary path is
/// the global back-to-grid shortcut (`shortcuts::register`'s handler), which
/// calls `return_to_grid_impl` directly; this command exists for any
/// programmatic/JS-triggered return.
#[command]
pub fn return_to_grid(app: AppHandle) -> Result<(), String> {
    return_to_grid_impl(&app).map_err(|e| e.to_string())?;
    shortcuts::unregister(&app)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn domains(list: &[&str]) -> Vec<String> {
        list.iter().map(|d| d.to_string()).collect()
    }

    fn tile_with(base_url: &str, allowed_domains: &[&str]) -> AppTile {
        AppTile {
            id: "test".into(),
            name: "Test".into(),
            base_url: base_url.into(),
            allowed_domains: domains(allowed_domains),
            icon_slug: None,
        }
    }

    #[test]
    fn an_invalid_base_url_is_an_error_not_a_panic() {
        let tile = tile_with("not a url", &[]);
        assert!(matches!(
            tile_base_url(&tile),
            Err(tauri::Error::InvalidUrl(_))
        ));
        let tile = tile_with("https://www.netflix.com/", &[]);
        assert_eq!(
            tile_base_url(&tile).unwrap().as_str(),
            "https://www.netflix.com/"
        );
    }

    /// `capabilities/tile-remote.json` has to match every URL a tile page
    /// can be on, or its injected scripts' `invoke`s are silently rejected.
    #[test]
    fn tile_remote_capability_matches_tile_urls() {
        use tauri::utils::acl::capability::Capability;
        let capability: Capability =
            serde_json::from_str(include_str!("../../capabilities/tile-remote.json")).unwrap();
        let urls = capability
            .remote
            .expect("tile-remote needs a remote block")
            .urls;
        let matches = |u: &str| {
            let url = Url::parse(u).unwrap();
            urls.iter().any(|p| {
                p.parse::<tauri::utils::url::UrlPattern>()
                    .unwrap()
                    .test(&url)
            })
        };
        assert!(matches("https://www.netflix.com/browse"));
        assert!(matches("https://espn.com/watch/?q=1#x"));
        assert!(matches("http://192.168.50.50:8096/web/#/home"));
        assert!(matches("https://jellyfin.local:8920/"));
        assert!(!matches("tauri://localhost/"));
    }
}

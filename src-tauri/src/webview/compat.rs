use url::Url;

/// A realistic desktop Safari UA string, applied as an override on macOS to
/// every tile webview. WKWebView's bare default UA is missing the trailing
/// `Version/X Safari/Y` tokens real Safari appends — a known fingerprint
/// that bot/fraud-detection systems (Hulu's, Amazon's) can key on to reject
/// logins using genuinely correct credentials. Hardcoded rather than
/// derived at runtime: Conduit doesn't need a UA-version auto-updater for
/// this, and a string a point-release or two behind current is
/// indistinguishable to any check for "is this a real modern desktop
/// Safari" rather than an exact version match. Bump by hand if this ever
/// stops working.
///
/// macOS-only: Windows' WebView2 already sends its own accurate
/// Chromium-based UA (which these sites already accept in real
/// Chrome/Edge) — overriding it to claim macOS Safari on a Windows engine
/// would be a platform/UA mismatch, plausibly a worse fingerprint than the
/// current default.
#[cfg(target_os = "macos")]
const DESKTOP_SAFARI_USER_AGENT: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) \
    AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15";

/// A desktop Chrome-on-Windows UA string, applied on Windows only to tiles
/// whose site is in `CHROME_USER_AGENT_DOMAINS`. WebView2's default UA ends
/// in `Edg/<version>`, and some players pick their DRM system from the
/// browser *brand* rather than by probing EME. ESPN's Disney player
/// (`client-sdk-configs.bamgrid.com/.../chromium/edge/prod.json`) routes Edge
/// to PlayReady. The license exchange succeeds, but playback then fails with
/// "Error Code 28" in both WebView2 and real Edge. The same stream plays in
/// Chrome, where the player picks Widevine. Hiding PlayReady from
/// `requestMediaKeySystemAccess` didn't change the player's choice, while
/// switching the UA to Chrome in Edge's DevTools made it play immediately.
/// That confirms the brand, not EME support, drives the choice. WebView2
/// ships a working Widevine CDM, so claiming Chrome is truthful about the
/// engine.
///
/// Scoped per-site rather than applied to every Windows tile: Netflix and
/// others already play correctly under the default Edge UA (Netflix via
/// PlayReady, which gets it higher resolutions than Widevine L3 would).
/// Same "a version or two behind is fine" reasoning as
/// `DESKTOP_SAFARI_USER_AGENT`; bump by hand if a site starts rejecting it.
const DESKTOP_CHROME_USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) \
    AppleWebKit/537.36 (KHTML, like Gecko) Chrome/153.0.0.0 Safari/537.36";

/// Sites (matched against a tile's `base_url` host, suffix-matched like
/// `domain_allowed`) that get `DESKTOP_CHROME_USER_AGENT` on Windows. Keyed on
/// host rather than tile id so a user-added ESPN tile gets the fix too.
#[cfg_attr(not(windows), allow(dead_code))]
const CHROME_USER_AGENT_DOMAINS: &[&str] = &["espn.com"];

#[cfg_attr(not(windows), allow(dead_code))]
fn wants_chrome_user_agent(base_url: &Url) -> bool {
    let Some(host) = base_url.host_str() else {
        return false;
    };
    CHROME_USER_AGENT_DOMAINS
        .iter()
        .any(|d| host == *d || host.ends_with(&format!(".{d}")))
}

/// Rewrites `navigator.userAgentData` (UA Client Hints) to match
/// `DESKTOP_CHROME_USER_AGENT`. The UA string override alone was not enough
/// for ESPN: WebView2 still reported `Microsoft Edge` / `Microsoft Edge
/// WebView2` brands, and the player still loaded its Edge config. DevTools'
/// "Chrome - Windows" preset, which did fix it, overrides both the UA string
/// and these brands. The script keeps the engine's real version numbers and
/// platform, swaps the Edge brand for `Google Chrome`, and drops the WebView2
/// brand, so the result looks like the Chrome build the engine matches.
/// Only the JS API is covered; the `Sec-CH-UA` request headers still say
/// Edge, and WebView2 has no API to change them.
const CHROME_CLIENT_HINTS_SCRIPT: &str = r#"(() => {
  const real = navigator.userAgentData;
  if (!real) return;
  const rebrand = (list) =>
    (list || [])
      .filter((b) => !/WebView2/i.test(b.brand))
      .map((b) => (/Microsoft Edge/i.test(b.brand) ? { ...b, brand: 'Google Chrome' } : b));
  const brands = rebrand(real.brands);
  const fake = Object.create(Object.getPrototypeOf(real));
  Object.defineProperties(fake, {
    brands: { value: brands, enumerable: true },
    mobile: { value: real.mobile, enumerable: true },
    platform: { value: real.platform, enumerable: true },
    getHighEntropyValues: {
      value: (hints) =>
        real.getHighEntropyValues(hints).then((v) => {
          const out = { ...v, brands };
          if (v.fullVersionList) out.fullVersionList = rebrand(v.fullVersionList);
          return out;
        }),
    },
    toJSON: { value: () => ({ brands, mobile: real.mobile, platform: real.platform }) },
  });
  Object.defineProperty(Navigator.prototype, 'userAgentData', {
    get: () => fake,
    configurable: true,
  });
  if (window === window.top) {
    console.info('[conduit:ua] userAgentData brands ->', JSON.stringify(brands));
  }
})();"#;

/// Hides WebView2's `window.chrome.webview` from tile pages. Prime Video's
/// web client (`DVWebClient_app`) checks whether `chrome.webview` exists
/// during startup, most likely to detect Amazon's own WebView2-based Windows
/// app. If it does, the client reads `chrome.webview.hostObjects.sync.<...>`
/// inside the player's constructor. Conduit registers no host objects, so
/// that read throws (`Element not found. (0x80070490)`, or a TypeError if
/// only `hostObjects` is hidden). Player setup dies, and the Play button
/// never enables. Real Edge and macOS have no `chrome.webview`, which is why
/// Prime plays there.
///
/// Conduit's own tile scripts still need it. On `https://` pages Tauri's IPC
/// falls back from its custom protocol to wry's
/// `window.ipc.postMessage = s => window.chrome.webview.postMessage(s)`,
/// which reads `chrome.webview` at call time and is always called from
/// Tauri's `sendIpcMessage` (tauri `scripts/ipc-protocol.js`). So the
/// property becomes a getter that returns the real object only when that
/// function is on the call stack, and `undefined` for page code.
///
/// This is a compatibility shim, not a security boundary: a page can get the
/// real object back by naming its own function `sendIpcMessage`. What a page
/// can reach over IPC is decided by the capabilities
/// (`capabilities/tile-remote.json`), not by hiding this.
#[cfg(windows)]
const HIDE_CHROME_WEBVIEW_SCRIPT: &str = r#"(() => {
  const chrome = window.chrome;
  const real = chrome && chrome.webview;
  if (!real) return;
  try {
    Object.defineProperty(chrome, 'webview', {
      configurable: true,
      enumerable: false,
      get() {
        const limit = Error.stackTraceLimit;
        Error.stackTraceLimit = 20;
        const stack = new Error().stack || '';
        Error.stackTraceLimit = limit;
        return /\bsendIpcMessage\b/.test(stack) ? real : undefined;
      },
    });
  } catch (e) {
    console.warn('[conduit:webview] could not hide chrome.webview', e);
  }
  if (window === window.top) {
    console.info('[conduit:webview] chrome.webview hidden:', window.chrome.webview === undefined);
  }
})();"#;

/// Site-compatibility init scripts for every webview belonging to a tile
/// (the tile itself, its PiP copy, and its sign-in popups), given that
/// tile's `tile_user_agent`: `HIDE_CHROME_WEBVIEW_SCRIPT` on Windows, plus
/// `CHROME_CLIENT_HINTS_SCRIPT` when the tile claims to be Chrome so the
/// Client Hints agree with the UA string.
pub(super) fn tile_compat_scripts(user_agent: Option<&str>) -> Vec<&'static str> {
    let mut scripts = Vec::new();
    #[cfg(windows)]
    scripts.push(HIDE_CHROME_WEBVIEW_SCRIPT);
    if user_agent == Some(DESKTOP_CHROME_USER_AGENT) {
        scripts.push(CHROME_CLIENT_HINTS_SCRIPT);
    }
    scripts
}

/// The UA override (if any) for every webview belonging to the tile at
/// `base_url`: the tile itself, its PiP copy, and its sign-in popups.
pub(super) fn tile_user_agent(base_url: &Url) -> Option<&'static str> {
    #[cfg(target_os = "macos")]
    {
        let _ = base_url;
        Some(DESKTOP_SAFARI_USER_AGENT)
    }
    #[cfg(windows)]
    {
        wants_chrome_user_agent(base_url).then_some(DESKTOP_CHROME_USER_AGENT)
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        let _ = base_url;
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn client_hints_script_only_accompanies_the_chrome_user_agent() {
        let has_hints = |ua| tile_compat_scripts(ua).contains(&CHROME_CLIENT_HINTS_SCRIPT);
        assert!(has_hints(Some(DESKTOP_CHROME_USER_AGENT)));
        assert!(!has_hints(Some("Mozilla/5.0 (Macintosh)")));
        assert!(!has_hints(None));
    }

    #[test]
    fn chrome_user_agent_applies_to_espn_hosts_only() {
        let wants = |u: &str| wants_chrome_user_agent(&Url::parse(u).unwrap());
        assert!(wants("https://www.espn.com/"));
        assert!(wants("https://espn.com/watch/"));
        assert!(!wants("https://www.netflix.com/"));
        assert!(!wants("https://espn.com.evil.tld/"));
        assert!(!wants("https://notespn.com/"));
    }
}

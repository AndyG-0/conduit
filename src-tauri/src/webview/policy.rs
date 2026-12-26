use std::collections::{BTreeSet, HashMap};
use std::sync::Mutex;

use tauri::{command, AppHandle, Manager, Runtime};
use url::Url;

use crate::app_config::AppTile;

/// Hosts blocked by `domain_allowed` since launch, per tile, surfaced to the
/// user instead of only a terminal log line. No amount of hardcoded
/// allowlist entries can anticipate every streaming/device service's login
/// or anti-fraud domains — this is the general-purpose escape hatch: when a
/// new site's auth flow gets silently blocked, the user sees exactly which
/// host it was and can allow it from Settings, without needing a code change
/// or an app update. Not persisted — it's a per-session diagnostic aid, not
/// a permanent record, and clears naturally on relaunch.
pub type BlockedDomainsState = Mutex<HashMap<String, BTreeSet<String>>>;

fn record_blocked<R: Runtime>(app: &AppHandle<R>, tile_id: &str, host: &str) {
    app.state::<BlockedDomainsState>()
        .lock()
        .unwrap()
        .entry(tile_id.to_string())
        .or_default()
        .insert(host.to_string());
}

/// Hosts a tile's webview has tried to navigate to and been blocked from,
/// since launch — for the Settings UI's "recently blocked" list.
#[command]
pub fn list_blocked_domains(app: AppHandle, tile_id: String) -> Vec<String> {
    app.state::<BlockedDomainsState>()
        .lock()
        .unwrap()
        .get(&tile_id)
        .map(|domains| domains.iter().cloned().collect())
        .unwrap_or_default()
}

/// Clears one recorded blocked domain for a tile — called after the user
/// either allows it (it's now in `allowed_domains`, so it'll never be
/// recorded as blocked again) or dismisses it.
#[command]
pub fn dismiss_blocked_domain(app: AppHandle, tile_id: String, domain: String) {
    if let Some(domains) = app
        .state::<BlockedDomainsState>()
        .lock()
        .unwrap()
        .get_mut(&tile_id)
    {
        domains.remove(&domain);
    }
}

/// Identity/SSO hosts allowed across every tile, in addition to each tile's
/// own `allowed_domains`. Login flows for several services (Hulu/Disney+/
/// ESPN's shared Disney identity, YouTube TV's Google login, Tubi's
/// Facebook/Apple sign-in) redirect through one of these. Cable-provider
/// "TV Everywhere" logins redirect through too many variable third-party
/// domains to hardcode here — a user hitting one of those can add the
/// specific domain to that tile's allowed list through Settings.
pub const COMMON_SSO_DOMAINS: &[&str] = &[
    "accounts.google.com",
    "appleid.apple.com",
    "login.live.com",
    "facebook.com",
];

/// Third-party CAPTCHA/bot-challenge widget hosts, allowed across every tile
/// alongside `COMMON_SSO_DOMAINS`. Confirmed necessary via live navigation
/// logging plus a 403 on the resulting authenticate request: Hulu's login
/// embeds an invisible Google reCAPTCHA Enterprise challenge
/// (`www.google.com/recaptcha/enterprise/anchor?...`) in an iframe
/// navigation that `on_navigation` was silently blocking (`google.com` was
/// in neither Hulu's `allowed_domains` nor `COMMON_SSO_DOMAINS`). With the
/// challenge iframe never loading, the login request never gets a valid
/// captcha token and the site rejects it — indistinguishable, from the
/// user's side, from a genuinely wrong password. `www.google.com` is listed
/// (not the bare `google.com` suffix already used for SSO) to avoid opening
/// every Google property to every tile; `gstatic.com` and `recaptcha.net`
/// are reCAPTCHA's asset/challenge-frame host and regional fallback
/// respectively, and are safe to allow by suffix since neither hosts
/// anything sensitive beyond the widget itself.
pub const COMMON_CAPTCHA_DOMAINS: &[&str] = &["www.google.com", "gstatic.com", "recaptcha.net"];

/// `allowed_domains` plus the tile's own `base_url` host — the set actually
/// checked at navigation time. Callers never need to (and the settings UI no
/// longer asks users to) list a tile's own domain explicitly: a tile can
/// always navigate within its own site, and `allowed_domains` becomes purely
/// additive, for the rarer case of a tile whose login/playback flow crosses
/// onto a *different* domain the built-in `COMMON_SSO_DOMAINS` list doesn't
/// already cover.
pub(super) fn effective_allowed_domains(tile: &AppTile, base_url: &Url) -> Vec<String> {
    let mut domains = tile.allowed_domains.clone();
    if let Some(host) = base_url.host_str() {
        domains.push(host.to_string());
    }
    domains
}

/// True if `url`'s host is one of `allowed` (or `COMMON_SSO_DOMAINS`/
/// `COMMON_CAPTCHA_DOMAINS`), or a subdomain of one of them. Suffix-matched,
/// not substring-matched, so `netflix.com.evil.tld` is correctly rejected.
///
/// `about:` URLs (e.g. `about:blank`, `about:srcdoc`) are always allowed:
/// `Url::host_str()` returns `None` for them, so without this carve-out
/// they'd be indistinguishable from a real blocked host below. They carry no
/// host and can't fetch anything on their own, so blocking them has no
/// security value — but login/anti-fraud flows commonly navigate a hidden
/// iframe to `about:blank` first for isolation, and blocking that silently
/// breaks the flow the same way the missing reCAPTCHA host once did for Hulu.
pub fn domain_allowed(url: &Url, allowed: &[String]) -> bool {
    if url.scheme() == "about" {
        return true;
    }
    let Some(host) = url.host_str() else {
        return false;
    };
    let matches = |domain: &str| host == domain || host.ends_with(&format!(".{domain}"));
    allowed.iter().any(|d| matches(d))
        || COMMON_SSO_DOMAINS.iter().any(|d| matches(d))
        || COMMON_CAPTCHA_DOMAINS.iter().any(|d| matches(d))
}

/// `domain_allowed`, plus recording a blocked host for the Settings
/// "recently blocked" list. The one navigation check every webview a tile
/// owns (the tile, its PiP copy, its popups) goes through.
pub(super) fn check_navigation<R: Runtime>(
    app: &AppHandle<R>,
    tile_id: &str,
    allowed: &[String],
    url: &Url,
) -> bool {
    let ok = domain_allowed(url, allowed);
    if !ok {
        if let Some(host) = url.host_str() {
            record_blocked(app, tile_id, host);
        }
    }
    ok
}

/// An `on_navigation` handler for one of `tile_id`'s webviews: runs
/// [`check_navigation`] against `allowed`.
pub(super) fn nav_policy(
    app: &AppHandle,
    tile_id: &str,
    allowed: Vec<String>,
) -> impl Fn(&Url) -> bool + Send + 'static {
    let app = app.clone();
    let tile_id = tile_id.to_string();
    move |url: &Url| check_navigation(&app, &tile_id, &allowed, url)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn domains(list: &[&str]) -> Vec<String> {
        list.iter().map(|d| d.to_string()).collect()
    }

    #[test]
    fn allows_exact_and_subdomain_matches() {
        let allowed = domains(&["netflix.com"]);
        assert!(domain_allowed(
            &Url::parse("https://netflix.com/").unwrap(),
            &allowed
        ));
        assert!(domain_allowed(
            &Url::parse("https://www.netflix.com/").unwrap(),
            &allowed
        ));
        assert!(domain_allowed(
            &Url::parse("https://api.netflix.com/x").unwrap(),
            &allowed
        ));
    }

    #[test]
    fn rejects_suffix_confusion_and_unrelated_domains() {
        let allowed = domains(&["netflix.com"]);
        assert!(!domain_allowed(
            &Url::parse("https://netflix.com.evil.tld/").unwrap(),
            &allowed
        ));
        assert!(!domain_allowed(
            &Url::parse("https://hulu.com/").unwrap(),
            &allowed
        ));
    }

    #[test]
    fn allows_common_sso_domains_regardless_of_tile() {
        let allowed = domains(&["netflix.com"]);
        assert!(domain_allowed(
            &Url::parse("https://accounts.google.com/signin").unwrap(),
            &allowed
        ));
        assert!(domain_allowed(
            &Url::parse("https://appleid.apple.com/auth").unwrap(),
            &allowed
        ));
    }

    #[test]
    fn allows_common_captcha_domains_regardless_of_tile() {
        let allowed = domains(&["netflix.com"]);
        assert!(domain_allowed(
            &Url::parse("https://www.google.com/recaptcha/enterprise/anchor").unwrap(),
            &allowed
        ));
        assert!(domain_allowed(
            &Url::parse("https://www.gstatic.com/recaptcha/releases/foo.js").unwrap(),
            &allowed
        ));
        assert!(domain_allowed(
            &Url::parse("https://recaptcha.net/recaptcha/api2/anchor").unwrap(),
            &allowed
        ));
        assert!(!domain_allowed(
            &Url::parse("https://google.com/search").unwrap(),
            &allowed
        ));
    }

    #[test]
    fn a_tiles_own_domains_do_not_leak_to_another_tile() {
        let hulu_allowed = domains(&["hulu.com", "disney.com"]);
        assert!(!domain_allowed(
            &Url::parse("https://www.netflix.com/").unwrap(),
            &hulu_allowed
        ));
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
    fn check_navigation_records_only_blocked_hosts() {
        let app = tauri::test::mock_app();
        app.manage(BlockedDomainsState::default());
        let allowed = domains(&["netflix.com"]);
        let check = |u: &str| {
            check_navigation(app.handle(), "netflix", &allowed, &Url::parse(u).unwrap())
        };
        assert!(check("https://www.netflix.com/browse"));
        assert!(!check("https://ads.example.com/track?token=1"));
        let blocked = app.state::<BlockedDomainsState>();
        let blocked = blocked.lock().unwrap();
        let hosts: Vec<&str> = blocked["netflix"].iter().map(String::as_str).collect();
        assert_eq!(hosts, ["ads.example.com"]);
    }

    #[test]
    fn effective_allowed_domains_includes_base_url_host_automatically() {
        let tile = tile_with("http://192.168.50.50:3000/", &[]);
        let base_url = Url::parse(&tile.base_url).unwrap();
        let effective = effective_allowed_domains(&tile, &base_url);
        assert!(domain_allowed(&base_url, &effective));
    }

    #[test]
    fn effective_allowed_domains_still_includes_manual_extras() {
        let tile = tile_with("https://www.hulu.com/", &["disney.com"]);
        let base_url = Url::parse(&tile.base_url).unwrap();
        let effective = effective_allowed_domains(&tile, &base_url);
        assert!(domain_allowed(
            &Url::parse("https://www.disney.com/login").unwrap(),
            &effective
        ));
    }
}

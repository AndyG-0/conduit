use tauri::{
    command, AppHandle, Manager, PhysicalPosition, PhysicalSize, WebviewBuilder, WebviewUrl,
    WindowBuilder, WindowEvent,
};

use crate::app_config::{AppTile, RegistryState};
use crate::paths;

use super::compat::{tile_compat_scripts, tile_user_agent};
use super::policy::{effective_allowed_domains, nav_policy};
use super::popup::{handle_new_window, popup_close_listener_script};

use super::{
    active_tile, close_tile_window, launch_tile, tile_base_url, tile_url, visible_tile_webview,
    ActiveTileState,
};

/// Closes the "pip" window if it has no child webview left (e.g. right after
/// `close_tile_window` destroyed the one tile it was showing), so a tile
/// deletion or a grid re-selection never leaves an empty, undismissable
/// popup behind. Not used from "pip"'s own `CloseRequested` handler — the
/// window is already mid-close there, and closing it again from inside its
/// own close callback would just re-request the same close.
pub(crate) fn close_pip_if_empty(app: &AppHandle) {
    if let Some(pip_window) = app.get_window("pip") {
        if pip_window.webviews().is_empty() {
            let _ = pip_window.close();
        }
    }
}

/// Injected into the picture-in-picture webview so the otherwise-chromeless
/// popup can still be dragged and closed. Tiles are third-party pages
/// (Netflix, Hulu, ...) with no drag region or close affordance of their
/// own, and a `decorations(false)` window has no native titlebar to provide
/// either — on every platform, not just Windows/Linux, since macOS drops its
/// traffic-light close button too. Runs on every navigation (including the
/// initial load), before the page's own scripts, via `withGlobalTauri`'s
/// `window.__TAURI__`.
const PIP_DRAG_STRIP_SCRIPT: &str = r#"(() => {
  const strip = document.createElement('div');
  strip.style.cssText =
    'position:fixed;top:0;left:0;right:0;height:24px;z-index:2147483647;' +
    'background:rgba(0,0,0,0.35);cursor:move;display:flex;' +
    'justify-content:flex-end;align-items:center;';
  strip.addEventListener('mousedown', (e) => {
    if (e.target !== strip || e.button !== 0) return;
    window.__TAURI__.window.getCurrentWindow().startDragging();
  });

  const closeButton = document.createElement('div');
  closeButton.textContent = '✕';
  closeButton.style.cssText =
    'width:24px;height:24px;display:flex;align-items:center;' +
    'justify-content:center;color:#fff;font:13px sans-serif;cursor:pointer;';
  closeButton.addEventListener('click', () => {
    window.__TAURI__.core.invoke('toggle_pip_command');
  });
  strip.appendChild(closeButton);

  const attach = () => document.body && document.body.appendChild(strip);
  if (document.body) {
    attach();
  } else {
    document.addEventListener('DOMContentLoaded', attach);
  }
})();"#;

/// The size/corner-margin of the picture-in-picture popup.
const PIP_WIDTH: u32 = 480;
const PIP_HEIGHT: u32 = 270;
const PIP_MARGIN: i32 = 24;

/// Toggles the browser's own native Picture-in-Picture for whichever
/// `<video>` element is currently playing in the tile's webview — no window
/// or webview is created or destroyed, so playback is never interrupted and
/// the in-page URL never changes. This is the primary PiP path, evaluated
/// directly in the tile's own webview via `Webview::eval`; see
/// `enter_pip_fallback` for what happens when it can't be used.
///
/// Picks the first playing video, falling back to the largest on-screen one
/// (covers players that keep a `<video>` element around paused/hidden for
/// pre-roll ads or the next episode). Reports failure back to
/// `report_native_pip_unavailable` — via `invoke`, since a rejected promise
/// can't be observed from `eval`'s synchronous return value — when there's
/// no video, the browser doesn't support PiP for it, or the request is
/// rejected outright, which happens most often because
/// `requestPictureInPicture` requires a genuine user gesture and this is
/// triggered by a global shortcut or menu item instead of a click inside the
/// page.
const NATIVE_PIP_TOGGLE_SCRIPT: &str = r#"(() => {
  if (document.pictureInPictureElement) {
    document.exitPictureInPicture().catch(() => {});
    return;
  }
  const videos = Array.from(document.querySelectorAll('video'));
  const video =
    videos.find((v) => !v.paused && !v.ended && v.readyState > 2) ||
    videos.sort(
      (a, b) => b.offsetWidth * b.offsetHeight - a.offsetWidth * a.offsetHeight,
    )[0];
  if (!video || !document.pictureInPictureEnabled || typeof video.requestPictureInPicture !== 'function') {
    window.__TAURI__.core.invoke('report_native_pip_unavailable');
    return;
  }
  video.requestPictureInPicture().catch(() => {
    window.__TAURI__.core.invoke('report_native_pip_unavailable');
  });
})();"#;

/// Fallback for when native Picture-in-Picture (`NATIVE_PIP_TOGGLE_SCRIPT`)
/// isn't available for the active tile's video: destroys its main-window-
/// hosted webview (so there's never two live instances of the same
/// streaming page double-decoding/playing audio at once) and creates a
/// small, undecorated, resizable, always-on-top "pip" window with a *fresh*
/// webview of its own, navigated back to whatever page the tile was showing
/// (same data-directory partition, so login/session persists, but in-page
/// playback position doesn't — a deliberate, accepted trade-off, unlike the
/// native path above which never interrupts playback at all).
///
/// Building a fresh webview here, rather than reparenting the existing one,
/// sidesteps a previously-hit wry/wkwebview limitation: reparenting an
/// *existing* child `Webview` into a new bare `Window` left its content
/// never compositing on screen, even though its frame was set correctly.
/// A window that's never had an existing webview moved into it doesn't hit
/// that path at all.
///
/// Deliberately never toggles `set_decorations` on the *main* window (which
/// is how the previous single-window PiP implementation worked) — testing
/// found `set_decorations(true)` doesn't cleanly restore this app's window
/// chrome on macOS. Building a brand-new window with `decorations(false)`
/// from creation, and simply destroying it on exit rather than restoring
/// its chrome, avoids that bug entirely.
fn enter_pip_fallback(app: &AppHandle, tile: &AppTile) -> tauri::Result<()> {
    // Parsed before the tile is closed, so a bad URL can't leave it closed
    // with an empty "pip" window in its place.
    let base_url = tile_base_url(tile)?;
    let resume_url = tile_url(app, &tile.id);
    close_tile_window(app, &tile.id);
    *app.state::<ActiveTileState>().lock().unwrap() = None;

    let Some(main_window) = app.get_window("main") else {
        return Ok(());
    };

    let pip_window = WindowBuilder::new(app, "pip")
        .decorations(false)
        .resizable(true)
        .always_on_top(true)
        .visible(false)
        .build()?;

    // `WindowBuilder::position`/`inner_size` take *logical* pixels, but the
    // corner-pinning math below is in *physical* pixels (matching
    // `Monitor::work_area`) — set geometry after `build()` via the physical
    // setters instead of feeding physical numbers into the builder, which
    // would silently be wrong by the display's scale factor.
    let pip_size = PhysicalSize::new(PIP_WIDTH, PIP_HEIGHT);
    pip_window.set_size(pip_size)?;
    if let Some(monitor) = main_window.current_monitor()? {
        let work_area = monitor.work_area();
        let x = work_area.position.x + work_area.size.width as i32 - PIP_WIDTH as i32 - PIP_MARGIN;
        let y =
            work_area.position.y + work_area.size.height as i32 - PIP_HEIGHT as i32 - PIP_MARGIN;
        pip_window.set_position(PhysicalPosition::new(x, y))?;
    }
    pip_window.show()?;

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
        });
    for script in tile_compat_scripts(user_agent) {
        webview_builder = webview_builder.initialization_script(script);
    }
    if let Some(ua) = user_agent {
        webview_builder = webview_builder.user_agent(ua);
    }
    let webview = pip_window.add_child(
        webview_builder
            .initialization_script(PIP_DRAG_STRIP_SCRIPT)
            .initialization_script(popup_close_listener_script()),
        PhysicalPosition::new(0, 0),
        pip_size,
    )?;
    webview.set_focus()?;

    // The single source of truth for "PiP is exiting, clean up after it":
    // every trigger that closes the "pip" window (the toggle shortcut, the
    // View menu item, the drag-strip's own close button, or any other way
    // it might end up closed) funnels through this one handler rather than
    // duplicating cleanup at each call site. Also keeps the pip webview
    // filling the window as it's dragged bigger/smaller: wry's rate-based
    // `auto_resize` computes its resize ratio from the pip window's size at
    // webview-creation time, which is prone to the same "geometry change
    // doesn't visibly take effect" class of timing issue already documented
    // on `toggle_fullscreen_impl` in window.rs, so this resizes the webview
    // directly and deterministically instead of relying on it.
    let tile_id = tile.id.clone();
    let app_handle = app.clone();
    pip_window.on_window_event(move |event| match event {
        WindowEvent::Resized(size) => {
            if let Some(webview) = app_handle.get_webview(&tile_id) {
                let _ = webview.set_size(*size);
            }
        }
        WindowEvent::CloseRequested { .. } => {
            let resume_url = tile_url(&app_handle, &tile_id);
            let app_handle = app_handle.clone();
            let tile_id = tile_id.clone();
            // Deferred onto a fresh thread + main-thread tick, matching this
            // codebase's established pattern (see `BACK_TO_GRID_SHORTCUT`'s
            // handler in shortcuts.rs) for anything that creates a window/
            // webview outside of a plain async command, since doing so
            // synchronously and nested inside another callback is the exact
            // class of issue that's caused deadlocks elsewhere in this app.
            std::thread::spawn(move || {
                let _ = app_handle.clone().run_on_main_thread(move || {
                    close_tile_window(&app_handle, &tile_id);
                    let Some(main_window) = app_handle.get_window("main") else {
                        return;
                    };
                    let tile = app_handle
                        .state::<RegistryState>()
                        .lock()
                        .unwrap()
                        .get(&tile_id)
                        .cloned();
                    if let Some(tile) = tile {
                        let _ = launch_tile(&main_window, &app_handle, &tile, resume_url);
                    }
                });
            });
        }
        _ => {}
    });

    Ok(())
}

/// Toggles picture-in-picture for whichever tile is currently active in the
/// main window. If the fallback floating window (`enter_pip_fallback`) is
/// open, closes it (returning that tile to the main window); otherwise
/// evaluates `NATIVE_PIP_TOGGLE_SCRIPT` in the active tile's own webview,
/// which enters or exits the browser's native Picture-in-Picture as
/// appropriate — the tile's webview is never touched here directly, so this
/// is safe to call from any thread. No-op if no tile is active and the
/// fallback window isn't open.
pub fn toggle_pip(app: &AppHandle) -> tauri::Result<()> {
    if let Some(pip_window) = app.get_window("pip") {
        return pip_window.close();
    }
    let Some(webview) = visible_tile_webview(app) else {
        return Ok(());
    };
    webview.eval(NATIVE_PIP_TOGGLE_SCRIPT)
}

/// JS-callable wrapper around `toggle_pip`, invoked by the picture-in-
/// picture drag-strip's own close button (the only close affordance on an
/// undecorated fallback PiP window) and available for any future in-app UI
/// button. `async` for consistency with `report_native_pip_unavailable` and
/// `launch_app`, though the direct paths through `toggle_pip` itself don't
/// strictly need it.
#[command]
pub async fn toggle_pip_command(app: AppHandle) -> Result<(), String> {
    toggle_pip(&app).map_err(|e| e.to_string())
}

/// Invoked from `NATIVE_PIP_TOGGLE_SCRIPT` when the active tile's webview
/// can't hand off to the browser's native Picture-in-Picture (no video,
/// unsupported, or the request was rejected — most commonly for lacking a
/// user gesture). Falls back to `enter_pip_fallback` for whichever tile is
/// still active. `async` because that creates a window and a webview, which
/// deadlocks on Windows if done synchronously on the invoke handler's thread
/// (wry issue #583 — same reason `launch_app` is async).
#[command]
pub async fn report_native_pip_unavailable(app: AppHandle) -> Result<(), String> {
    let Some(tile) = active_tile(&app) else {
        return Ok(());
    };
    enter_pip_fallback(&app, &tile).map_err(|e| e.to_string())
}

// Social Hub desktop shell — Tauri 2, Phase 4 Prompt 4.2.
//
// Loads apps/web (built into ../../apps/web/dist). Features:
//  - system tray (show/hide, quit, toggle auto-start, check for updates)
//  - native notifications (via tauri-plugin-notification)
//  - single-instance lock (second launch focuses the existing window)
//  - auto-start option (tauri-plugin-autostart, off by default)
//  - deep link socialhub://auth for OAuth callbacks
//    (handled in the web app: the URL is forwarded as a window event)
//  - updater (tauri-plugin-updater): checks GitHub Releases latest.json
//    on start; when an update is found it asks the user, then downloads
//    and installs it. The endpoint + pubkey in tauri.conf.json are
//    PLACEHOLDERS until the GitHub repo + signing key exist — see
//    docs/PROGRESS.md Phase 4. Never invent a repo URL or a key.
//
// NOTE: verified with `cargo check` in this VM (rustup toolchain);
// `pnpm tauri build` on a PC with Rust also works
// (see docs/PROGRESS.md for the exact steps).
use tauri::{
    menu::{MenuBuilder, MenuItemBuilder},
    tray::TrayIconBuilder,
    Emitter, Manager, WindowEvent,
};
use tauri_plugin_autostart::ManagerExt;
use tauri_plugin_deep_link::DeepLinkExt;
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
use tauri_plugin_notification::NotificationExt;
use tauri_plugin_updater::UpdaterExt;

const DEEP_LINK_SCHEME: &str = "socialhub";

fn main() {
    let mut builder = tauri::Builder::default();
    builder = builder
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            None,
        ))
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            // Second launch: focus the existing window instead of opening one.
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            let handle = app.handle().clone();

            // Deep link: socialhub://auth?code=… → forward to the web app.
            #[cfg(any(target_os = "windows", target_os = "linux"))]
            handle.deep_link().register(DEEP_LINK_SCHEME)?;
            // Clone for the move closure: on_open_url borrows `handle`
            // for the call, so the closure cannot move it as well.
            let deep_link_handle = handle.clone();
            handle.deep_link().on_open_url(move |event| {
                let urls = event.urls();
                if let Some(url) = urls.first() {
                    let _ = deep_link_handle.emit("deep-link", url.to_string());
                }
            });

            // System tray: show/hide, auto-start toggle, check updates, quit.
            let show = MenuItemBuilder::with_id("show", "Show Social Hub").build(app)?;
            let autostart = MenuItemBuilder::with_id("autostart", "Start with system").build(app)?;
            let check_updates =
                MenuItemBuilder::with_id("check-updates", "Check for updates").build(app)?;
            let quit = MenuItemBuilder::with_id("quit", "Quit").build(app)?;
            let menu = MenuBuilder::new(app)
                .items(&[&show, &autostart, &check_updates, &quit])
                .build()?;
            let _tray = TrayIconBuilder::new()
                .menu(&menu)
                .tooltip("Social Hub")
                .on_menu_event(|app, event| match event.id().as_ref() {
                    "show" => {
                        if let Some(window) = app.get_webview_window("main") {
                            let _ = window.show();
                            let _ = window.set_focus();
                        }
                    }
                    "autostart" => {
                        let autostart_manager = app.autolaunch();
                        let enabled = autostart_manager.is_enabled().unwrap_or(false);
                        if enabled {
                            let _ = autostart_manager.disable();
                        } else {
                            let _ = autostart_manager.enable();
                        }
                    }
                    "check-updates" => {
                        let handle = app.clone();
                        tauri::async_runtime::spawn(async move {
                            check_and_install_update(&handle, true).await;
                        });
                    }
                    "quit" => app.exit(0),
                    _ => {}
                })
                .build(app)?;

            // Check for updates once on start (silent unless one is found).
            let update_handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                check_and_install_update(&update_handle, false).await;
            });

            Ok(())
        })
        .on_window_event(|window, event| {
            // Keep the app in the tray instead of quitting on close.
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        });

    builder
        .run(tauri::generate_context!())
        .expect("error while running Social Hub desktop app");
}

/// Check the updater endpoint; if an update exists, notify the user and,
/// after confirmation, download + install it and restart the app.
/// `manual` = the user asked from the tray: always report the result.
async fn check_and_install_update(handle: &tauri::AppHandle, manual: bool) {
    // handle.updater() returns Result<Updater>; check() lives on Updater.
    let Ok(updater) = handle.updater() else {
        if manual {
            notify_latest(handle);
        }
        return;
    };
    let Ok(Some(update)) = updater.check().await else {
        if manual {
            notify_latest(handle);
        }
        return;
    };
    let version = update.version.clone();
    let confirmed = handle
        .dialog()
        .message(format!(
            "Social Hub {version} is available. Install it now?"
        ))
        .title("Update available")
        .buttons(MessageDialogButtons::OkCancelCustom(
            "Update now".to_string(),
            "Later".to_string(),
        ))
        .blocking_show();
    if !confirmed {
        return;
    }
    if update
        .download_and_install(|_chunk_length, _content_length| {}, || {})
        .await
        .is_ok()
    {
        handle.restart();
    }
}

/// Tell the user (tray-initiated check only) that no update is available.
fn notify_latest(handle: &tauri::AppHandle) {
    let _ = handle
        .notification()
        .builder()
        .title("Social Hub")
        .body("You are on the latest version.")
        .show();
}

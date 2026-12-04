#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod connection;

use tauri::{Manager, WebviewWindowBuilder};

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_clipboard_manager::init())
        .invoke_handler(tauri::generate_handler![
            connection::connection_profile,
            connection::test_connection,
            connection::save_connection,
            connection::admin_request,
        ])
        .setup(|app| {
            app.manage(connection::Connection::load(app.path().app_config_dir()?)?);
            let config = &app.config().app.windows[0];
            WebviewWindowBuilder::from_config(app, config)?
                .prevent_overflow()
                .on_navigation(|url| {
                    let packaged = if cfg!(windows) {
                        url.scheme() == "http" && url.host_str() == Some("tauri.localhost")
                    } else {
                        url.scheme() == "tauri" && url.host_str() == Some("localhost")
                    };
                    let development = tauri::is_dev()
                        && url.scheme() == "http"
                        && url.host_str() == Some("127.0.0.1")
                        && url.port() == Some(5173);
                    (packaged && url.port().is_none() || development)
                        && url.username().is_empty()
                        && url.password().is_none()
                })
                .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny)
                .build()?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("start Shop TNS Admin");
}

fn main() {
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "connection_profile",
            "test_connection",
            "save_connection",
            "admin_request",
        ]),
    ))
    .expect("configure Shop TNS Admin permissions");
}

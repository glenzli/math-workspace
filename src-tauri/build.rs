fn main() {
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "agent_request",
            "agent_respond",
            "agent_pending",
            "project_change_begin",
            "project_change_end",
            "new_project_window",
            "layout_read",
            "layout_write",
            "open_external",
        ]),
    ))
    .expect("could not prepare desktop permissions");
}

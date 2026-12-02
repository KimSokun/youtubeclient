const APP_COMMANDS: &[&str] = &[
    "window_minimize",
    "window_toggle_maximize",
    "window_is_maximized",
    "window_close",
    "ytm_navigate",
    "set_overlay_panel",
    "get_config",
    "save_config",
    "get_account_info",
    "clear_browsing_cache",
    "control_playback",
    "report_playback_snapshot",
    "get_playback_snapshot",
    "get_theme_palette",
    "save_custom_background",
    "get_custom_background",
    "clear_custom_background",
    "fetch_lyrics",
    "translate_lyrics",
];

fn main() {
    let attrs = tauri_build::Attributes::new()
        .app_manifest(tauri_build::AppManifest::new().commands(APP_COMMANDS));
    if let Err(err) = tauri_build::try_build(attrs) {
        panic!("failed to run tauri-build: {err:#}");
    }
}

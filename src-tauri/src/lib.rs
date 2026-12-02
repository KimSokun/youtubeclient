mod commands;
mod config;
mod error;
mod lyrics;
mod media_keys;
mod shell;
mod state;
mod theme;
mod translate;
mod tray;

use std::sync::Arc;

use tauri::Manager;
use tauri_plugin_autostart::MacosLauncher;

use crate::config::ConfigStore;
use crate::lyrics::LyricsService;
use crate::media_keys::{init_windows_smtc, register_global_shortcuts};
use crate::shell::{create_native_shell, show_and_focus_main_window};
use crate::state::AppState;
use crate::translate::TranslationService;
use crate::tray::init_system_tray;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Err(err) = show_and_focus_main_window(app) {
                eprintln!("[K2YouTube Music] Single-instance focus warning: {err}");
            }
        }))
        .plugin(tauri_plugin_autostart::init(
            MacosLauncher::LaunchAgent,
            None,
        ))
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .setup(|app| {
            let app_handle = app.handle();
            let config_store = Arc::new(ConfigStore::from_app(app_handle)?);
            let config = config_store.load_or_default()?;
            let lyrics_service = Arc::new(LyricsService::from_app(app_handle)?);
            let translation_service = Arc::new(TranslationService::from_app(app_handle)?);
            lyrics_service.spawn_cache_pruner();
            translation_service.spawn_cache_pruner();

            let state = AppState::new(
                config.clone(),
                config_store,
                lyrics_service,
                translation_service,
            )?;
            app.manage(state);

            let main_window = create_native_shell(app_handle, &config)?;
            init_system_tray(app_handle)?;

            if let Err(err) = init_windows_smtc(app_handle, &main_window) {
                eprintln!("[K2YouTube Music] Windows SMTC initialization warning: {err}");
            }

            if let Err(err) = register_global_shortcuts(app_handle, &config.shortcuts) {
                eprintln!("[K2YouTube Music] Global shortcut initialization warning: {err}");
            }

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::window_minimize,
            commands::window_toggle_maximize,
            commands::window_is_maximized,
            commands::window_close,
            commands::ytm_navigate,
            commands::set_overlay_panel,
            commands::get_config,
            commands::save_config,
            commands::get_account_info,
            commands::clear_browsing_cache,
            commands::control_playback,
            commands::get_playback_snapshot,
            commands::report_playback_snapshot,
            commands::get_theme_palette,
            commands::save_custom_background,
            commands::get_custom_background,
            commands::clear_custom_background,
            commands::fetch_lyrics,
            commands::translate_lyrics,
        ]);

    if let Err(err) = builder.run(tauri::generate_context!()) {
        eprintln!("[K2YouTube Music] Fatal Tauri runtime error: {err}");
        std::process::exit(1);
    }
}

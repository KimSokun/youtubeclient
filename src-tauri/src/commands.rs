use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State, Webview};
use tauri_plugin_autostart::ManagerExt;

use crate::config::AppConfig;
use crate::error::{AppError, AppResult};
use crate::lyrics::{LyricsDocument, LyricsQuery};
use crate::media_keys::{register_global_shortcuts, sync_smtc_snapshot};
use crate::shell::{
    MAIN_WINDOW_LABEL, TITLEBAR_WEBVIEW_LABEL, YTM_WEBVIEW_LABEL, apply_overlay_panel,
    apply_vibrancy_mode, clear_ytm_cache, dispatch_playback_action, navigate_ytm,
};
use crate::state::{AppState, OverlayPanel, PlaybackAction, PlaybackSnapshot};
use crate::theme::{ThemePalette, extract_palette_from_url};
use crate::tray::sync_tray_tooltip;

#[derive(Debug, Serialize)]
pub struct AccountInfo {
    pub config_dir: String,
    pub data_dir: String,
    pub autostart_enabled: bool,
}

#[tauri::command]
pub fn window_minimize(app: AppHandle) -> AppResult<()> {
    let window = app
        .get_window(MAIN_WINDOW_LABEL)
        .ok_or_else(|| AppError::Shell("Main window not found".to_string()))?;
    window.minimize()?;
    Ok(())
}

#[tauri::command]
pub fn window_toggle_maximize(app: AppHandle) -> AppResult<bool> {
    let window = app
        .get_window(MAIN_WINDOW_LABEL)
        .ok_or_else(|| AppError::Shell("Main window not found".to_string()))?;

    let is_max = window.is_maximized()?;
    if is_max {
        window.unmaximize()?;
        Ok(false)
    } else {
        window.maximize()?;
        Ok(true)
    }
}

#[tauri::command]
pub fn window_is_maximized(app: AppHandle) -> AppResult<bool> {
    let window = app
        .get_window(MAIN_WINDOW_LABEL)
        .ok_or_else(|| AppError::Shell("Main window not found".to_string()))?;
    Ok(window.is_maximized()?)
}

#[tauri::command]
pub fn window_close(app: AppHandle, state: State<'_, AppState>) -> AppResult<()> {
    let window = app
        .get_window(MAIN_WINDOW_LABEL)
        .ok_or_else(|| AppError::Shell("Main window not found".to_string()))?;

    if state.close_to_tray_enabled() {
        window.hide()?;
    } else {
        app.exit(0);
    }
    Ok(())
}

#[tauri::command]
pub fn ytm_navigate(app: AppHandle, direction: String) -> AppResult<()> {
    navigate_ytm(&app, &direction)
}

#[tauri::command]
pub fn set_overlay_panel(app: AppHandle, panel: OverlayPanel) -> AppResult<()> {
    apply_overlay_panel(&app, panel)
}

#[tauri::command]
pub fn get_config(state: State<'_, AppState>) -> AppResult<AppConfig> {
    state.config_snapshot()
}

#[tauri::command]
pub async fn save_config(
    app: AppHandle,
    webview: Webview,
    config: AppConfig,
) -> AppResult<AppConfig> {
    let source_label = webview.label().to_string();
    let app_for_save = app.clone();
    let (prev, saved) = tokio::task::spawn_blocking(move || {
        let st = app_for_save
            .try_state::<AppState>()
            .ok_or_else(|| AppError::Config("Application state unavailable".to_string()))?;
        st.update_config(config)
    })
    .await
    .map_err(|e| AppError::Config(format!("Config save worker interrupted: {e}")))??;

    if saved.appearance.vibrancy_effect != prev.appearance.vibrancy_effect
        && let Some(window) = app.get_window(MAIN_WINDOW_LABEL)
        && let Err(err) = apply_vibrancy_mode(&window, saved.appearance.vibrancy_effect)
    {
        eprintln!("[K2YouTube Music] Vibrancy update warning: {err}");
    }

    if saved.general.launch_on_startup != prev.general.launch_on_startup {
        let autolaunch = app.autolaunch();
        let autostart_res = if saved.general.launch_on_startup {
            autolaunch.enable()
        } else {
            autolaunch.disable()
        };
        if let Err(err) = autostart_res {
            eprintln!("[K2YouTube Music] Autostart toggle warning: {err}");
        }
    }

    if saved.shortcuts.global_bindings_differ(&prev.shortcuts)
        && let Err(err) = register_global_shortcuts(&app, &saved.shortcuts)
    {
        eprintln!("[K2YouTube Music] Global shortcut update warning: {err}");
    }

    // Only notify the peer webview (avoid echoing stale config back to the caller during rapid slider drags)
    if source_label != TITLEBAR_WEBVIEW_LABEL {
        let _ = app.emit_to(TITLEBAR_WEBVIEW_LABEL, "config:updated", &saved);
    }
    if source_label != YTM_WEBVIEW_LABEL {
        let _ = app.emit_to(YTM_WEBVIEW_LABEL, "config:updated", &saved);
    }
    Ok(saved)
}

#[tauri::command]
pub fn get_account_info(app: AppHandle) -> AppResult<AccountInfo> {
    let config_dir = app
        .path()
        .app_config_dir()
        .map(|p| p.display().to_string())
        .unwrap_or_else(|_| "%APPDATA%\\com.pulseytm.client".to_string());
    let data_dir = app
        .path()
        .app_local_data_dir()
        .map(|p| p.display().to_string())
        .unwrap_or_else(|_| "%LOCALAPPDATA%\\com.pulseytm.client".to_string());
    let autostart_enabled = app.autolaunch().is_enabled().unwrap_or(false);

    Ok(AccountInfo {
        config_dir,
        data_dir,
        autostart_enabled,
    })
}

#[tauri::command]
pub fn clear_browsing_cache(app: AppHandle) -> AppResult<()> {
    clear_ytm_cache(&app)
}

#[tauri::command]
pub fn control_playback(app: AppHandle, command: PlaybackAction) -> AppResult<()> {
    dispatch_playback_action(&app, command)
}

#[tauri::command]
pub fn get_playback_snapshot(state: State<'_, AppState>) -> PlaybackSnapshot {
    state.playback_snapshot()
}

#[tauri::command]
pub async fn report_playback_snapshot(
    app: AppHandle,
    state: State<'_, AppState>,
    snapshot: PlaybackSnapshot,
) -> AppResult<()> {
    let update = state.update_playback(snapshot.clone())?;
    if update.titlebar_changed {
        let _ = app.emit_to(TITLEBAR_WEBVIEW_LABEL, "playback:state", &snapshot);
    }

    // Offload Win32 tray tooltip & WinRT SMTC COM synchronization off the UI/async reactor.
    // Reads the latest authoritative snapshot from AppState inside the worker so rapid track
    // switches can never apply an older snapshot out of order.
    let app_sync = app.clone();
    drop(tokio::task::spawn_blocking(move || {
        if let Some(st) = app_sync.try_state::<AppState>() {
            let latest = st.playback_snapshot();
            sync_tray_tooltip(&app_sync, &latest);
            if let Err(err) = sync_smtc_snapshot(&app_sync, &latest) {
                eprintln!("[K2YouTube Music] SMTC sync warning: {err}");
            }
        }
    }));

    if let Some((generation, cover_url)) = update.new_cover {
        let client = state.http_client();
        let cache = state.palette_cache();
        let app_handle = app.clone();
        tauri::async_runtime::spawn(async move {
            match extract_palette_from_url(&client, &cache, &cover_url).await {
                Ok(palette) => {
                    if let Some(st) = app_handle.try_state::<AppState>() {
                        // Discard stale artwork downloads if the user already skipped to a newer song
                        if !st.is_palette_generation_current(generation) {
                            return;
                        }
                        let _ = st.set_palette(palette.clone());
                    }
                    let _ = app_handle.emit_to(TITLEBAR_WEBVIEW_LABEL, "theme:palette", &palette);
                    let _ = app_handle.emit_to(YTM_WEBVIEW_LABEL, "theme:palette", &palette);
                }
                Err(err) => {
                    eprintln!("[K2YouTube Music] Album art palette extraction warning: {err}");
                }
            }
        });
    }

    Ok(())
}

#[tauri::command]
pub fn get_theme_palette(state: State<'_, AppState>) -> ThemePalette {
    state.palette_snapshot()
}

#[tauri::command]
pub async fn save_custom_background(
    app: AppHandle,
    webview: Webview,
    state: State<'_, AppState>,
    image_source: String,
) -> AppResult<()> {
    let store = state.config_store();
    let emit_needed = webview.label() != YTM_WEBVIEW_LABEL;
    let image_for_emit = emit_needed.then(|| image_source.clone());

    tokio::task::spawn_blocking(move || store.save_custom_background(&image_source))
        .await
        .map_err(|e| AppError::Config(format!("Background save worker interrupted: {e}")))??;

    // Avoid serializing or cloning multi-megabyte data URLs when saving directly from the `ytm` webview
    if let Some(payload) = image_for_emit {
        let _ = app.emit_to(YTM_WEBVIEW_LABEL, "theme:custom_bg", &payload);
    }
    Ok(())
}

#[tauri::command]
pub async fn get_custom_background(state: State<'_, AppState>) -> AppResult<Option<String>> {
    let store = state.config_store();
    let bg = tokio::task::spawn_blocking(move || store.load_custom_background())
        .await
        .map_err(|e| AppError::Config(format!("Background load worker interrupted: {e}")))?;
    Ok(bg)
}

#[tauri::command]
pub async fn clear_custom_background(
    app: AppHandle,
    webview: Webview,
    state: State<'_, AppState>,
) -> AppResult<()> {
    let store = state.config_store();
    tokio::task::spawn_blocking(move || store.clear_custom_background())
        .await
        .map_err(|e| AppError::Config(format!("Background clear worker interrupted: {e}")))??;

    if webview.label() != YTM_WEBVIEW_LABEL {
        let _ = app.emit_to(YTM_WEBVIEW_LABEL, "theme:custom_bg", Option::<String>::None);
    }
    Ok(())
}

#[tauri::command]
pub async fn fetch_lyrics(
    state: State<'_, AppState>,
    query: LyricsQuery,
) -> AppResult<Option<LyricsDocument>> {
    let client = state.http_client();
    let service = state.lyrics_service();
    service.fetch_or_cached(&client, &query).await
}

#[tauri::command]
pub async fn translate_lyrics(
    state: State<'_, AppState>,
    track_key: String,
    target_lang: String,
    lines: Vec<String>,
) -> AppResult<Vec<String>> {
    let client = state.http_client();
    let service = state.translation_service();
    service
        .translate_lines(&client, &track_key, &target_lang, &lines)
        .await
}

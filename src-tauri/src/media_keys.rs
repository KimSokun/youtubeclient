use std::ffi::c_void;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use raw_window_handle::{HasWindowHandle, RawWindowHandle};
use souvlaki::{
    MediaControlEvent, MediaControls, MediaMetadata, MediaPlayback, MediaPosition, PlatformConfig,
    SeekDirection,
};
use tauri::{AppHandle, Manager, Window};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

use crate::config::ShortcutSettings;
use crate::error::{AppError, AppResult};
use crate::shell::{apply_overlay_panel, dispatch_playback_action, show_and_focus_main_window};
use crate::state::{AppState, OverlayPanel, PlaybackAction, PlaybackSnapshot};

/// Minimum interval (ms) to deduplicate identical transport actions arriving simultaneously
/// from Windows SMTC and `RegisterHotKey` global media key hooks.
const TRANSPORT_DEBOUNCE_MS: u64 = 120;

static LAST_PLAY_PAUSE_MS: AtomicU64 = AtomicU64::new(0);
static LAST_NEXT_MS: AtomicU64 = AtomicU64::new(0);
static LAST_PREV_MS: AtomicU64 = AtomicU64::new(0);

fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn should_dispatch_debounced(slot: &AtomicU64) -> bool {
    let now = now_epoch_ms();
    let prev = slot.load(Ordering::Acquire);
    if now.saturating_sub(prev) < TRANSPORT_DEBOUNCE_MS {
        return false;
    }
    slot.store(now, Ordering::Release);
    true
}

/// Initializes Windows SMTC integration via `souvlaki` and attaches it to the main HWND.
pub fn init_windows_smtc(app: &AppHandle, window: &Window) -> AppResult<()> {
    let raw_handle = window
        .window_handle()
        .map_err(|e| AppError::MediaControls(format!("Failed to read window handle: {e}")))?;

    let hwnd_ptr: *mut c_void = match raw_handle.as_raw() {
        RawWindowHandle::Win32(handle) => handle.hwnd.get() as *mut c_void,
        _ => {
            return Err(AppError::MediaControls(
                "SMTC is only supported on Win32 windows".to_string(),
            ));
        }
    };

    let config = PlatformConfig {
        display_name: "K2YouTube Music",
        dbus_name: "com.pulseytm.client",
        hwnd: Some(hwnd_ptr),
    };

    let mut controls =
        MediaControls::new(config).map_err(|e| AppError::MediaControls(e.to_string()))?;

    let app_handle = app.clone();
    controls
        .attach(move |event| handle_smtc_event(&app_handle, event))
        .map_err(|e| AppError::MediaControls(e.to_string()))?;

    let state = app
        .try_state::<AppState>()
        .ok_or_else(|| AppError::Shell("AppState missing during SMTC setup".to_string()))?;
    state.set_media_controls(controls)?;

    Ok(())
}

fn handle_smtc_event(app: &AppHandle, event: MediaControlEvent) {
    let result = match event {
        MediaControlEvent::Play => dispatch_playback_action(app, PlaybackAction::Play),
        MediaControlEvent::Pause => dispatch_playback_action(app, PlaybackAction::Pause),
        MediaControlEvent::Toggle => {
            if should_dispatch_debounced(&LAST_PLAY_PAUSE_MS) {
                dispatch_playback_action(app, PlaybackAction::PlayPause)
            } else {
                Ok(())
            }
        }
        MediaControlEvent::Next => {
            if should_dispatch_debounced(&LAST_NEXT_MS) {
                dispatch_playback_action(app, PlaybackAction::Next)
            } else {
                Ok(())
            }
        }
        MediaControlEvent::Previous => {
            if should_dispatch_debounced(&LAST_PREV_MS) {
                dispatch_playback_action(app, PlaybackAction::Previous)
            } else {
                Ok(())
            }
        }
        MediaControlEvent::Stop => dispatch_playback_action(app, PlaybackAction::Stop),
        MediaControlEvent::SetPosition(MediaPosition(pos)) => {
            dispatch_playback_action(app, PlaybackAction::SeekMs(pos.as_millis() as u64))
        }
        MediaControlEvent::Seek(direction) => {
            let current = app
                .try_state::<AppState>()
                .map(|s| s.playback_snapshot().position_ms)
                .unwrap_or(0);
            let target = match direction {
                SeekDirection::Forward => current.saturating_add(10_000),
                SeekDirection::Backward => current.saturating_sub(10_000),
            };
            dispatch_playback_action(app, PlaybackAction::SeekMs(target))
        }
        MediaControlEvent::SeekBy(direction, delta) => {
            let current = app
                .try_state::<AppState>()
                .map(|s| s.playback_snapshot().position_ms)
                .unwrap_or(0);
            let delta_ms = delta.as_millis() as u64;
            let target = match direction {
                SeekDirection::Forward => current.saturating_add(delta_ms),
                SeekDirection::Backward => current.saturating_sub(delta_ms),
            };
            dispatch_playback_action(app, PlaybackAction::SeekMs(target))
        }
        MediaControlEvent::SetVolume(vol) => {
            dispatch_playback_action(app, PlaybackAction::SetVolume(vol))
        }
        MediaControlEvent::Raise => show_and_focus_main_window(app),
        MediaControlEvent::Quit => {
            app.exit(0);
            Ok(())
        }
        _ => Ok(()),
    };

    if let Err(err) = result {
        eprintln!("[K2YouTube Music] SMTC event dispatch warning: {err}");
    }
}

/// Updates Windows SMTC now-playing metadata and timeline state from a playback snapshot.
pub fn sync_smtc_snapshot(app: &AppHandle, snapshot: &PlaybackSnapshot) -> AppResult<()> {
    let Some(state) = app.try_state::<AppState>() else {
        return Ok(());
    };

    state.with_media_controls(|controls| {
        let duration =
            (snapshot.duration_ms > 0).then(|| Duration::from_millis(snapshot.duration_ms));

        controls
            .set_metadata(MediaMetadata {
                title: (!snapshot.title.is_empty()).then_some(snapshot.title.as_str()),
                artist: (!snapshot.artist.is_empty()).then_some(snapshot.artist.as_str()),
                album: (!snapshot.album.is_empty()).then_some(snapshot.album.as_str()),
                cover_url: snapshot.cover_url.as_deref(),
                duration,
            })
            .map_err(|e| AppError::MediaControls(e.to_string()))?;

        let progress = Some(MediaPosition(Duration::from_millis(snapshot.position_ms)));
        let playback = if snapshot.title.is_empty() && !snapshot.is_playing {
            MediaPlayback::Stopped
        } else if snapshot.is_playing {
            MediaPlayback::Playing { progress }
        } else {
            MediaPlayback::Paused { progress }
        };

        controls
            .set_playback(playback)
            .map_err(|e| AppError::MediaControls(e.to_string()))?;

        Ok(())
    })
}

/// Registers global hardware media keys and user-configured shortcuts.
/// Failures (such as another app owning a global hotkey) are logged non-fatally so startup continues.
pub fn register_global_shortcuts(app: &AppHandle, shortcuts: &ShortcutSettings) -> AppResult<()> {
    let manager = app.global_shortcut();
    let _ = manager.unregister_all();

    register_transport_shortcut(
        app,
        &shortcuts.play_pause,
        PlaybackAction::PlayPause,
        Some(&LAST_PLAY_PAUSE_MS),
    );
    register_transport_shortcut(
        app,
        &shortcuts.next_track,
        PlaybackAction::Next,
        Some(&LAST_NEXT_MS),
    );
    register_transport_shortcut(
        app,
        &shortcuts.previous_track,
        PlaybackAction::Previous,
        Some(&LAST_PREV_MS),
    );

    let toggle_combo = shortcuts.toggle_lyrics.trim();
    if !toggle_combo.is_empty()
        && let Err(err) = manager.on_shortcut(toggle_combo, |app_handle, _shortcut, event| {
            if event.state != ShortcutState::Pressed {
                return;
            }
            let next_panel = match app_handle
                .try_state::<AppState>()
                .map(|s| s.active_panel())
                .unwrap_or(OverlayPanel::None)
            {
                OverlayPanel::None | OverlayPanel::Settings | OverlayPanel::Devices => {
                    OverlayPanel::LyricsFull
                }
                OverlayPanel::LyricsSplit | OverlayPanel::LyricsFull => OverlayPanel::None,
            };
            if let Err(e) = apply_overlay_panel(app_handle, next_panel) {
                eprintln!("[K2YouTube Music] Lyrics toggle shortcut error: {e}");
            }
        })
    {
        eprintln!("[K2YouTube Music] Could not register shortcut '{toggle_combo}': {err}");
    }

    Ok(())
}

fn register_transport_shortcut(
    app: &AppHandle,
    accelerator: &str,
    action: PlaybackAction,
    debounce_slot: Option<&'static AtomicU64>,
) {
    let trimmed = accelerator.trim();
    if trimmed.is_empty() {
        return;
    }

    let manager = app.global_shortcut();
    if let Err(err) = manager.on_shortcut(trimmed, move |app_handle, _shortcut, event| {
        if event.state != ShortcutState::Pressed {
            return;
        }
        if let Some(slot) = debounce_slot
            && !should_dispatch_debounced(slot)
        {
            return;
        }
        if let Err(e) = dispatch_playback_action(app_handle, action) {
            eprintln!("[K2YouTube Music] Shortcut action dispatch error: {e}");
        }
    }) {
        eprintln!(
            "[K2YouTube Music] Global hotkey '{trimmed}' unavailable ({err}); SMTC remains active"
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn debounce_deduplicates_rapid_duplicate_events() {
        let slot = AtomicU64::new(0);
        assert!(should_dispatch_debounced(&slot));
        assert!(!should_dispatch_debounced(&slot));

        let stale = now_epoch_ms().saturating_sub(TRANSPORT_DEBOUNCE_MS + 50);
        slot.store(stale, Ordering::Release);
        assert!(should_dispatch_debounced(&slot));
    }
}

use std::sync::{Mutex, OnceLock};

use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::AppHandle;

use crate::error::{AppError, AppResult};
use crate::shell::{dispatch_playback_action, show_and_focus_main_window, toggle_main_window_visibility};
use crate::state::{PlaybackAction, PlaybackSnapshot};

const TRAY_ID: &str = "pulse-ytm-tray";
const MENU_SHOW_HIDE: &str = "tray_show_hide";
const MENU_PLAY_PAUSE: &str = "tray_play_pause";
const MENU_NEXT: &str = "tray_next";
const MENU_PREV: &str = "tray_prev";
const MENU_QUIT: &str = "tray_quit";

static LAST_TRAY_TOOLTIP: OnceLock<Mutex<String>> = OnceLock::new();

/// Updates the Windows System Tray hover tooltip with the live playing track,
/// skipping redundant Win32 shell calls when the formatted text hasn't changed.
pub fn sync_tray_tooltip(app: &AppHandle, snapshot: &PlaybackSnapshot) {
    let next = if snapshot.title.trim().is_empty() {
        "K2YouTube Music — Developed by Kun".to_string()
    } else {
        let icon = if snapshot.is_playing { "▶" } else { "⏸" };
        let artist = snapshot.artist.trim();
        let raw = if artist.is_empty() {
            format!("{icon} {} • K2YouTube Music", snapshot.title.trim())
        } else {
            format!(
                "{icon} {} — {} • K2YouTube Music",
                snapshot.title.trim(),
                artist
            )
        };
        // Windows tray tooltips are capped at 127 UTF-16 code units; bound strictly by UTF-16 length.
        truncate_utf16_units(&raw, 124)
    };

    let changed = {
        let mut guard = LAST_TRAY_TOOLTIP
            .get_or_init(|| Mutex::new(String::new()))
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if *guard == next {
            false
        } else {
            *guard = next.clone();
            true
        }
    };

    if changed && let Some(tray) = app.tray_by_id(TRAY_ID) {
        let _ = tray.set_tooltip(Some(next));
    }
}

/// Initializes the Windows system tray icon and playback context menu.
pub fn init_system_tray(app: &AppHandle) -> AppResult<()> {
    let show_hide = MenuItem::with_id(app, MENU_SHOW_HIDE, "Show / Hide", true, None::<&str>)?;
    let play_pause = MenuItem::with_id(app, MENU_PLAY_PAUSE, "Play / Pause", true, None::<&str>)?;
    let next = MenuItem::with_id(app, MENU_NEXT, "Next Track", true, None::<&str>)?;
    let prev = MenuItem::with_id(app, MENU_PREV, "Previous Track", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, MENU_QUIT, "Quit K2YouTube Music", true, None::<&str>)?;

    let sep1 = PredefinedMenuItem::separator(app)?;
    let sep2 = PredefinedMenuItem::separator(app)?;

    let menu = Menu::with_items(
        app,
        &[&show_hide, &sep1, &play_pause, &prev, &next, &sep2, &quit],
    )?;

    let icon = app
        .default_window_icon()
        .cloned()
        .ok_or_else(|| AppError::Shell("Default window icon missing from bundle".to_string()))?;

    TrayIconBuilder::with_id(TRAY_ID)
        .icon(icon)
        .tooltip("K2YouTube Music — Developed by Kun")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                let app = tray.app_handle();
                if let Err(err) = toggle_main_window_visibility(app) {
                    eprintln!("[K2YouTube Music] Tray click error: {err}");
                }
            } else if let TrayIconEvent::DoubleClick {
                button: MouseButton::Left,
                ..
            } = event
            {
                let app = tray.app_handle();
                if let Err(err) = show_and_focus_main_window(app) {
                    eprintln!("[K2YouTube Music] Tray double-click error: {err}");
                }
            }
        })
        .on_menu_event(|app, event| {
            let id = event.id().as_ref();
            let result = match id {
                MENU_SHOW_HIDE => toggle_main_window_visibility(app),
                MENU_PLAY_PAUSE => dispatch_playback_action(app, PlaybackAction::PlayPause),
                MENU_NEXT => dispatch_playback_action(app, PlaybackAction::Next),
                MENU_PREV => dispatch_playback_action(app, PlaybackAction::Previous),
                MENU_QUIT => {
                    app.exit(0);
                    Ok(())
                }
                _ => Ok(()),
            };

            if let Err(err) = result {
                eprintln!("[K2YouTube Music] Tray menu action '{id}' failed: {err}");
            }
        })
        .build(app)?;

    Ok(())
}

fn truncate_utf16_units(input: &str, max_units: usize) -> String {
    let mut out = String::with_capacity(input.len().min(max_units * 2));
    let mut units = 0usize;
    for ch in input.chars() {
        let ch_units = ch.len_utf16();
        if units + ch_units > max_units {
            break;
        }
        out.push(ch);
        units += ch_units;
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn truncates_tooltip_strictly_within_utf16_limit() {
        let emojis = "🎵".repeat(80); // 160 UTF-16 code units
        let truncated = truncate_utf16_units(&emojis, 124);
        assert!(truncated.encode_utf16().count() <= 124);
        assert_eq!(truncated.chars().count(), 62);
    }
}

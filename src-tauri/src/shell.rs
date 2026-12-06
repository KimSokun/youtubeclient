use std::ffi::c_void;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};

use tauri::webview::WebviewBuilder;
use tauri::window::WindowBuilder;
use tauri::{
    AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, Rect, WebviewUrl, Window,
    WindowEvent,
};
use window_vibrancy::{apply_acrylic, apply_mica, clear_acrylic, clear_mica};

use crate::config::{AppConfig, VibrancyMode};
use crate::error::{AppError, AppResult};
use crate::state::{AppState, OverlayPanel, PlaybackAction};

pub const MAIN_WINDOW_LABEL: &str = "main";
pub const TITLEBAR_WEBVIEW_LABEL: &str = "titlebar";
pub const YTM_WEBVIEW_LABEL: &str = "ytm";

pub const TITLEBAR_HEIGHT_LOGICAL: f64 = 40.0;
const YTM_DEFAULT_URL: &str = "https://music.youtube.com";

/// Self-contained Shadow DOM bridge + theme engine + lazy React overlay bundle injected into `ytm`.
const YTM_OVERLAY_JS: &str = include_str!("../../dist/overlay.iife.js");

/// Safe WebView2 flags keeping Chromium MediaRouter / Cast enabled while DISABLING background
/// throttling & window occlusion suspension so YouTube Music audio NEVER drops when minimized
/// or hidden to the Windows System Tray.
const WEBVIEW2_OPT_ARGS: &str = concat!(
    "--disable-features=CalculateNativeWinOcclusion,IntensiveWakeUpThrottling,msWebOOUI,msPdfOOUI,msSmartScreenProtection,Translate,AutofillServerCommunication ",
    "--enable-features=MediaRouter,CastMediaRouteProvider,GlobalMediaControlsCastStartStop ",
    "--disable-background-timer-throttling ",
    "--disable-renderer-backgrounding ",
    "--disable-backgrounding-occluded-windows ",
    "--autoplay-policy=no-user-gesture-required ",
    "--disable-extensions ",
    "--disable-component-update ",
    "--disable-sync ",
    "--disable-default-apps ",
    "--disable-speech-api ",
    "--no-pings"
);

/// Creates the frameless Windows 11 shell window with two strictly non-overlapping child WebViews:
/// - `titlebar` at `(0, 0, w, 40)` (local zero-React HTML/TS chrome)
/// - `ytm` at `(0, 40, w, h - 40)` (untouched YouTube Music viewport — zero UI overlap)
pub fn create_native_shell(app: &AppHandle, config: &AppConfig) -> AppResult<Window> {
    let win_cfg = app.config().app.windows.first();
    let width = win_cfg.map(|c| c.width).unwrap_or(1200.0);
    let height = win_cfg.map(|c| c.height).unwrap_or(780.0);
    let min_width = win_cfg.and_then(|c| c.min_width).unwrap_or(640.0);
    let min_height = win_cfg.and_then(|c| c.min_height).unwrap_or(480.0);
    let title = win_cfg.map(|c| c.title.as_str()).unwrap_or("K2YouTube Music");

    let window = WindowBuilder::new(app, MAIN_WINDOW_LABEL)
        .title(title)
        .inner_size(width, height)
        .min_inner_size(min_width, min_height)
        .center()
        .resizable(true)
        .decorations(false)
        .transparent(true)
        .shadow(true)
        .no_redirection_bitmap(true)
        .visible(!config.general.start_minimized_to_tray)
        .build()?;

    configure_windows_frame(&window);

    if let Err(err) = apply_vibrancy_mode(&window, config.appearance.vibrancy_effect) {
        eprintln!("[K2YouTube Music] Vibrancy initialization warning: {err}");
    }

    let scale = window.scale_factor().unwrap_or(1.0);
    let physical = window.inner_size()?;
    let (tb_rect, ytm_rect) = compute_non_overlapping_rects(physical, scale);

    // Zone 1: Local 40px Windows 11 Titlebar (zero React, zero overlap with YouTube Music)
    window.add_child(
        WebviewBuilder::new(
            TITLEBAR_WEBVIEW_LABEL,
            WebviewUrl::App("titlebar.html".into()),
        )
        .transparent(true)
        .additional_browser_args(WEBVIEW2_OPT_ARGS),
        tb_rect.position,
        tb_rect.size,
    )?;

    // Zone 2: Embedded YouTube Music WebView2 below the 40px Titlebar
    let ytm_url: url::Url = YTM_DEFAULT_URL.parse()?;
    let nav_app = app.clone();
    window.add_child(
        WebviewBuilder::new(YTM_WEBVIEW_LABEL, WebviewUrl::External(ytm_url))
            .transparent(true)
            .zoom_hotkeys_enabled(true)
            .additional_browser_args(WEBVIEW2_OPT_ARGS)
            .initialization_script(YTM_OVERLAY_JS)
            .on_navigation(move |url| {
                let allowed = is_allowed_ytm_navigation(url);
                if allowed {
                    let is_auth = url.host_str().is_some_and(|h| h != "music.youtube.com");
                    let _ = nav_app.emit_to(TITLEBAR_WEBVIEW_LABEL, "shell:auth_mode", is_auth);
                }
                allowed
            }),
        ytm_rect.position,
        ytm_rect.size,
    )?;

    attach_window_lifecycle(&window, app.clone());
    Ok(window)
}

/// Computes exact integer physical-pixel `(titlebar_rect, ytm_rect)` so chrome and page UI
/// never overlap or leave sub-pixel gaps at any Windows HiDPI scaling (100%, 125%, 150%, 200%).
fn compute_non_overlapping_rects(physical: PhysicalSize<u32>, scale: f64) -> (Rect, Rect) {
    let safe_scale = if scale.is_finite() && scale > 0.0 {
        scale
    } else {
        1.0
    };
    let w = physical.width.max(1);
    let total_h = physical.height.max(2);
    let tb_h = ((TITLEBAR_HEIGHT_LOGICAL * safe_scale).round() as u32)
        .max(1)
        .min(total_h.saturating_sub(1).max(1));
    let ytm_h = total_h.saturating_sub(tb_h).max(1);

    let tb_rect = Rect {
        position: PhysicalPosition::new(0i32, 0i32).into(),
        size: PhysicalSize::new(w, tb_h).into(),
    };
    let ytm_rect = Rect {
        position: PhysicalPosition::new(0i32, tb_h as i32).into(),
        size: PhysicalSize::new(w, ytm_h).into(),
    };

    (tb_rect, ytm_rect)
}

static LAST_BOUNDS_KEY: OnceLock<Mutex<Option<(u32, u32, u64)>>> = OnceLock::new();

fn sync_child_webview_bounds(
    app: &AppHandle,
    physical_size: PhysicalSize<u32>,
    scale_override: Option<f64>,
) -> AppResult<()> {
    if physical_size.width == 0 || physical_size.height == 0 {
        return Ok(());
    }
    let Some(window) = app.get_window(MAIN_WINDOW_LABEL) else {
        return Ok(());
    };
    let scale = scale_override.unwrap_or_else(|| window.scale_factor().unwrap_or(1.0));
    let key = (physical_size.width, physical_size.height, scale.to_bits());
    {
        let last = LAST_BOUNDS_KEY
            .get_or_init(|| Mutex::new(None))
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if *last == Some(key) {
            return Ok(());
        }
    }

    let (tb_rect, ytm_rect) = compute_non_overlapping_rects(physical_size, scale);

    if let Some(titlebar) = app.get_webview(TITLEBAR_WEBVIEW_LABEL) {
        titlebar.set_bounds(tb_rect)?;
    }
    if let Some(ytm) = app.get_webview(YTM_WEBVIEW_LABEL) {
        ytm.set_bounds(ytm_rect)?;
    }

    let mut last = LAST_BOUNDS_KEY
        .get_or_init(|| Mutex::new(None))
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    *last = Some(key);
    Ok(())
}

fn attach_window_lifecycle(window: &Window, app: AppHandle) {
    let last_maximized = AtomicBool::new(window.is_maximized().unwrap_or(false));

    window.on_window_event(move |event| match event {
        WindowEvent::Resized(physical_size) => {
            if let Err(err) = sync_child_webview_bounds(&app, *physical_size, None) {
                eprintln!("[K2YouTube Music] Resize sync warning: {err}");
            }
            if let Some(main_win) = app.get_window(MAIN_WINDOW_LABEL)
                && let Ok(is_max) = main_win.is_maximized()
                && last_maximized.swap(is_max, Ordering::AcqRel) != is_max
            {
                let _ = app.emit_to(TITLEBAR_WEBVIEW_LABEL, "shell:maximized", is_max);
            }
        }
        WindowEvent::ScaleFactorChanged {
            scale_factor,
            new_inner_size,
            ..
        } => {
            if let Err(err) = sync_child_webview_bounds(&app, *new_inner_size, Some(*scale_factor))
            {
                eprintln!("[K2YouTube Music] DPI scale sync warning: {err}");
            }
        }
        WindowEvent::CloseRequested { api, .. } => {
            let should_hide_to_tray = app
                .try_state::<AppState>()
                .map(|state| state.close_to_tray_enabled())
                .unwrap_or(true);

            if should_hide_to_tray {
                api.prevent_close();
                if let Some(main_win) = app.get_window(MAIN_WINDOW_LABEL) {
                    let _ = main_win.hide();
                }
            }
        }
        _ => {}
    });
}

/// Applies Windows 11 rounded corners and native snap-capable frame styles on an undecorated window.
#[cfg(target_os = "windows")]
fn configure_windows_frame(window: &Window) {
    use std::mem::size_of;
    use windows::Win32::Graphics::Dwm::{
        DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_ROUND, DWM_WINDOW_CORNER_PREFERENCE,
        DwmSetWindowAttribute,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        GWL_STYLE, GetWindowLongW, SetWindowLongW, WS_MAXIMIZEBOX, WS_MINIMIZEBOX, WS_THICKFRAME,
    };

    let Ok(hwnd) = window.hwnd() else {
        return;
    };

    unsafe {
        let corner_pref: DWM_WINDOW_CORNER_PREFERENCE = DWMWCP_ROUND;
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_WINDOW_CORNER_PREFERENCE,
            (&corner_pref as *const DWM_WINDOW_CORNER_PREFERENCE).cast::<c_void>(),
            size_of::<DWM_WINDOW_CORNER_PREFERENCE>() as u32,
        );

        let style = GetWindowLongW(hwnd, GWL_STYLE);
        if style != 0 {
            let snap_flags = (WS_THICKFRAME.0 | WS_MINIMIZEBOX.0 | WS_MAXIMIZEBOX.0) as i32;
            let _ = SetWindowLongW(hwnd, GWL_STYLE, style | snap_flags);
        }
    }
}

#[cfg(not(target_os = "windows"))]
fn configure_windows_frame(_window: &Window) {}

/// Applies or clears Windows DWM glass effects via `window-vibrancy`.
pub fn apply_vibrancy_mode(window: &Window, mode: VibrancyMode) -> AppResult<()> {
    let _ = clear_mica(window);
    let _ = clear_acrylic(window);

    match mode {
        VibrancyMode::Mica => {
            if let Err(err) = apply_mica(window, Some(true)) {
                eprintln!("[K2YouTube Music] Mica unavailable ({err}); falling back to Acrylic");
                apply_acrylic(window, Some((16, 16, 24, 165)))?;
            }
        }
        VibrancyMode::Acrylic => {
            apply_acrylic(window, Some((16, 16, 24, 165)))?;
        }
        VibrancyMode::None => {}
    }

    Ok(())
}

/// Returns true if `host` is `google.<ccTLD>`, `google.co.<cc>`, `google.com.<cc>`, or a subdomain thereof.
fn is_google_regional_host(host: &str) -> bool {
    let labels: Vec<&str> = host.split('.').collect();
    let Some(g_pos) = labels.iter().rposition(|&part| part == "google") else {
        return false;
    };
    let suffix = &labels[g_pos + 1..];
    match suffix {
        [tld] => tld.len() >= 2 && tld.len() <= 3 && tld.bytes().all(|b| b.is_ascii_alphabetic()),
        [mid, cc] => {
            (*mid == "com" || *mid == "co")
                && cc.len() == 2
                && cc.bytes().all(|b| b.is_ascii_alphabetic())
        }
        _ => false,
    }
}

/// Restricts top-level navigations inside the `ytm` webview to YouTube Music and Google auth domains.
fn is_allowed_ytm_navigation(url: &url::Url) -> bool {
    if url.as_str() == "about:blank" {
        return true;
    }

    if url.scheme() != "https" {
        return false;
    }

    let Some(host) = url.host_str() else {
        return false;
    };

    host == "music.youtube.com"
        || host == "youtube.com"
        || host.ends_with(".youtube.com")
        || host == "youtu.be"
        || is_google_regional_host(host)
        || host == "gstatic.com"
        || host.ends_with(".gstatic.com")
        || host == "googleapis.com"
        || host.ends_with(".googleapis.com")
        || host.ends_with(".googleusercontent.com")
        || host.ends_with(".ytimg.com")
        || host.ends_with(".googlevideo.com")
        || host.ends_with(".ggpht.com")
}

/// Broadcasts active overlay panel state to both `titlebar` (button highlight) and `ytm` (overlay render).
pub fn apply_overlay_panel(app: &AppHandle, panel: OverlayPanel) -> AppResult<()> {
    if let Some(state) = app.try_state::<AppState>() {
        state.set_active_panel(panel)?;
    }
    let _ = app.emit_to(TITLEBAR_WEBVIEW_LABEL, "shell:panel", panel);
    let _ = app.emit_to(YTM_WEBVIEW_LABEL, "shell:panel", panel);
    Ok(())
}

/// Executes Back, Forward, or Reload inside the embedded YouTube Music webview.
pub fn navigate_ytm(app: &AppHandle, direction: &str) -> AppResult<()> {
    let ytm = app
        .get_webview(YTM_WEBVIEW_LABEL)
        .ok_or_else(|| AppError::Shell("YouTube Music webview not initialized".to_string()))?;

    let script = match direction {
        "back" => "window.history.back();",
        "forward" => "window.history.forward();",
        "reload" => "window.location.reload();",
        "home" => "window.location.href = 'https://music.youtube.com';",
        _ => return Ok(()),
    };
    ytm.eval(script)?;
    Ok(())
}

/// Clears WebView2 cookies/cache for YouTube Music and reloads cleanly.
pub fn clear_ytm_cache(app: &AppHandle) -> AppResult<()> {
    let ytm = app
        .get_webview(YTM_WEBVIEW_LABEL)
        .ok_or_else(|| AppError::Shell("YouTube Music webview not initialized".to_string()))?;

    ytm.clear_all_browsing_data()?;
    ytm.eval("window.location.href = 'https://music.youtube.com';")?;
    Ok(())
}

/// Restores, shows, and focuses the main shell window (e.g. from system tray or single-instance).
pub fn show_and_focus_main_window(app: &AppHandle) -> AppResult<()> {
    let window = app
        .get_window(MAIN_WINDOW_LABEL)
        .ok_or_else(|| AppError::Shell("Main window not found".to_string()))?;

    if window.is_minimized()? {
        window.unminimize()?;
    }
    window.show()?;
    window.set_focus()?;
    Ok(())
}

/// Toggles visibility of the main shell window for tray interactions.
pub fn toggle_main_window_visibility(app: &AppHandle) -> AppResult<()> {
    let window = app
        .get_window(MAIN_WINDOW_LABEL)
        .ok_or_else(|| AppError::Shell("Main window not found".to_string()))?;

    if window.is_visible()? && !window.is_minimized()? {
        window.hide()?;
    } else {
        show_and_focus_main_window(app)?;
    }
    Ok(())
}

/// Dispatches transport control commands directly into the embedded YouTube Music player.
pub fn dispatch_playback_action(app: &AppHandle, action: PlaybackAction) -> AppResult<()> {
    let ytm = app
        .get_webview(YTM_WEBVIEW_LABEL)
        .ok_or_else(|| AppError::Shell("YouTube Music webview not initialized".to_string()))?;

    let script = match action {
        PlaybackAction::PlayPause => r#"
            (() => {
              const btn = document.querySelector('ytmusic-player-bar #play-pause-button, #play-pause-button');
              if (btn) { btn.click(); return; }
              const video = document.querySelector('video');
              if (video) { video.paused ? void video.play() : video.pause(); }
            })();
        "#
        .to_string(),
        PlaybackAction::Play => r#"
            (() => {
              const video = document.querySelector('video');
              if (video && video.paused) {
                const btn = document.querySelector('ytmusic-player-bar #play-pause-button, #play-pause-button');
                if (btn) btn.click();
                else void video.play();
              }
            })();
        "#
        .to_string(),
        PlaybackAction::Pause => r#"
            (() => {
              const video = document.querySelector('video');
              if (video && !video.paused) {
                const btn = document.querySelector('ytmusic-player-bar #play-pause-button, #play-pause-button');
                if (btn) btn.click();
                else video.pause();
              }
            })();
        "#
        .to_string(),
        PlaybackAction::Stop => r#"
            (() => {
              const video = document.querySelector('video');
              if (video && !video.paused) video.pause();
            })();
        "#
        .to_string(),
        PlaybackAction::Next => r#"
            (() => {
              const btn = document.querySelector('ytmusic-player-bar .next-button, ytmusic-player-bar [aria-label*="Next"]');
              if (btn) btn.click();
            })();
        "#
        .to_string(),
        PlaybackAction::Previous => r#"
            (() => {
              const btn = document.querySelector('ytmusic-player-bar .previous-button, ytmusic-player-bar [aria-label*="Previous"]');
              if (btn) btn.click();
            })();
        "#
        .to_string(),
        PlaybackAction::SeekMs(ms) => format!(
            r#"
            (() => {{
              const video = document.querySelector('video');
              if (video && Number.isFinite(video.duration)) {{
                video.currentTime = Math.max(0, Math.min(video.duration, {ms} / 1000));
              }}
            }})();
            "#
        ),
        PlaybackAction::SeekRelativeMs(delta_ms) => format!(
            r#"
            (() => {{
              const video = document.querySelector('video');
              if (video && Number.isFinite(video.duration) && Number.isFinite(video.currentTime)) {{
                video.currentTime = Math.max(0, Math.min(video.duration, video.currentTime + ({delta_ms} / 1000)));
              }}
            }})();
            "#
        ),
        PlaybackAction::SetVolume(vol) => {
            if !vol.is_finite() {
                return Ok(());
            }
            let clamped = vol.clamp(0.0, 1.0);
            let pct = (clamped * 100.0).round() as u32;
            format!(
                r#"
                (() => {{
                  const video = document.querySelector('video');
                  if (video) {{
                    video.muted = {clamped} <= 0.001;
                    video.volume = {clamped};
                  }}
                  const slider = document.querySelector('ytmusic-player-bar #volume-slider');
                  if (slider && 'value' in slider) {{
                    slider.value = {pct};
                  }}
                }})();
                "#
            )
        }
        PlaybackAction::AdjustVolume(delta) => {
            if !delta.is_finite() {
                return Ok(());
            }
            let safe_delta = delta.clamp(-1.0, 1.0);
            format!(
                r#"
                (() => {{
                  const video = document.querySelector('video');
                  if (!video) return;
                  const base = video.muted ? 0 : video.volume;
                  const next = Math.max(0, Math.min(1, Math.round((base + {safe_delta}) * 100) / 100));
                  video.muted = next <= 0.001;
                  video.volume = next;
                  const slider = document.querySelector('ytmusic-player-bar #volume-slider');
                  if (slider && 'value' in slider) {{
                    slider.value = Math.round(next * 100);
                  }}
                }})();
                "#
            )
        }
        PlaybackAction::ToggleMute => r#"
            (() => {
              const btn = document.querySelector('ytmusic-player-bar .volume, ytmusic-player-bar [aria-label*="Mute"], ytmusic-player-bar [aria-label*="Unmute"]');
              if (btn) { btn.click(); return; }
              const video = document.querySelector('video');
              if (video) {
                video.muted = !video.muted;
                const slider = document.querySelector('ytmusic-player-bar #volume-slider');
                if (slider && 'value' in slider) {
                  slider.value = video.muted ? 0 : Math.round(video.volume * 100);
                }
              }
            })();
        "#
        .to_string(),
    };

    ytm.eval(&script)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tauri::{Position, Size};

    #[test]
    fn navigation_guard_allows_ytm_and_regional_google_auth() -> Result<(), url::ParseError> {
        let allowed = [
            "https://music.youtube.com/",
            "https://music.youtube.com/watch?v=dQw4w9WgXcQ",
            "https://accounts.google.com/v3/signin/identifier",
            "https://accounts.google.com.kh/accounts/SetSID?ssdc=1",
            "https://accounts.google.co.uk/accounts/SetSID",
            "https://accounts.google.de/accounts/SetSID",
            "https://accounts.youtube.com/accounts/CheckConnection",
            "https://consent.google.com/m",
            "https://google.com/preferences",
            "https://lh3.googleusercontent.com/cover.jpg",
            "about:blank",
        ];
        for raw in allowed {
            let parsed = url::Url::parse(raw)?;
            assert!(is_allowed_ytm_navigation(&parsed), "should allow {raw}");
        }
        Ok(())
    }

    #[test]
    fn navigation_guard_blocks_untrusted_and_insecure_urls() -> Result<(), url::ParseError> {
        let blocked = [
            "http://music.youtube.com/",
            "https://evil-youtube.com/",
            "https://music.youtube.com.evil.example/",
            "https://accounts.google.com.evil.org/",
            "https://google.evil.com/",
            "https://example.com/",
            "file:///C:/Windows/System32/cmd.exe",
            "javascript:alert(1)",
        ];
        for raw in blocked {
            let parsed = url::Url::parse(raw)?;
            assert!(!is_allowed_ytm_navigation(&parsed), "should block {raw}");
        }
        Ok(())
    }

    #[test]
    fn non_overlapping_rects_never_collide() {
        let (tb, ytm) = compute_non_overlapping_rects(PhysicalSize::new(1500, 975), 1.25);
        assert!(matches!(
            (tb, ytm),
            (
                Rect {
                    position: Position::Physical(tb_p),
                    size: Size::Physical(tb_s),
                },
                Rect {
                    position: Position::Physical(ytm_p),
                    size: Size::Physical(ytm_s),
                },
            ) if tb_p.y == 0
                && tb_s.height == 50
                && ytm_p.y == 50
                && ytm_s.height == 925
                && tb_s.height + ytm_s.height == 975
        ));
    }
}

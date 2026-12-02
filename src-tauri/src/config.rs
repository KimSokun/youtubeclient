use std::fs;
#[cfg(test)]
use std::path::Path;
use std::path::PathBuf;
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use crate::error::{AppError, AppResult};

const CONFIG_FILE_NAME: &str = "config.json";
const CUSTOM_BG_FILE_NAME: &str = "custom_background.dat";
const MAX_CUSTOM_BG_BYTES: usize = 6 * 1024 * 1024; // 6 MB cap for persisted data URL
static TMP_WRITE_SEQ: AtomicU64 = AtomicU64::new(1);

/// Active visual theme mode injected into the YouTube Music shell.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum ThemeMode {
    GlassyBlur,
    Fluent,
    #[default]
    DynamicBackground,
    AppleMusic,
    OledDark,
    NordFrost,
    CyberNeon,
    SakuraLofi,
    EmeraldStudio,
    SunsetVapor,
    MidnightOcean,
    CrimsonVinyl,
}

/// Surface geometry style across YouTube Music cards, chips, and controls.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum UiStyleMode {
    Sharp,
    #[default]
    Rounded,
    Pill,
}

/// Live 60 FPS music visualizer style rendered in Now Playing / Lyrics and ambient player bar.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum VisualizerStyleMode {
    None,
    #[default]
    AuroraBars,
    LiquidWave,
    RadialHalo,
    StarfieldParticles,
    RetroLed,
}

/// Album artwork showcase style inside the Now Playing / Lyrics view.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum ArtworkStyleMode {
    #[default]
    Standard,
    Vinyl,
    CdDisc,
    Floating3d,
    CinemaFocus,
}

/// Visual presentation style for the synced lyrics overlay.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum LyricsStyleMode {
    #[default]
    AppleMusic,
    KaraokeGlow,
    NeonWave,
    SpotlightFocus,
    Minimal,
}

/// Native Windows DWM backdrop material applied via `window-vibrancy`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum VibrancyMode {
    #[default]
    Mica,
    Acrylic,
    None,
}

/// General startup, audio device, and window lifecycle settings.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct GeneralSettings {
    pub launch_on_startup: bool,
    pub start_minimized_to_tray: bool,
    pub close_to_tray: bool,
    pub audio_output_device_id: String,
}

impl Default for GeneralSettings {
    fn default() -> Self {
        Self {
            launch_on_startup: false,
            start_minimized_to_tray: false,
            close_to_tray: true,
            audio_output_device_id: "default".to_string(),
        }
    }
}

/// Theme, vibrancy, music visualizers, custom wallpaper photo, and custom stylesheet preferences.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct AppearanceSettings {
    pub theme: ThemeMode,
    pub ui_style: UiStyleMode,
    pub visualizer_style: VisualizerStyleMode,
    pub artwork_style: ArtworkStyleMode,
    pub player_bar_visualizer: bool,
    pub beat_pulse: bool,
    pub vibrancy_effect: VibrancyMode,
    pub blur_intensity: u8,
    pub bg_brightness: u8,
    pub custom_bg_enabled: bool,
    pub custom_bg_blur: u8,
    pub custom_bg_opacity: u8,
    pub custom_bg_on_lyrics: bool,
    pub custom_css: String,
}

impl Default for AppearanceSettings {
    fn default() -> Self {
        Self {
            theme: ThemeMode::DynamicBackground,
            ui_style: UiStyleMode::Rounded,
            visualizer_style: VisualizerStyleMode::AuroraBars,
            artwork_style: ArtworkStyleMode::Standard,
            player_bar_visualizer: true,
            beat_pulse: true,
            vibrancy_effect: VibrancyMode::Mica,
            blur_intensity: 75,
            bg_brightness: 85,
            custom_bg_enabled: false,
            custom_bg_blur: 0,
            custom_bg_opacity: 85,
            custom_bg_on_lyrics: true,
            custom_css: String::new(),
        }
    }
}

/// Synced lyrics overlay and real-time translation settings.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct LyricsSettings {
    pub style: LyricsStyleMode,
    pub font_size: u16,
    pub blur_inactive_lines: bool,
    pub translation_enabled: bool,
    pub target_language: String,
}

impl Default for LyricsSettings {
    fn default() -> Self {
        Self {
            style: LyricsStyleMode::AppleMusic,
            font_size: 28,
            blur_inactive_lines: true,
            translation_enabled: false,
            target_language: "en".to_string(),
        }
    }
}

/// Global and in-app keyboard shortcut bindings.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct ShortcutSettings {
    // Global hotkeys (work system-wide even when minimized / in other apps)
    pub play_pause: String,
    pub next_track: String,
    pub previous_track: String,
    pub toggle_lyrics: String,
    // In-app shortcuts (work anywhere inside K2YouTube Music: YTM, Lyrics, Titlebar)
    pub app_play_pause: String,
    pub app_next_track: String,
    pub app_previous_track: String,
    pub app_seek_forward: String,
    pub app_seek_backward: String,
    pub app_volume_up: String,
    pub app_volume_down: String,
    pub app_toggle_mute: String,
    pub app_toggle_lyrics: String,
    pub app_open_settings: String,
}

impl Default for ShortcutSettings {
    fn default() -> Self {
        Self {
            play_pause: "MediaPlayPause".to_string(),
            next_track: "MediaTrackNext".to_string(),
            previous_track: "MediaTrackPrevious".to_string(),
            toggle_lyrics: "Ctrl+Shift+L".to_string(),
            app_play_pause: "Space".to_string(),
            app_next_track: "Ctrl+ArrowRight".to_string(),
            app_previous_track: "Ctrl+ArrowLeft".to_string(),
            app_seek_forward: "ArrowRight".to_string(),
            app_seek_backward: "ArrowLeft".to_string(),
            app_volume_up: "Ctrl+ArrowUp".to_string(),
            app_volume_down: "Ctrl+ArrowDown".to_string(),
            app_toggle_mute: "M".to_string(),
            app_toggle_lyrics: "L".to_string(),
            app_open_settings: "Ctrl+,".to_string(),
        }
    }
}

impl ShortcutSettings {
    /// Returns true if any system-wide global hotkey binding differs from `other`.
    pub fn global_bindings_differ(&self, other: &Self) -> bool {
        self.play_pause != other.play_pause
            || self.next_track != other.next_track
            || self.previous_track != other.previous_track
            || self.toggle_lyrics != other.toggle_lyrics
    }
}

/// Complete persisted user configuration stored in `%APPDATA%`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(default)]
pub struct AppConfig {
    pub general: GeneralSettings,
    pub appearance: AppearanceSettings,
    pub lyrics: LyricsSettings,
    pub shortcuts: ShortcutSettings,
}

impl AppConfig {
    /// Clamps numeric preferences and normalizes string fields so even a hand-edited
    /// `config.json` can never push out-of-range values into the shell or UI.
    pub fn sanitized(mut self) -> Self {
        self.appearance.blur_intensity = self.appearance.blur_intensity.min(100);
        self.appearance.bg_brightness = self.appearance.bg_brightness.clamp(20, 100);
        self.appearance.custom_bg_blur = self.appearance.custom_bg_blur.min(80);
        self.appearance.custom_bg_opacity = self.appearance.custom_bg_opacity.clamp(15, 100);
        self.lyrics.font_size = self.lyrics.font_size.clamp(16, 60);

        if self.general.audio_output_device_id.trim().is_empty() {
            self.general.audio_output_device_id = "default".to_string();
        }
        if self.lyrics.target_language.trim().is_empty() {
            self.lyrics.target_language = "en".to_string();
        }
        self
    }
}

/// Manages reading and serialized atomic persistence of `config.json` and custom background photo in `%APPDATA%`.
pub struct ConfigStore {
    path: PathBuf,
    custom_bg_path: PathBuf,
    io_lock: Mutex<()>,
}

impl ConfigStore {
    /// Resolves `%APPDATA%/<identifier>/config.json` using Tauri's config directory resolver.
    pub fn from_app(app: &AppHandle) -> AppResult<Self> {
        let dir = app
            .path()
            .app_config_dir()
            .map_err(|e| AppError::Config(format!("Failed to resolve app config dir: {e}")))?;
        fs::create_dir_all(&dir)?;
        Ok(Self {
            path: dir.join(CONFIG_FILE_NAME),
            custom_bg_path: dir.join(CUSTOM_BG_FILE_NAME),
            io_lock: Mutex::new(()),
        })
    }

    #[cfg(test)]
    pub fn path(&self) -> &Path {
        &self.path
    }

    /// Writes `contents` atomically using a unique temp file under `io_lock`, with a safe
    /// direct-write fallback if Windows Defender or another process transiently holds rename.
    fn write_atomic(&self, target: &PathBuf, contents: &str) -> AppResult<()> {
        let _guard = self
            .io_lock
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());

        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent)?;
        }

        let seq = TMP_WRITE_SEQ.fetch_add(1, Ordering::Relaxed);
        let file_name = target
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("config");
        let tmp_path = target.with_file_name(format!("{file_name}.{seq}.tmp"));

        fs::write(&tmp_path, contents)?;
        if let Err(_rename_err) = fs::rename(&tmp_path, target) {
            let _ = fs::remove_file(&tmp_path);
            fs::write(target, contents)?;
        }
        Ok(())
    }

    /// Loads configuration from disk, writing defaults when missing and backing up corrupt JSON
    /// files before recovering cleanly so user data is never silently lost.
    pub fn load_or_default(&self) -> AppResult<AppConfig> {
        if !self.path.exists() {
            let defaults = AppConfig::default();
            self.save(&defaults)?;
            return Ok(defaults);
        }

        let raw = fs::read_to_string(&self.path)?;
        match serde_json::from_str::<AppConfig>(&raw) {
            Ok(config) => Ok(config.sanitized()),
            Err(err) => {
                eprintln!(
                    "[K2YouTube Music] Warning: corrupt config at {} ({err}); backing up and falling back to defaults",
                    self.path.display()
                );
                let backup = self.path.with_extension("json.corrupt.bak");
                let _ = fs::copy(&self.path, &backup);
                Ok(AppConfig::default())
            }
        }
    }

    /// Persists sanitized configuration atomically via a serialized unique temporary file rename.
    pub fn save(&self, config: &AppConfig) -> AppResult<()> {
        let serialized = serde_json::to_string_pretty(config)?;
        self.write_atomic(&self.path, &serialized)
    }

    /// Saves a validated custom wallpaper (`data:image/...` or `https://...`) atomically to `%APPDATA%`.
    pub fn save_custom_background(&self, image_source: &str) -> AppResult<()> {
        let trimmed = image_source.trim();
        if trimmed.len() > MAX_CUSTOM_BG_BYTES {
            return Err(AppError::Config(
                "Custom background image exceeds the 6 MB limit".to_string(),
            ));
        }
        let valid_scheme = trimmed.starts_with("data:image/") || trimmed.starts_with("https://");
        if !valid_scheme {
            return Err(AppError::Config(
                "Custom background must be a local image or https:// image URL".to_string(),
            ));
        }

        self.write_atomic(&self.custom_bg_path, trimmed)
    }

    pub fn load_custom_background(&self) -> Option<String> {
        let _guard = self
            .io_lock
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if !self.custom_bg_path.exists() {
            return None;
        }
        fs::read_to_string(&self.custom_bg_path)
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
    }

    pub fn clear_custom_background(&self) -> AppResult<()> {
        let _guard = self
            .io_lock
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if self.custom_bg_path.exists() {
            fs::remove_file(&self.custom_bg_path)?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_config_dir(name: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        std::env::temp_dir().join(format!("pulse_ytm_test_{name}_{nanos}"))
    }

    #[test]
    fn config_round_trip_and_corrupt_fallback() -> AppResult<()> {
        let dir = temp_config_dir("roundtrip");
        let path = dir.join(CONFIG_FILE_NAME);
        let store = ConfigStore {
            path: path.clone(),
            custom_bg_path: dir.join(CUSTOM_BG_FILE_NAME),
            io_lock: Mutex::new(()),
        };
        assert_eq!(store.path(), path.as_path());

        let loaded_default = store.load_or_default()?;
        assert_eq!(loaded_default, AppConfig::default());
        assert!(path.exists());

        let mut updated = loaded_default;
        updated.general.close_to_tray = false;
        updated.appearance.theme = ThemeMode::MidnightOcean;
        updated.appearance.ui_style = UiStyleMode::Pill;
        updated.appearance.visualizer_style = VisualizerStyleMode::LiquidWave;
        updated.appearance.artwork_style = ArtworkStyleMode::Vinyl;
        updated.lyrics.style = LyricsStyleMode::NeonWave;
        updated.lyrics.target_language = "km".to_string();
        store.save(&updated)?;

        let reloaded = store.load_or_default()?;
        assert_eq!(reloaded, updated);

        // Verify older config.json files missing new visual & in-app shortcut fields deserialize cleanly
        fs::write(
            &path,
            r#"{"appearance":{"theme":"sakura_lofi"},"shortcuts":{"play_pause":"MediaPlayPause"}}"#,
        )?;
        let migrated = store.load_or_default()?;
        assert_eq!(migrated.appearance.theme, ThemeMode::SakuraLofi);
        assert_eq!(
            migrated.appearance.visualizer_style,
            VisualizerStyleMode::AuroraBars
        );
        assert_eq!(migrated.appearance.artwork_style, ArtworkStyleMode::Standard);
        assert_eq!(migrated.shortcuts.app_play_pause, "Space");
        assert_eq!(migrated.shortcuts.app_toggle_mute, "M");

        // Custom background persistence & validation
        assert!(store.save_custom_background("javascript:alert(1)").is_err());
        store.save_custom_background("data:image/png;base64,iVBORw0KGgo=")?;
        assert_eq!(
            store.load_custom_background().as_deref(),
            Some("data:image/png;base64,iVBORw0KGgo=")
        );
        store.clear_custom_background()?;
        assert!(store.load_custom_background().is_none());

        fs::write(&path, "{ invalid json")?;
        let recovered = store.load_or_default()?;
        assert_eq!(recovered, AppConfig::default());
        assert!(path.with_extension("json.corrupt.bak").exists());

        // Verify sanitization clamps extreme values from hand-edited config.json
        let mut extreme = AppConfig::default();
        extreme.appearance.blur_intensity = 250;
        extreme.appearance.bg_brightness = 5;
        extreme.appearance.custom_bg_blur = 200;
        extreme.appearance.custom_bg_opacity = 0;
        extreme.lyrics.font_size = 200;
        let clean = extreme.sanitized();
        assert_eq!(clean.appearance.blur_intensity, 100);
        assert_eq!(clean.appearance.bg_brightness, 20);
        assert_eq!(clean.appearance.custom_bg_blur, 80);
        assert_eq!(clean.appearance.custom_bg_opacity, 15);
        assert_eq!(clean.lyrics.font_size, 60);

        let _ = fs::remove_dir_all(dir);
        Ok(())
    }

    #[test]
    fn concurrent_saves_never_fail_or_corrupt() -> AppResult<()> {
        use std::sync::Arc;
        use std::thread;

        let dir = temp_config_dir("concurrent");
        let store = Arc::new(ConfigStore {
            path: dir.join(CONFIG_FILE_NAME),
            custom_bg_path: dir.join(CUSTOM_BG_FILE_NAME),
            io_lock: Mutex::new(()),
        });

        let mut handles = Vec::new();
        for i in 0..16u8 {
            let s = Arc::clone(&store);
            handles.push(thread::spawn(move || {
                let mut cfg = AppConfig::default();
                cfg.appearance.blur_intensity = 20 + i;
                cfg.appearance.bg_brightness = 50 + i;
                s.save(&cfg)
            }));
        }

        for h in handles {
            let res = h
                .join()
                .map_err(|_| AppError::Config("Thread join failed".to_string()))?;
            res?;
        }

        let final_cfg = store.load_or_default()?;
        assert!(final_cfg.appearance.blur_intensity >= 20);
        assert!(final_cfg.appearance.bg_brightness >= 50);

        let _ = fs::remove_dir_all(dir);
        Ok(())
    }
}

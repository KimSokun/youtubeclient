use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use souvlaki::MediaControls;

use crate::config::{AppConfig, ConfigStore};
use crate::error::AppResult;
use crate::lyrics::LyricsService;
use crate::theme::{PaletteCache, ThemePalette};
use crate::translate::TranslationService;

/// Active overlay panel rendered inside the Shadow DOM over YouTube Music.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum OverlayPanel {
    #[default]
    None,
    LyricsSplit,
    LyricsFull,
    Settings,
    Devices,
}

/// High-level playback transport commands routed to YouTube Music.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case", tag = "action", content = "value")]
pub enum PlaybackAction {
    PlayPause,
    Play,
    Pause,
    Next,
    Previous,
    Stop,
    SeekMs(u64),
    SeekRelativeMs(i64),
    SetVolume(f64),
    AdjustVolume(f64),
    ToggleMute,
}

/// Real-time playback state snapshot synchronized between YouTube Music, Rust, SMTC, and UI.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct PlaybackSnapshot {
    pub title: String,
    pub artist: String,
    pub album: String,
    pub cover_url: Option<String>,
    pub is_playing: bool,
    pub position_ms: u64,
    pub duration_ms: u64,
    pub volume: f64,
}

impl Default for PlaybackSnapshot {
    fn default() -> Self {
        Self {
            title: String::new(),
            artist: String::new(),
            album: String::new(),
            cover_url: None,
            is_playing: false,
            position_ms: 0,
            duration_ms: 0,
            volume: 1.0,
        }
    }
}

/// Change summary produced by `AppState::update_playback` so callers only wake peer
/// webviews or spawn palette fetches when relevant fields actually changed.
pub struct PlaybackUpdate {
    pub titlebar_changed: bool,
    pub new_cover: Option<(u64, String)>,
}

/// Thread-safe backend application state managed by Tauri.
/// Uses `RwLock` for low-contention concurrent reads and a dedicated save mutex to serialize
/// disk config writes without ever blocking readers.
pub struct AppState {
    config: RwLock<AppConfig>,
    config_write_lock: Mutex<()>,
    config_store: Arc<ConfigStore>,
    active_panel: RwLock<OverlayPanel>,
    playback: RwLock<PlaybackSnapshot>,
    palette: RwLock<ThemePalette>,
    last_cover_url: Mutex<Option<String>>,
    palette_generation: AtomicU64,
    palette_cache: Arc<PaletteCache>,
    http_client: reqwest::Client,
    lyrics_service: Arc<LyricsService>,
    translation_service: Arc<TranslationService>,
    media_controls: Mutex<Option<MediaControls>>,
}

impl AppState {
    pub fn new(
        config: AppConfig,
        config_store: Arc<ConfigStore>,
        lyrics_service: Arc<LyricsService>,
        translation_service: Arc<TranslationService>,
    ) -> AppResult<Self> {
        // Tuned persistent connection pool with warm TLS reuse across LRCLIB, Translate & album art.
        let http_client = reqwest::Client::builder()
            .user_agent(concat!("K2YouTubeMusic/", env!("CARGO_PKG_VERSION")))
            .connect_timeout(Duration::from_secs(5))
            .timeout(Duration::from_secs(12))
            .pool_max_idle_per_host(6)
            .pool_idle_timeout(Duration::from_secs(90))
            .tcp_keepalive(Duration::from_secs(30))
            .tcp_nodelay(true)
            .build()?;

        Ok(Self {
            config: RwLock::new(config.sanitized()),
            config_write_lock: Mutex::new(()),
            config_store,
            active_panel: RwLock::new(OverlayPanel::None),
            playback: RwLock::new(PlaybackSnapshot::default()),
            palette: RwLock::new(ThemePalette::default()),
            last_cover_url: Mutex::new(None),
            palette_generation: AtomicU64::new(0),
            palette_cache: Arc::new(PaletteCache::new()),
            http_client,
            lyrics_service,
            translation_service,
            media_controls: Mutex::new(None),
        })
    }

    pub fn http_client(&self) -> reqwest::Client {
        self.http_client.clone()
    }

    pub fn palette_cache(&self) -> Arc<PaletteCache> {
        Arc::clone(&self.palette_cache)
    }

    pub fn lyrics_service(&self) -> Arc<LyricsService> {
        Arc::clone(&self.lyrics_service)
    }

    pub fn translation_service(&self) -> Arc<TranslationService> {
        Arc::clone(&self.translation_service)
    }

    pub fn config_store(&self) -> Arc<ConfigStore> {
        Arc::clone(&self.config_store)
    }

    pub fn config_snapshot(&self) -> AppResult<AppConfig> {
        let guard = self
            .config
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        Ok(guard.clone())
    }

    /// Serializes disk persistence via `config_write_lock` without holding the `RwLock` across
    /// disk I/O so readers never stall while returning `(previous, sanitized_saved)`.
    pub fn update_config(&self, next: AppConfig) -> AppResult<(AppConfig, AppConfig)> {
        let _write_guard = self
            .config_write_lock
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let sanitized = next.sanitized();
        self.config_store.save(&sanitized)?;
        let mut guard = self
            .config
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let previous = guard.clone();
        *guard = sanitized.clone();
        Ok((previous, sanitized))
    }

    pub fn close_to_tray_enabled(&self) -> bool {
        self.config
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .general
            .close_to_tray
    }

    pub fn active_panel(&self) -> OverlayPanel {
        *self
            .active_panel
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub fn set_active_panel(&self, panel: OverlayPanel) -> AppResult<()> {
        let mut guard = self
            .active_panel
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        *guard = panel;
        Ok(())
    }

    pub fn set_media_controls(&self, controls: MediaControls) -> AppResult<()> {
        let mut guard = self
            .media_controls
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        *guard = Some(controls);
        Ok(())
    }

    pub fn with_media_controls<F>(&self, f: F) -> AppResult<()>
    where
        F: FnOnce(&mut MediaControls) -> AppResult<()>,
    {
        let mut guard = self
            .media_controls
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(controls) = guard.as_mut() {
            f(controls)?;
        }
        Ok(())
    }

    /// Updates playback snapshot, detects titlebar-visible changes (`title`/`artist`/`cover_url`/`is_playing`),
    /// and if album artwork changed, advances the monotonic `palette_generation` so stale
    /// background palette tasks from skipped tracks can never overwrite the active track's colors.
    pub fn update_playback(&self, mut snapshot: PlaybackSnapshot) -> AppResult<PlaybackUpdate> {
        snapshot.volume = if snapshot.volume.is_finite() {
            snapshot.volume.clamp(0.0, 1.0)
        } else {
            1.0
        };

        let new_cover = {
            let mut last = self
                .last_cover_url
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if *last != snapshot.cover_url {
                *last = snapshot.cover_url.clone();
                let generation = self.palette_generation.fetch_add(1, Ordering::AcqRel) + 1;
                snapshot.cover_url.clone().map(|url| (generation, url))
            } else {
                None
            }
        };

        let mut guard = self
            .playback
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let titlebar_changed = guard.title != snapshot.title
            || guard.artist != snapshot.artist
            || guard.cover_url != snapshot.cover_url
            || guard.is_playing != snapshot.is_playing;
        *guard = snapshot;
        Ok(PlaybackUpdate {
            titlebar_changed,
            new_cover,
        })
    }

    pub fn is_palette_generation_current(&self, generation: u64) -> bool {
        self.palette_generation.load(Ordering::Acquire) == generation
    }

    pub fn playback_snapshot(&self) -> PlaybackSnapshot {
        self.playback
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone()
    }

    pub fn set_palette(&self, palette: ThemePalette) -> AppResult<()> {
        let mut guard = self
            .palette
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        *guard = palette;
        Ok(())
    }

    pub fn palette_snapshot(&self) -> ThemePalette {
        self.palette
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn all_typescript_ipc_panels_and_playback_actions_deserialize() -> AppResult<()> {
        for panel in ["none", "lyrics_split", "lyrics_full", "settings", "devices"] {
            let parsed: OverlayPanel = serde_json::from_str(&format!("\"{panel}\""))?;
            assert_eq!(serde_json::to_string(&parsed)?, format!("\"{panel}\""));
        }

        let actions = [
            r#"{"action":"play_pause"}"#,
            r#"{"action":"play"}"#,
            r#"{"action":"pause"}"#,
            r#"{"action":"next"}"#,
            r#"{"action":"previous"}"#,
            r#"{"action":"stop"}"#,
            r#"{"action":"seek_ms","value":12000}"#,
            r#"{"action":"seek_relative_ms","value":-5000}"#,
            r#"{"action":"set_volume","value":0.75}"#,
            r#"{"action":"adjust_volume","value":0.05}"#,
            r#"{"action":"toggle_mute"}"#,
        ];
        for raw in actions {
            let parsed: PlaybackAction = serde_json::from_str(raw)?;
            let round = serde_json::to_string(&parsed)?;
            assert!(round.contains("\"action\""));
        }

        Ok(())
    }
}

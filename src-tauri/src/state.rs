use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use souvlaki::MediaControls;

use crate::config::{AppConfig, ConfigStore};
use crate::error::{AppError, AppResult};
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
    SetVolume(f64),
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

/// Thread-safe backend application state managed by Tauri.
pub struct AppState {
    config: Mutex<AppConfig>,
    config_store: Arc<ConfigStore>,
    active_panel: Mutex<OverlayPanel>,
    playback: Mutex<PlaybackSnapshot>,
    palette: Mutex<ThemePalette>,
    last_cover_url: Mutex<Option<String>>,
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
        let http_client = reqwest::Client::builder()
            .user_agent("K2YouTubeMusic/0.2.1")
            .build()?;

        Ok(Self {
            config: Mutex::new(config),
            config_store,
            active_panel: Mutex::new(OverlayPanel::None),
            playback: Mutex::new(PlaybackSnapshot::default()),
            palette: Mutex::new(ThemePalette::default()),
            last_cover_url: Mutex::new(None),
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
        self.config
            .lock()
            .map(|guard| guard.clone())
            .map_err(|_| AppError::Config("Config mutex poisoned".to_string()))
    }

    /// Atomically updates both in-memory config and `%APPDATA%/config.json` under the config lock,
    /// returning `(previous, saved)` so callers only reapply OS side-effects that actually changed.
    pub fn update_config(&self, next: AppConfig) -> AppResult<(AppConfig, AppConfig)> {
        let mut guard = self
            .config
            .lock()
            .map_err(|_| AppError::Config("Config mutex poisoned".to_string()))?;
        let previous = guard.clone();
        self.config_store.save(&next)?;
        *guard = next.clone();
        Ok((previous, next))
    }

    pub fn close_to_tray_enabled(&self) -> bool {
        self.config
            .lock()
            .map(|guard| guard.general.close_to_tray)
            .unwrap_or(true)
    }

    pub fn active_panel(&self) -> OverlayPanel {
        self.active_panel
            .lock()
            .map(|guard| *guard)
            .unwrap_or(OverlayPanel::None)
    }

    pub fn set_active_panel(&self, panel: OverlayPanel) -> AppResult<()> {
        let mut guard = self
            .active_panel
            .lock()
            .map_err(|_| AppError::Shell("Panel mutex poisoned".to_string()))?;
        *guard = panel;
        Ok(())
    }

    pub fn set_media_controls(&self, controls: MediaControls) -> AppResult<()> {
        let mut guard = self
            .media_controls
            .lock()
            .map_err(|_| AppError::MediaControls("Media controls mutex poisoned".to_string()))?;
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
            .map_err(|_| AppError::MediaControls("Media controls mutex poisoned".to_string()))?;
        if let Some(controls) = guard.as_mut() {
            f(controls)?;
        }
        Ok(())
    }

    pub fn update_playback(&self, snapshot: PlaybackSnapshot) -> AppResult<Option<String>> {
        let new_cover = {
            let mut last = self
                .last_cover_url
                .lock()
                .map_err(|_| AppError::Shell("Cover mutex poisoned".to_string()))?;
            if *last != snapshot.cover_url {
                *last = snapshot.cover_url.clone();
                snapshot.cover_url.clone()
            } else {
                None
            }
        };

        let mut guard = self
            .playback
            .lock()
            .map_err(|_| AppError::Shell("Playback mutex poisoned".to_string()))?;
        *guard = snapshot;
        Ok(new_cover)
    }

    pub fn playback_snapshot(&self) -> PlaybackSnapshot {
        self.playback
            .lock()
            .map(|guard| guard.clone())
            .unwrap_or_default()
    }

    pub fn set_palette(&self, palette: ThemePalette) -> AppResult<()> {
        let mut guard = self
            .palette
            .lock()
            .map_err(|_| AppError::Shell("Palette mutex poisoned".to_string()))?;
        *guard = palette;
        Ok(())
    }

    pub fn palette_snapshot(&self) -> ThemePalette {
        self.palette
            .lock()
            .map(|guard| guard.clone())
            .unwrap_or_default()
    }
}

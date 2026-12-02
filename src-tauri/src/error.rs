use serde::Serialize;
use thiserror::Error;

/// Unified application error type for IPC commands and backend subsystems.
#[derive(Debug, Error)]
pub enum AppError {
    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),

    #[error("JSON serialization error: {0}")]
    Json(#[from] serde_json::Error),

    #[error("Tauri runtime error: {0}")]
    Tauri(#[from] tauri::Error),

    #[error("Window vibrancy error: {0}")]
    Vibrancy(#[from] window_vibrancy::Error),

    #[error("Global shortcut error: {0}")]
    Shortcut(#[from] tauri_plugin_global_shortcut::Error),

    #[error("HTTP request error: {0}")]
    Http(#[from] reqwest::Error),

    #[error("URL parse error: {0}")]
    Url(#[from] url::ParseError),

    #[error("Image decode error: {0}")]
    Image(String),

    #[error("Lyrics error: {0}")]
    Lyrics(String),

    #[error("Translation error: {0}")]
    Translation(String),

    #[error("Windows media controls error: {0}")]
    MediaControls(String),

    #[error("Configuration error: {0}")]
    Config(String),

    #[error("Native shell error: {0}")]
    Shell(String),
}

impl Serialize for AppError {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: serde::Serializer,
    {
        serializer.serialize_str(&self.to_string())
    }
}

pub type AppResult<T> = Result<T, AppError>;

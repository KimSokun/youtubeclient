use std::fs;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use crate::error::{AppError, AppResult};
use crate::lyrics::{fnv1a_hex, save_json_atomic};

const BATCH_SIZE: usize = 18;
const LINE_DELIMITER: &str = "\n";

#[derive(Debug, Clone, Serialize, Deserialize)]
struct CachedTranslation {
    track_key: String,
    target_lang: String,
    lines: Vec<String>,
}

/// Translates lyric lines with local disk caching in `%APPDATA%` to prevent redundant network calls.
pub struct TranslationService {
    cache_dir: PathBuf,
}

impl TranslationService {
    pub fn from_app(app: &AppHandle) -> AppResult<Self> {
        let dir = app
            .path()
            .app_config_dir()
            .map_err(|e| {
                AppError::Translation(format!("Failed to resolve translation cache dir: {e}"))
            })?
            .join("cache")
            .join("translations");
        fs::create_dir_all(&dir)?;
        Ok(Self { cache_dir: dir })
    }

    pub async fn translate_lines(
        &self,
        client: &reqwest::Client,
        track_key: &str,
        target_lang: &str,
        source_lines: &[String],
    ) -> AppResult<Vec<String>> {
        if source_lines.is_empty() {
            return Ok(Vec::new());
        }

        let lang = sanitize_lang_code(target_lang);
        let cache_key = format!("{track_key}::{lang}::{}", source_lines.len());
        let cache_file = self.cache_dir.join(format!("{}.json", fnv1a_hex(&cache_key)));

        if cache_file.exists()
            && let Ok(raw) = fs::read_to_string(&cache_file)
            && let Ok(cached) = serde_json::from_str::<CachedTranslation>(&raw)
            && cached.lines.len() == source_lines.len()
        {
            return Ok(cached.lines);
        }

        let mut translated = Vec::with_capacity(source_lines.len());
        for chunk in source_lines.chunks(BATCH_SIZE) {
            let batch_result = translate_batch(client, &lang, chunk).await?;
            translated.extend(batch_result);
        }

        let record = CachedTranslation {
            track_key: track_key.to_string(),
            target_lang: lang,
            lines: translated.clone(),
        };
        let _ = save_json_atomic(&cache_file, &record);
        Ok(translated)
    }
}

async fn translate_batch(
    client: &reqwest::Client,
    target_lang: &str,
    chunk: &[String],
) -> AppResult<Vec<String>> {
    let joined = chunk
        .iter()
        .map(|s| s.replace('\n', " "))
        .collect::<Vec<_>>()
        .join(LINE_DELIMITER);

    let resp = client
        .get("https://translate.googleapis.com/translate_a/single")
        .query(&[
            ("client", "gtx"),
            ("sl", "auto"),
            ("tl", target_lang),
            ("dt", "t"),
            ("q", joined.as_str()),
        ])
        .timeout(std::time::Duration::from_secs(10))
        .send()
        .await?
        .error_for_status()?;

    let payload: serde_json::Value = resp.json().await?;
    let full_text = extract_translated_text(&payload);
    let mut split: Vec<String> = full_text
        .split('\n')
        .map(|s| s.trim().to_string())
        .collect();

    // Ensure 1:1 alignment with input lines even if the remote translator merged/split trailing lines.
    split.resize(chunk.len(), String::new());
    Ok(split)
}

fn extract_translated_text(payload: &serde_json::Value) -> String {
    let mut out = String::new();
    if let Some(sentences) = payload.get(0).and_then(|v| v.as_array()) {
        for sentence in sentences {
            if let Some(segment) = sentence.get(0).and_then(|v| v.as_str()) {
                out.push_str(segment);
            }
        }
    }
    out
}

fn sanitize_lang_code(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || !trimmed
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-')
    {
        return "en".to_string();
    }
    trimmed.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_segments_from_translate_payload() {
        let json = serde_json::json!([
            [
                ["សួស្តី\n", "Hello\n", null, null, 1],
                ["ពិភពលោក", "World", null, null, 1]
            ],
            null,
            "en"
        ]);
        let extracted = extract_translated_text(&json);
        let lines: Vec<&str> = extracted.split('\n').collect();
        assert_eq!(lines, vec!["សួស្តី", "ពិភពលោក"]);
    }
}

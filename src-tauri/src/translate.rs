use std::collections::{HashMap, VecDeque};
use std::fs;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};
use tokio::sync::Semaphore;
use tokio::task::JoinSet;

use crate::error::{AppError, AppResult};
use crate::lyrics::{MAX_DISK_CACHE_FILES, fnv1a_hex, prune_cache_dir, save_json_atomic};

const BATCH_SIZE: usize = 18;
const MAX_CONCURRENT_BATCHES: usize = 4;
const MAX_TRANSLATION_MEM_ENTRIES: usize = 64;
const LINE_DELIMITER: &str = "\n";

#[derive(Debug, Clone, Serialize, Deserialize)]
struct CachedTranslation {
    track_key: String,
    target_lang: String,
    lines: Vec<String>,
}

struct TranslationMemCache {
    entries: HashMap<String, Vec<String>>,
    order: VecDeque<String>,
}

/// Translates lyric lines concurrently (up to 4 batches in parallel) with automatic retries,
/// bounded in-memory LRU caching, and non-blocking `%APPDATA%` disk caching.
pub struct TranslationService {
    cache_dir: PathBuf,
    mem_cache: Mutex<TranslationMemCache>,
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
        Ok(Self {
            cache_dir: dir,
            mem_cache: Mutex::new(TranslationMemCache {
                entries: HashMap::new(),
                order: VecDeque::new(),
            }),
        })
    }

    pub fn spawn_cache_pruner(&self) {
        let dir = self.cache_dir.clone();
        tauri::async_runtime::spawn_blocking(move || {
            prune_cache_dir(&dir, MAX_DISK_CACHE_FILES);
        });
    }

    fn get_mem_cached(&self, key: &str) -> Option<Vec<String>> {
        let mut guard = self
            .mem_cache
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let val = guard.entries.get(key).cloned()?;
        if let Some(pos) = guard.order.iter().position(|k| k == key) {
            guard.order.remove(pos);
        }
        guard.order.push_back(key.to_string());
        Some(val)
    }

    fn insert_mem_cached(&self, key: String, lines: Vec<String>) {
        let mut guard = self
            .mem_cache
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(pos) = guard.order.iter().position(|k| k == &key) {
            guard.order.remove(pos);
        } else if guard.entries.len() >= MAX_TRANSLATION_MEM_ENTRIES
            && let Some(oldest) = guard.order.pop_front()
        {
            guard.entries.remove(&oldest);
        }
        guard.order.push_back(key.clone());
        guard.entries.insert(key, lines);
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

        // Tier 1: Instant 0ms in-memory LRU hit
        if let Some(hit) = self.get_mem_cached(&cache_key)
            && hit.len() == source_lines.len()
        {
            return Ok(hit);
        }

        let cache_file = self.cache_dir.join(format!("{}.json", fnv1a_hex(&cache_key)));

        // Tier 2: Non-blocking disk cache hit
        let expected_len = source_lines.len();
        let path_clone = cache_file.clone();
        let disk_hit = tokio::task::spawn_blocking(move || {
            if !path_clone.exists() {
                return None;
            }
            let raw = fs::read_to_string(&path_clone).ok()?;
            let cached = serde_json::from_str::<CachedTranslation>(&raw).ok()?;
            (cached.lines.len() == expected_len).then_some(cached.lines)
        })
        .await
        .ok()
        .flatten();

        if let Some(lines) = disk_hit {
            self.insert_mem_cached(cache_key, lines.clone());
            return Ok(lines);
        }

        // Tier 3: Deduplicate repeated chorus lines and skip blank separators (faster + immune to newline shifts)
        let (unique_lines, line_mapping) = prepare_unique_non_empty_lines(source_lines);
        if unique_lines.is_empty() {
            return Ok(vec![String::new(); source_lines.len()]);
        }

        let chunks: Vec<Vec<String>> = unique_lines
            .chunks(BATCH_SIZE)
            .map(|c| c.to_vec())
            .collect();
        let num_chunks = chunks.len();
        let semaphore = Arc::new(Semaphore::new(MAX_CONCURRENT_BATCHES));
        let mut join_set: JoinSet<(usize, AppResult<Vec<String>>)> = JoinSet::new();

        for (idx, chunk) in chunks.into_iter().enumerate() {
            let permit_sem = Arc::clone(&semaphore);
            let http = client.clone();
            let tl = lang.clone();
            join_set.spawn(async move {
                let _permit = permit_sem.acquire_owned().await;
                let res = translate_batch_with_retry(&http, &tl, &chunk).await;
                (idx, res)
            });
        }

        let mut ordered: Vec<Option<Vec<String>>> = vec![None; num_chunks];
        let mut any_failed = false;

        while let Some(joined) = join_set.join_next().await {
            if let Ok((idx, res)) = joined {
                match res {
                    Ok(batch) => {
                        if let Some(slot) = ordered.get_mut(idx) {
                            *slot = Some(batch);
                        }
                    }
                    Err(err) => {
                        any_failed = true;
                        eprintln!(
                            "[K2YouTube Music] Translation batch {idx} warning: {err}"
                        );
                    }
                }
            } else {
                any_failed = true;
            }
        }

        let mut unique_translated = Vec::with_capacity(unique_lines.len());
        let mut all_failed = true;
        for (idx, slot) in ordered.into_iter().enumerate() {
            let start = idx * BATCH_SIZE;
            let end = (start + BATCH_SIZE).min(unique_lines.len());
            match slot {
                Some(batch) => {
                    all_failed = false;
                    unique_translated.extend(batch);
                }
                None => {
                    unique_translated.extend_from_slice(&unique_lines[start..end]);
                }
            }
        }

        if all_failed {
            return Err(AppError::Translation(
                "Translation service temporarily unavailable".to_string(),
            ));
        }

        let translated = restore_translated_lines(&unique_lines, &unique_translated, &line_mapping);

        // Only persist complete clean translations to cache (never cache partial fallbacks)
        if !any_failed {
            self.insert_mem_cached(cache_key, translated.clone());
            let record = CachedTranslation {
                track_key: track_key.to_string(),
                target_lang: lang,
                lines: translated.clone(),
            };
            drop(tokio::task::spawn_blocking(move || {
                let _ = save_json_atomic(&cache_file, &record);
            }));
        }

        Ok(translated)
    }
}

async fn translate_batch_with_retry(
    client: &reqwest::Client,
    target_lang: &str,
    chunk: &[String],
) -> AppResult<Vec<String>> {
    let mut last_err: Option<AppError> = None;
    for attempt in 0..3u8 {
        match translate_batch(client, target_lang, chunk).await {
            Ok(res) => return Ok(res),
            Err(err) => {
                last_err = Some(err);
                if attempt < 2 {
                    let backoff_ms = if attempt == 0 { 280 } else { 700 };
                    tokio::time::sleep(Duration::from_millis(backoff_ms)).await;
                }
            }
        }
    }
    Err(last_err.unwrap_or_else(|| AppError::Translation("Translation batch failed".to_string())))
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
        .timeout(Duration::from_secs(9))
        .send()
        .await?
        .error_for_status()?;

    let payload: serde_json::Value = resp.json().await?;
    let full_text = extract_translated_text(&payload);
    let mut split: Vec<String> = full_text
        .trim_end_matches(['\r', '\n'])
        .split('\n')
        .map(|s| s.trim().to_string())
        .collect();

    // Ensure 1:1 alignment with input lines even if the remote translator merged/split trailing lines.
    split.resize(chunk.len(), String::new());
    Ok(split)
}

/// Deduplicates non-empty lyric lines so repeated choruses translate once without newline drift.
fn prepare_unique_non_empty_lines(source: &[String]) -> (Vec<String>, Vec<Option<usize>>) {
    let mut unique: Vec<String> = Vec::new();
    let mut index_by_text: HashMap<String, usize> = HashMap::new();
    let mut mapping: Vec<Option<usize>> = Vec::with_capacity(source.len());

    for raw in source {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            mapping.push(None);
            continue;
        }
        let normalized = trimmed.replace('\n', " ");
        if let Some(&existing_idx) = index_by_text.get(&normalized) {
            mapping.push(Some(existing_idx));
        } else {
            let idx = unique.len();
            index_by_text.insert(normalized.clone(), idx);
            unique.push(normalized);
            mapping.push(Some(idx));
        }
    }

    (unique, mapping)
}

fn restore_translated_lines(
    unique_source: &[String],
    unique_translated: &[String],
    mapping: &[Option<usize>],
) -> Vec<String> {
    mapping
        .iter()
        .map(|slot| match *slot {
            Some(idx) => {
                let candidate = unique_translated
                    .get(idx)
                    .map(|s| s.trim())
                    .filter(|s| !s.is_empty());
                candidate
                    .map(str::to_string)
                    .unwrap_or_else(|| unique_source.get(idx).cloned().unwrap_or_default())
            }
            None => String::new(),
        })
        .collect()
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

    #[test]
    fn deduplicates_chorus_and_preserves_blank_lines() {
        let source = vec![
            "Hello world".to_string(),
            "   ".to_string(),
            "La la la".to_string(),
            "Hello world".to_string(),
            "".to_string(),
            "La la la".to_string(),
        ];
        let (unique, mapping) = prepare_unique_non_empty_lines(&source);
        assert_eq!(unique, vec!["Hello world", "La la la"]);

        let translated_unique = vec!["សួស្តីពិភពលោក".to_string(), "".to_string()];
        let restored = restore_translated_lines(&unique, &translated_unique, &mapping);
        assert_eq!(
            restored,
            vec![
                "សួស្តីពិភពលោក",
                "",
                "La la la",
                "សួស្តីពិភពលោក",
                "",
                "La la la"
            ]
        );
    }

    #[test]
    fn sanitize_lang_code_blocks_invalid_inputs() {
        assert_eq!(sanitize_lang_code("km"), "km");
        assert_eq!(sanitize_lang_code("zh-CN"), "zh-CN");
        assert_eq!(sanitize_lang_code("km&foo=bar"), "en");
        assert_eq!(sanitize_lang_code("   "), "en");
    }
}

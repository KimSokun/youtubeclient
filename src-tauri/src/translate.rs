use std::collections::{HashMap, VecDeque};
use std::fs;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};
use tokio::sync::{Notify, Semaphore};
use tokio::task::JoinSet;

use crate::error::{AppError, AppResult};
use crate::lyrics::{MAX_DISK_CACHE_FILES, fnv1a_hex, prune_cache_dir, save_json_atomic};

const TRANSLATE_CACHE_VERSION: &str = "t3";
const BATCH_SIZE: usize = 12;
/// Bounds GET query payloads so multi-byte scripts (Khmer/CJK = 9 URL-encoded chars per char)
/// never hit HTTP 414 URI Too Long and force slow single-line fallbacks.
const MAX_BATCH_URL_BYTES: usize = 1200;
const MAX_CONCURRENT_BATCHES: usize = 4;
const MAX_CONCURRENT_SINGLE_FALLBACKS: usize = 6;
const MAX_TRANSLATION_MEM_ENTRIES: usize = 64;
const LINE_DELIMITER: &str = "\n";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
enum ScriptBucket {
    Khmer,
    Hangul,
    Japanese,
    Thai,
    Arabic,
    Devanagari,
    Cyrillic,
    Han,
    Latin,
}

impl ScriptBucket {
    fn classify(text: &str) -> Self {
        let mut saw_han = false;
        for ch in text.chars() {
            if let Some(script) = detect_non_latin_script(ch) {
                if script == Self::Han {
                    saw_han = true;
                } else {
                    return script;
                }
            }
        }
        if saw_han {
            Self::Han
        } else {
            Self::Latin
        }
    }

    /// Explicit `sl` hint when script uniquely determines source language.
    /// Latin/Han/Cyrillic use `"auto"` so Romance, Germanic, Chinese, Russian, etc. auto-detect cleanly.
    const fn source_lang(self) -> &'static str {
        match self {
            Self::Khmer => "km",
            Self::Hangul => "ko",
            Self::Japanese => "ja",
            Self::Thai => "th",
            Self::Arabic => "ar",
            Self::Devanagari => "hi",
            Self::Cyrillic | Self::Han | Self::Latin => "auto",
        }
    }

    fn matches_target_lang(self, lang: &str) -> bool {
        let base = lang.split('-').next().unwrap_or(lang);
        match self {
            Self::Khmer => base.eq_ignore_ascii_case("km"),
            Self::Hangul => base.eq_ignore_ascii_case("ko"),
            Self::Japanese => base.eq_ignore_ascii_case("ja"),
            Self::Han => base.eq_ignore_ascii_case("zh") || base.eq_ignore_ascii_case("ja"),
            Self::Thai => base.eq_ignore_ascii_case("th"),
            Self::Arabic => base.eq_ignore_ascii_case("ar"),
            Self::Devanagari => base.eq_ignore_ascii_case("hi"),
            Self::Cyrillic => base.eq_ignore_ascii_case("ru") || base.eq_ignore_ascii_case("uk"),
            Self::Latin => {
                base.eq_ignore_ascii_case("en")
                    || base.eq_ignore_ascii_case("es")
                    || base.eq_ignore_ascii_case("fr")
                    || base.eq_ignore_ascii_case("de")
                    || base.eq_ignore_ascii_case("pt")
                    || base.eq_ignore_ascii_case("it")
                    || base.eq_ignore_ascii_case("id")
                    || base.eq_ignore_ascii_case("vi")
            }
        }
    }
}

struct TranslationJob {
    indices: Vec<usize>,
    lines: Vec<String>,
    source_lang: &'static str,
}

enum BatchOutcome {
    Aligned(Vec<String>),
    Misaligned,
}

fn detect_non_latin_script(ch: char) -> Option<ScriptBucket> {
    match ch {
        '\u{1780}'..='\u{17FF}' | '\u{19E0}'..='\u{19FF}' => Some(ScriptBucket::Khmer),
        '\u{AC00}'..='\u{D7AF}' | '\u{1100}'..='\u{11FF}' | '\u{3130}'..='\u{318F}' => {
            Some(ScriptBucket::Hangul)
        }
        '\u{3040}'..='\u{309F}' | '\u{30A0}'..='\u{30FF}' | '\u{FF66}'..='\u{FF9D}' => {
            Some(ScriptBucket::Japanese)
        }
        '\u{0E00}'..='\u{0E7F}' => Some(ScriptBucket::Thai),
        '\u{0600}'..='\u{06FF}' | '\u{0750}'..='\u{077F}' => Some(ScriptBucket::Arabic),
        '\u{0900}'..='\u{097F}' => Some(ScriptBucket::Devanagari),
        '\u{0400}'..='\u{04FF}' => Some(ScriptBucket::Cyrillic),
        '\u{4E00}'..='\u{9FFF}' | '\u{3400}'..='\u{4DBF}' => Some(ScriptBucket::Han),
        _ => None,
    }
}

fn build_translation_cache_key(
    track_key: &str,
    target_lang: &str,
    source_lines: &[String],
) -> String {
    let content_sig = fnv1a_hex(&source_lines.join("\n"));
    format!(
        "{TRANSLATE_CACHE_VERSION}::{track_key}::{target_lang}::{}::{content_sig}",
        source_lines.len()
    )
}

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
/// bounded in-memory LRU caching, single-flight in-flight coalescing, and non-blocking `%APPDATA%` disk caching.
pub struct TranslationService {
    cache_dir: PathBuf,
    mem_cache: Mutex<TranslationMemCache>,
    in_flight: Mutex<HashMap<String, Arc<Notify>>>,
}

struct TranslateFlightGuard<'a> {
    service: &'a TranslationService,
    key: String,
    notify: Arc<Notify>,
}

impl Drop for TranslateFlightGuard<'_> {
    fn drop(&mut self) {
        let mut guard = self
            .service
            .in_flight
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        guard.remove(&self.key);
        self.notify.notify_waiters();
    }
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
            in_flight: Mutex::new(HashMap::new()),
        })
    }

    fn acquire_flight(&self, key: &str) -> Result<TranslateFlightGuard<'_>, Arc<Notify>> {
        let mut guard = self
            .in_flight
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(existing) = guard.get(key) {
            return Err(Arc::clone(existing));
        }
        let notify = Arc::new(Notify::new());
        guard.insert(key.to_string(), Arc::clone(&notify));
        Ok(TranslateFlightGuard {
            service: self,
            key: key.to_string(),
            notify,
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
        let cache_key = build_translation_cache_key(track_key, &lang, source_lines);

        // Tier 1: Instant 0ms in-memory LRU hit
        if let Some(hit) = self.get_mem_cached(&cache_key)
            && hit.len() == source_lines.len()
        {
            return Ok(hit);
        }

        // Coalesce concurrent requests for the exact same (track, target_lang, lines) payload
        let _flight_guard = loop {
            match self.acquire_flight(&cache_key) {
                Ok(guard) => break guard,
                Err(notify) => {
                    notify.notified().await;
                    if let Some(hit) = self.get_mem_cached(&cache_key)
                        && hit.len() == source_lines.len()
                    {
                        return Ok(hit);
                    }
                }
            }
        };

        if let Some(hit) = self.get_mem_cached(&cache_key)
            && hit.len() == source_lines.len()
        {
            return Ok(hit);
        }

        let cache_file = self.cache_dir.join(format!("{}.json", fnv1a_hex(&cache_key)));

        // Tier 2: Non-blocking disk cache hit
        let expected_len = source_lines.len();
        let expected_lang = lang.clone();
        let path_clone = cache_file.clone();
        let disk_hit = tokio::task::spawn_blocking(move || {
            if !path_clone.exists() {
                return None;
            }
            let raw = fs::read_to_string(&path_clone).ok()?;
            let cached = serde_json::from_str::<CachedTranslation>(&raw).ok()?;
            (cached.lines.len() == expected_len && cached.target_lang == expected_lang)
                .then_some(cached.lines)
        })
        .await
        .ok()
        .flatten();

        if let Some(lines) = disk_hit {
            self.insert_mem_cached(cache_key, lines.clone());
            return Ok(lines);
        }

        // Tier 3: Deduplicate repeated chorus lines and group by dominant script so
        // multi-script lyrics (e.g. Korean + English) never get misdetected by `sl=auto`.
        let (unique_lines, line_mapping) = prepare_unique_non_empty_lines(source_lines);
        if unique_lines.is_empty() {
            return Ok(vec![String::new(); source_lines.len()]);
        }

        let jobs = build_script_batches(&unique_lines, &lang);
        if jobs.is_empty() {
            let passthrough = restore_translated_lines(&unique_lines, &unique_lines, &line_mapping);
            self.insert_mem_cached(cache_key, passthrough.clone());
            return Ok(passthrough);
        }
        let semaphore = Arc::new(Semaphore::new(MAX_CONCURRENT_BATCHES));
        let mut join_set: JoinSet<(Vec<usize>, AppResult<Vec<String>>)> = JoinSet::new();

        for job in jobs {
            let permit_sem = Arc::clone(&semaphore);
            let http = client.clone();
            let tl = lang.clone();
            let indices = job.indices;
            let lines = job.lines;
            let source_lang = job.source_lang;
            join_set.spawn(async move {
                let _permit = permit_sem.acquire_owned().await;
                let res = translate_chunk_with_fallback(&http, source_lang, &tl, &lines).await;
                (indices, res)
            });
        }

        let mut unique_translated = unique_lines.clone();
        let mut any_failed = false;
        let mut any_succeeded = false;

        while let Some(joined) = join_set.join_next().await {
            match joined {
                Ok((indices, Ok(batch))) if batch.len() == indices.len() => {
                    any_succeeded = true;
                    for (slot_idx, translated_line) in indices.into_iter().zip(batch) {
                        if let Some(slot) = unique_translated.get_mut(slot_idx) {
                            *slot = translated_line;
                        }
                    }
                }
                Ok((_, Ok(_))) => {
                    any_failed = true;
                }
                Ok((_, Err(err))) => {
                    any_failed = true;
                    eprintln!("[K2YouTube Music] Translation job warning: {err}");
                }
                Err(_) => {
                    any_failed = true;
                }
            }
        }

        if !any_succeeded {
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

/// Estimates URL-encoded length (`%XX` = 3 chars for non-unreserved bytes) to keep GET queries
/// well below server URI length limits even for dense multi-byte Khmer/CJK lyrics.
fn estimate_url_encoded_len(text: &str) -> usize {
    text.bytes()
        .map(|b| {
            if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
                1
            } else {
                3
            }
        })
        .sum()
}

/// Returns true when a line has alphabetic characters written exclusively in a unique non-Latin
/// script that already matches `target_lang` (e.g., pure Khmer targeting `"km"`).
fn is_pure_target_script(line: &str, target_lang: &str) -> bool {
    let mut saw_alpha = false;
    for ch in line.chars() {
        if !ch.is_alphabetic() {
            continue;
        }
        saw_alpha = true;
        let Some(script) = detect_non_latin_script(ch) else {
            return false;
        };
        if matches!(script, ScriptBucket::Cyrillic | ScriptBucket::Han) {
            return false;
        }
        if !script.matches_target_lang(target_lang) {
            return false;
        }
    }
    saw_alpha
}

fn build_script_batches(unique_lines: &[String], target_lang: &str) -> Vec<TranslationJob> {
    let mut bucket_order: Vec<ScriptBucket> = Vec::new();
    let mut grouped: HashMap<ScriptBucket, Vec<usize>> = HashMap::new();

    for (idx, line) in unique_lines.iter().enumerate() {
        // Skip musical symbols/punctuation-only lines or lines already purely in `target_lang`
        if !line.chars().any(|c| c.is_alphabetic()) || is_pure_target_script(line, target_lang) {
            continue;
        }
        let bucket = ScriptBucket::classify(line);
        let entry = grouped.entry(bucket).or_insert_with(|| {
            bucket_order.push(bucket);
            Vec::new()
        });
        entry.push(idx);
    }

    let mut jobs = Vec::new();
    for bucket in bucket_order {
        if let Some(indices) = grouped.remove(&bucket) {
            let source_lang = bucket.source_lang();
            let mut cur_indices: Vec<usize> = Vec::new();
            let mut cur_lines: Vec<String> = Vec::new();
            let mut cur_url_bytes: usize = 0;

            for idx in indices {
                let Some(line) = unique_lines.get(idx) else {
                    continue;
                };
                let line_bytes = estimate_url_encoded_len(line) + 3; // + "%0A" delimiter
                if !cur_indices.is_empty()
                    && (cur_indices.len() >= BATCH_SIZE
                        || cur_url_bytes + line_bytes > MAX_BATCH_URL_BYTES)
                {
                    jobs.push(TranslationJob {
                        indices: std::mem::take(&mut cur_indices),
                        lines: std::mem::take(&mut cur_lines),
                        source_lang,
                    });
                    cur_url_bytes = 0;
                }
                cur_indices.push(idx);
                cur_lines.push(line.clone());
                cur_url_bytes += line_bytes;
            }

            if !cur_indices.is_empty() {
                jobs.push(TranslationJob {
                    indices: cur_indices,
                    lines: cur_lines,
                    source_lang,
                });
            }
        }
    }
    jobs
}

fn parse_batch_response(full_text: &str, expected_len: usize) -> Option<Vec<String>> {
    if expected_len == 0 {
        return Some(Vec::new());
    }
    if expected_len == 1 {
        let single = full_text.replace(['\r', '\n'], " ").trim().to_string();
        return (!single.is_empty()).then(|| vec![single]);
    }

    let split: Vec<String> = full_text
        .trim_end_matches(['\r', '\n'])
        .split('\n')
        .map(|s| s.trim().to_string())
        .collect();

    if split.len() != expected_len || split.iter().any(|s| s.is_empty()) {
        return None;
    }
    Some(split)
}

fn needs_single_line_recheck(src: &str, dst: &str, target_lang: &str) -> bool {
    let dst_trimmed = dst.trim();
    if dst_trimmed.is_empty() {
        return true;
    }
    let src_bucket = ScriptBucket::classify(src);
    if !src_bucket.matches_target_lang(target_lang) && dst_trimmed == src.trim() {
        return true;
    }
    // Flag any lingering non-Latin script characters that don't belong to `target_lang`.
    dst_trimmed
        .chars()
        .filter_map(detect_non_latin_script)
        .any(|script| !script.matches_target_lang(target_lang))
}

fn split_script_runs(text: &str) -> Vec<(ScriptBucket, String)> {
    let mut runs: Vec<(ScriptBucket, String)> = Vec::new();
    let mut current_bucket: Option<ScriptBucket> = None;
    let mut buf = String::new();

    for ch in text.chars() {
        let char_bucket = if ch.is_alphabetic() {
            Some(detect_non_latin_script(ch).unwrap_or(ScriptBucket::Latin))
        } else {
            None
        };

        if let Some(bucket) = char_bucket {
            if let Some(prev) = current_bucket
                && prev != bucket
            {
                let trimmed = buf.trim().to_string();
                if !trimmed.is_empty() {
                    runs.push((prev, trimmed));
                }
                buf.clear();
            }
            current_bucket = Some(bucket);
        }
        buf.push(ch);
    }

    let trimmed = buf.trim().to_string();
    if !trimmed.is_empty() {
        let fallback_bucket = current_bucket.unwrap_or(ScriptBucket::Latin);
        runs.push((fallback_bucket, trimmed));
    }
    runs
}

async fn translate_chunk_with_fallback(
    client: &reqwest::Client,
    source_lang: &str,
    target_lang: &str,
    chunk: &[String],
) -> AppResult<Vec<String>> {
    if chunk.len() <= 1 {
        let Some(line) = chunk.first() else {
            return Ok(Vec::new());
        };
        return Ok(vec![
            translate_single_line_smart(client, source_lang, target_lang, line).await?,
        ]);
    }

    let mut resolved = match translate_batch_with_retry(client, source_lang, target_lang, chunk).await
    {
        Ok(BatchOutcome::Aligned(lines)) => lines,
        Ok(BatchOutcome::Misaligned) | Err(_) => {
            translate_lines_individually(client, source_lang, target_lang, chunk).await?
        }
    };

    // Re-translate individual lines that slipped through with residual foreign script.
    let fix_indices: Vec<usize> = resolved
        .iter()
        .enumerate()
        .filter_map(|(i, dst)| {
            chunk
                .get(i)
                .filter(|src| needs_single_line_recheck(src, dst, target_lang))
                .map(|_| i)
        })
        .collect();

    if !fix_indices.is_empty() {
        let semaphore = Arc::new(Semaphore::new(MAX_CONCURRENT_SINGLE_FALLBACKS));
        let mut join_set: JoinSet<(usize, AppResult<String>)> = JoinSet::new();
        for idx in fix_indices {
            let Some(src) = chunk.get(idx).cloned() else {
                continue;
            };
            let permit_sem = Arc::clone(&semaphore);
            let http = client.clone();
            let sl = source_lang.to_string();
            let tl = target_lang.to_string();
            join_set.spawn(async move {
                let _permit = permit_sem.acquire_owned().await;
                let res = translate_single_line_smart(&http, &sl, &tl, &src).await;
                (idx, res)
            });
        }
        while let Some(joined) = join_set.join_next().await {
            if let Ok((idx, Ok(fixed))) = joined
                && !fixed.trim().is_empty()
                && let Some(slot) = resolved.get_mut(idx)
            {
                *slot = fixed;
            }
        }
    }

    Ok(resolved)
}

async fn translate_lines_individually(
    client: &reqwest::Client,
    source_lang: &str,
    target_lang: &str,
    chunk: &[String],
) -> AppResult<Vec<String>> {
    let semaphore = Arc::new(Semaphore::new(MAX_CONCURRENT_SINGLE_FALLBACKS));
    let mut join_set: JoinSet<(usize, AppResult<String>)> = JoinSet::new();

    for (idx, line) in chunk.iter().enumerate() {
        let permit_sem = Arc::clone(&semaphore);
        let http = client.clone();
        let sl = source_lang.to_string();
        let tl = target_lang.to_string();
        let text = line.clone();
        join_set.spawn(async move {
            let _permit = permit_sem.acquire_owned().await;
            let res = translate_single_line_smart(&http, &sl, &tl, &text).await;
            (idx, res)
        });
    }

    let mut out = chunk.to_vec();
    let mut any_ok = false;
    while let Some(joined) = join_set.join_next().await {
        if let Ok((idx, Ok(text))) = joined
            && !text.trim().is_empty()
        {
            any_ok = true;
            if let Some(slot) = out.get_mut(idx) {
                *slot = text;
            }
        }
    }

    if !any_ok {
        return Err(AppError::Translation(
            "Single-line fallback translation failed".to_string(),
        ));
    }
    Ok(out)
}

async fn translate_single_line_smart(
    client: &reqwest::Client,
    source_lang: &str,
    target_lang: &str,
    line: &str,
) -> AppResult<String> {
    let single = [line.to_string()];
    let primary = match translate_batch_with_retry(client, source_lang, target_lang, &single).await?
    {
        BatchOutcome::Aligned(mut v) => v.pop().unwrap_or_default(),
        BatchOutcome::Misaligned => String::new(),
    };

    if !needs_single_line_recheck(line, &primary, target_lang) {
        return Ok(primary);
    }

    // If mixed scripts confused a whole-line call, translate each script run independently.
    let runs = split_script_runs(line);
    if runs.len() > 1 {
        let mut parts = Vec::with_capacity(runs.len());
        let mut changed = false;
        for (bucket, segment) in runs {
            if !segment.chars().any(|c| c.is_alphabetic()) {
                parts.push(segment);
                continue;
            }
            let seg_arr = [segment.clone()];
            let seg_sl = bucket.source_lang();
            match translate_batch_with_retry(client, seg_sl, target_lang, &seg_arr).await {
                Ok(BatchOutcome::Aligned(mut v)) => {
                    let translated = v.pop().unwrap_or_else(|| segment.clone());
                    if !translated.trim().is_empty() {
                        if translated != segment {
                            changed = true;
                        }
                        parts.push(translated);
                    } else {
                        parts.push(segment);
                    }
                }
                _ => parts.push(segment),
            }
        }
        let joined = parts.join(" ").trim().to_string();
        if changed && !joined.is_empty() {
            return Ok(joined);
        }
    }

    if source_lang != "auto"
        && let Ok(BatchOutcome::Aligned(mut v)) =
            translate_batch_with_retry(client, "auto", target_lang, &single).await
    {
        let retry_auto = v.pop().unwrap_or_default();
        if !retry_auto.trim().is_empty() {
            return Ok(retry_auto);
        }
    }

    if !primary.trim().is_empty() {
        return Ok(primary);
    }
    Ok(line.to_string())
}

enum BatchFetchError {
    Retryable { err: AppError, rate_limited: bool },
    Permanent(AppError),
}

fn is_retryable_http_status(code: u16) -> bool {
    code == 408 || code == 429 || (500..=599).contains(&code)
}

async fn translate_batch_with_retry(
    client: &reqwest::Client,
    source_lang: &str,
    target_lang: &str,
    chunk: &[String],
) -> AppResult<BatchOutcome> {
    let mut last_err: Option<AppError> = None;
    for attempt in 0..3u8 {
        match translate_batch(client, source_lang, target_lang, chunk).await {
            Ok(outcome) => return Ok(outcome),
            Err(BatchFetchError::Permanent(err)) => return Err(err),
            Err(BatchFetchError::Retryable { err, rate_limited }) => {
                last_err = Some(err);
                if attempt < 2 {
                    let backoff_ms = match (rate_limited, attempt) {
                        (true, 0) => 450,
                        (true, _) => 1000,
                        (false, 0) => 260,
                        (false, _) => 650,
                    };
                    tokio::time::sleep(Duration::from_millis(backoff_ms)).await;
                }
            }
        }
    }
    Err(last_err.unwrap_or_else(|| AppError::Translation("Translation batch failed".to_string())))
}

async fn translate_batch(
    client: &reqwest::Client,
    source_lang: &str,
    target_lang: &str,
    chunk: &[String],
) -> Result<BatchOutcome, BatchFetchError> {
    let joined = chunk
        .iter()
        .map(|s| s.replace('\n', " "))
        .collect::<Vec<_>>()
        .join(LINE_DELIMITER);

    let resp = client
        .get("https://translate.googleapis.com/translate_a/single")
        .query(&[
            ("client", "gtx"),
            ("sl", source_lang),
            ("tl", target_lang),
            ("dt", "t"),
            ("q", joined.as_str()),
        ])
        .timeout(Duration::from_secs(9))
        .send()
        .await
        .map_err(|e| BatchFetchError::Retryable {
            err: e.into(),
            rate_limited: false,
        })?;

    let status = resp.status();
    if !status.is_success() {
        let code = status.as_u16();
        let err = AppError::Translation(format!("Translate HTTP {code}"));
        return Err(if is_retryable_http_status(code) {
            BatchFetchError::Retryable {
                err,
                rate_limited: code == 429,
            }
        } else {
            BatchFetchError::Permanent(err)
        });
    }

    let payload: serde_json::Value =
        resp.json().await.map_err(|e| BatchFetchError::Retryable {
            err: e.into(),
            rate_limited: false,
        })?;
    let full_text = extract_translated_text(&payload);
    Ok(match parse_batch_response(&full_text, chunk.len()) {
        Some(lines) => BatchOutcome::Aligned(lines),
        None => BatchOutcome::Misaligned,
    })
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

    #[test]
    fn groups_mixed_scripts_into_clean_language_buckets() {
        let unique = vec![
            "I see you walkin' down".to_string(),
            "너를 사랑해 Baby I miss you".to_string(),
            "사랑을 했다".to_string(),
            "愛してる forever".to_string(),
            "អូនសម្លាញ់ forever".to_string(),
            "Wedding dress in your".to_string(),
        ];

        let jobs = build_script_batches(&unique, "en");
        assert_eq!(jobs.len(), 4);
        assert_eq!(jobs[0].source_lang, "auto");
        assert_eq!(jobs[0].indices, vec![0, 5]);
        assert_eq!(jobs[1].source_lang, "ko");
        assert_eq!(jobs[1].indices, vec![1, 2]);
        assert_eq!(jobs[2].source_lang, "ja");
        assert_eq!(jobs[2].indices, vec![3]);
        assert_eq!(jobs[3].source_lang, "km");
        assert_eq!(jobs[3].indices, vec![4]);
    }

    #[test]
    fn bounds_multibyte_batches_skips_same_script_and_classifies_http_retries() {
        // Pure Khmer lines targeting Khmer and symbol-only lines skip HTTP entirely,
        // while mixed Khmer+English lines still translate.
        let sample = vec![
            "♪".to_string(),
            "អូនសម្លាញ់".to_string(),
            "អូនសម្លាញ់ forever".to_string(),
        ];
        let jobs = build_script_batches(&sample, "km");
        assert_eq!(jobs.len(), 1);
        assert_eq!(jobs[0].indices, vec![2]);

        // Long dense Khmer lines must split into multiple URL-safe chunks (< MAX_BATCH_URL_BYTES)
        let dense_khmer: Vec<String> = (0..10)
            .map(|i| format!("ស្នេហ៍ពិតមិនដែលបាត់បង់ឡើយក្នុងបេះដូងបង {i}"))
            .collect();
        let split_jobs = build_script_batches(&dense_khmer, "en");
        assert!(split_jobs.len() >= 2);
        assert_eq!(
            split_jobs.iter().map(|j| j.lines.len()).sum::<usize>(),
            dense_khmer.len()
        );

        assert!(is_retryable_http_status(429));
        assert!(is_retryable_http_status(503));
        assert!(!is_retryable_http_status(400));
        assert!(!is_retryable_http_status(414));
    }

    #[test]
    fn detects_misaligned_batch_and_residual_foreign_script() {
        // Merging 3 lines into 2 must fail alignment instead of shifting lines.
        assert!(parse_batch_response("line one\nline two", 3).is_none());
        // Blank inner line must also trigger single-line fallback.
        assert!(parse_batch_response("line one\n\nline three", 3).is_none());
        assert_eq!(
            parse_batch_response("មួយ\nពីរ\nបី\n", 3),
            Some(vec!["មួយ".to_string(), "ពីរ".to_string(), "បី".to_string()])
        );

        // Residual Hangul in Khmer target triggers single-line recheck.
        assert!(needs_single_line_recheck(
            "이게 아닌데 This ain't it",
            "이게 아닌데 នេះមិនមែនទេ។",
            "km"
        ));
        assert!(!needs_single_line_recheck(
            "이게 아닌데 This ain't it",
            "នេះមិនមែនទេ។",
            "km"
        ));
    }

    #[test]
    fn splits_mixed_script_runs_and_hashes_cache_key_by_content() {
        let runs = split_script_runs("너를 사랑해 Baby I miss you");
        assert_eq!(
            runs,
            vec![
                (ScriptBucket::Hangul, "너를 사랑해".to_string()),
                (ScriptBucket::Latin, "Baby I miss you".to_string()),
            ]
        );

        let a = build_translation_cache_key("song::artist", "km", &["Line A".into(), "Line B".into()]);
        let b = build_translation_cache_key("song::artist", "km", &["Line X".into(), "Line Y".into()]);
        assert_ne!(a, b);
        assert!(a.starts_with("t3::"));
    }
}

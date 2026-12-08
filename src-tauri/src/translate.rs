use std::collections::{HashMap, VecDeque};
use std::fs;
use std::future::Future;
use std::path::PathBuf;
use std::pin::Pin;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};
use tokio::sync::{Notify, Semaphore};
use tokio::task::JoinSet;

use crate::error::{AppError, AppResult};
use crate::lyrics::{MAX_DISK_CACHE_FILES, fnv1a_hex, prune_cache_dir, save_json_atomic};

const TRANSLATE_CACHE_VERSION: &str = "t4";
const BATCH_SIZE: usize = 16;
/// Bounds POST form-body UTF-8 bytes per batch so dense CJK/Khmer songs stay fast and accurate
/// (~16 Chinese lines fit in a single POST instead of fragmenting into 10+ GET requests).
const MAX_BATCH_UTF8_BYTES: usize = 2400;
/// Global cap on simultaneous outbound translation HTTP calls across all batches & fallbacks
/// to prevent burst-triggered HTTP 429 rate limits on multi-byte Asian lyrics.
const MAX_CONCURRENT_HTTP_REQUESTS: usize = 2;
const REQUEST_PACING_MS: u64 = 60;
const ENDPOINT_COOLDOWN_MS: u64 = 90_000;
const MAX_TRANSLATION_MEM_ENTRIES: usize = 64;
const LINE_DELIMITER: &str = "\n";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum TranslateEndpoint {
    Gtx = 0,
    TwOb = 1,
    Clients5 = 2,
}

const ALL_ENDPOINTS: [TranslateEndpoint; 3] = [
    TranslateEndpoint::Gtx,
    TranslateEndpoint::TwOb,
    TranslateEndpoint::Clients5,
];

/// Per-endpoint cooldown timestamps (epoch ms) so a rate-limited (`429`/`403`) endpoint is
/// bypassed immediately in favor of healthy failover endpoints without hammering it.
static ENDPOINT_COOLDOWN_UNTIL_MS: [AtomicU64; 3] = [
    AtomicU64::new(0),
    AtomicU64::new(0),
    AtomicU64::new(0),
];

impl TranslateEndpoint {
    const fn base_url(self) -> &'static str {
        match self {
            Self::Gtx => "https://translate.googleapis.com/translate_a/single",
            Self::TwOb => "https://translate.google.com/translate_a/single",
            Self::Clients5 => "https://clients5.google.com/translate_a/t",
        }
    }

    const fn client_param(self) -> &'static str {
        match self {
            Self::Gtx => "gtx",
            Self::TwOb => "tw-ob",
            Self::Clients5 => "dict-chrome-ex",
        }
    }

    const fn needs_dt_param(self) -> bool {
        matches!(self, Self::Gtx | Self::TwOb)
    }

    fn cooldown_until_ms(self) -> u64 {
        ENDPOINT_COOLDOWN_UNTIL_MS[self as usize].load(Ordering::Acquire)
    }

    fn mark_rate_limited(self, now_ms: u64) {
        ENDPOINT_COOLDOWN_UNTIL_MS[self as usize]
            .store(now_ms.saturating_add(ENDPOINT_COOLDOWN_MS), Ordering::Release);
    }
}

fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Returns endpoints ordered with healthy (non-cooled-down) ones first; if all are in cooldown,
/// falls back to the one whose cooldown expires earliest.
fn ordered_endpoints(now_ms: u64) -> Vec<TranslateEndpoint> {
    let mut healthy = Vec::with_capacity(ALL_ENDPOINTS.len());
    let mut cooled: Vec<(u64, TranslateEndpoint)> = Vec::new();
    for ep in ALL_ENDPOINTS {
        let until = ep.cooldown_until_ms();
        if now_ms >= until {
            healthy.push(ep);
        } else {
            cooled.push((until, ep));
        }
    }
    if !healthy.is_empty() {
        return healthy;
    }
    cooled.sort_by_key(|(until, _)| *until);
    cooled.into_iter().map(|(_, ep)| ep).collect()
}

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
    /// `Han` defaults to `"zh-CN"` (overridden to `"ja"` in `build_script_batches` when the song
    /// also contains Japanese Kana); Latin/Cyrillic use `"auto"` to auto-detect cleanly.
    const fn source_lang(self) -> &'static str {
        match self {
            Self::Khmer => "km",
            Self::Hangul => "ko",
            Self::Japanese => "ja",
            Self::Thai => "th",
            Self::Arabic => "ar",
            Self::Devanagari => "hi",
            Self::Han => "zh-CN",
            Self::Cyrillic | Self::Latin => "auto",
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
        '\u{4E00}'..='\u{9FFF}'
        | '\u{3400}'..='\u{4DBF}'
        | '\u{F900}'..='\u{FAFF}'
        | '\u{20000}'..='\u{2CEAF}' => Some(ScriptBucket::Han),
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

/// Translates lyric lines via compact POST batches with a global concurrency gate, 3-endpoint
/// automatic failover + 429 cooldown circuit-breaker, bounded in-memory LRU caching, single-flight
/// request coalescing, and non-blocking `%APPDATA%` disk caching.
pub struct TranslationService {
    cache_dir: PathBuf,
    mem_cache: Mutex<TranslationMemCache>,
    in_flight: Mutex<HashMap<String, Arc<Notify>>>,
    http_gate: Arc<Semaphore>,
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
            http_gate: Arc::new(Semaphore::new(MAX_CONCURRENT_HTTP_REQUESTS)),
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

        // Tier 3: Deduplicate repeated chorus lines and group by dominant script with song-level
        // Hanzi disambiguation (`zh-CN` for Chinese songs, `ja` for Kanji-only lines in Japanese songs).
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

        let mut join_set: JoinSet<(Vec<usize>, AppResult<Vec<String>>)> = JoinSet::new();

        for job in jobs {
            let gate = Arc::clone(&self.http_gate);
            let http = client.clone();
            let tl = lang.clone();
            let indices = job.indices;
            let lines = job.lines;
            let source_lang = job.source_lang;
            join_set.spawn(async move {
                let res =
                    translate_chunk_with_fallback(&http, &gate, source_lang, &tl, &lines).await;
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
    let has_japanese_kana = unique_lines
        .iter()
        .any(|line| ScriptBucket::classify(line) == ScriptBucket::Japanese);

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
            let source_lang = if bucket == ScriptBucket::Han && has_japanese_kana {
                "ja"
            } else {
                bucket.source_lang()
            };
            let mut cur_indices: Vec<usize> = Vec::new();
            let mut cur_lines: Vec<String> = Vec::new();
            let mut cur_utf8_bytes: usize = 0;

            for idx in indices {
                let Some(line) = unique_lines.get(idx) else {
                    continue;
                };
                let line_bytes = line.len() + 1; // + '\n' delimiter
                if !cur_indices.is_empty()
                    && (cur_indices.len() >= BATCH_SIZE
                        || cur_utf8_bytes + line_bytes > MAX_BATCH_UTF8_BYTES)
                {
                    jobs.push(TranslationJob {
                        indices: std::mem::take(&mut cur_indices),
                        lines: std::mem::take(&mut cur_lines),
                        source_lang,
                    });
                    cur_utf8_bytes = 0;
                }
                cur_indices.push(idx);
                cur_lines.push(line.clone());
                cur_utf8_bytes += line_bytes;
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

    if split.len() == expected_len && !split.iter().any(|s| s.is_empty()) {
        return Some(split);
    }

    // Recover cleanly when Google Translate inserts blank lines (`\n\n`) around CJK punctuation
    // while still preserving an exact 1:1 count of non-empty translated lines.
    if split.len() > expected_len {
        let non_empty: Vec<String> = split.into_iter().filter(|s| !s.is_empty()).collect();
        if non_empty.len() == expected_len {
            return Some(non_empty);
        }
    }
    None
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

fn translate_chunk_with_fallback<'a>(
    client: &'a reqwest::Client,
    gate: &'a Arc<Semaphore>,
    source_lang: &'a str,
    target_lang: &'a str,
    chunk: &'a [String],
) -> Pin<Box<dyn Future<Output = AppResult<Vec<String>>> + Send + 'a>> {
    Box::pin(async move {
        if chunk.len() <= 1 {
            let Some(line) = chunk.first() else {
                return Ok(Vec::new());
            };
            return Ok(vec![
                translate_single_line_smart(client, gate, source_lang, target_lang, line).await?,
            ]);
        }

        let mut resolved =
            match translate_batch_with_failover(client, gate, source_lang, target_lang, chunk).await
            {
                Ok(BatchOutcome::Aligned(lines)) => lines,
                Ok(BatchOutcome::Misaligned) if chunk.len() >= 4 => {
                    // Binary-split misaligned CJK batches in half (2 requests instead of N single-line calls!)
                    let mid = chunk.len() / 2;
                    let left = translate_chunk_with_fallback(
                        client,
                        gate,
                        source_lang,
                        target_lang,
                        &chunk[..mid],
                    )
                    .await;
                    let right = translate_chunk_with_fallback(
                        client,
                        gate,
                        source_lang,
                        target_lang,
                        &chunk[mid..],
                    )
                    .await;
                    match (left, right) {
                        (Ok(mut l), Ok(r)) => {
                            l.extend(r);
                            return Ok(l);
                        }
                        (Ok(mut l), Err(_)) => {
                            l.extend_from_slice(&chunk[mid..]);
                            return Ok(l);
                        }
                        (Err(_), Ok(r)) => {
                            let mut combined = chunk[..mid].to_vec();
                            combined.extend(r);
                            return Ok(combined);
                        }
                        (Err(e), Err(_)) => return Err(e),
                    }
                }
                Ok(BatchOutcome::Misaligned) => {
                    translate_lines_individually(client, gate, source_lang, target_lang, chunk)
                        .await?
                }
                Err(err) => return Err(err),
            };

        // Re-translate only lines that slipped through with residual foreign script, strictly
        // sharing the same global concurrency gate so we never burst-flood any endpoint.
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

        for idx in fix_indices {
            if let Some(src) = chunk.get(idx)
                && let Ok(fixed) =
                    translate_single_line_smart(client, gate, source_lang, target_lang, src).await
                && !fixed.trim().is_empty()
                && let Some(slot) = resolved.get_mut(idx)
            {
                *slot = fixed;
            }
        }

        Ok(resolved)
    })
}

async fn translate_lines_individually(
    client: &reqwest::Client,
    gate: &Arc<Semaphore>,
    source_lang: &str,
    target_lang: &str,
    chunk: &[String],
) -> AppResult<Vec<String>> {
    let mut out = chunk.to_vec();
    let mut any_ok = false;

    for (idx, line) in chunk.iter().enumerate() {
        if let Ok(text) =
            translate_single_line_smart(client, gate, source_lang, target_lang, line).await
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
    gate: &Arc<Semaphore>,
    source_lang: &str,
    target_lang: &str,
    line: &str,
) -> AppResult<String> {
    let single = [line.to_string()];
    let primary =
        match translate_batch_with_failover(client, gate, source_lang, target_lang, &single).await?
        {
            BatchOutcome::Aligned(mut v) => v.pop().unwrap_or_default(),
            BatchOutcome::Misaligned => String::new(),
        };

    if !needs_single_line_recheck(line, &primary, target_lang) {
        return Ok(primary);
    }

    // If mixed scripts confused a whole-line call (e.g., "Baby 我想你"), translate each run separately.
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
            match translate_batch_with_failover(client, gate, seg_sl, target_lang, &seg_arr).await {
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

    // Retry Traditional Chinese (`zh-TW`) when `zh-CN` left residual Hanzi, then `"auto"`.
    let fallback_langs: &[&str] = match source_lang {
        "zh-CN" => &["zh-TW", "auto"],
        "auto" => &[],
        _ => &["auto"],
    };
    for &alt_sl in fallback_langs {
        if let Ok(BatchOutcome::Aligned(mut v)) =
            translate_batch_with_failover(client, gate, alt_sl, target_lang, &single).await
        {
            let retry_text = v.pop().unwrap_or_default();
            if !retry_text.trim().is_empty()
                && !needs_single_line_recheck(line, &retry_text, target_lang)
            {
                return Ok(retry_text);
            }
        }
    }

    if !primary.trim().is_empty() {
        return Ok(primary);
    }
    Ok(line.to_string())
}

enum EndpointError {
    RateLimited(AppError),
    Retryable(AppError),
    Permanent(AppError),
}

fn is_retryable_http_status(code: u16) -> bool {
    code == 408 || code == 429 || (500..=599).contains(&code)
}

/// Sends a POST batch across healthy failover endpoints (`gtx` -> `tw-ob` -> `clients5`),
/// cooling down any endpoint that returns `429`/`403` for 90s and switching immediately.
async fn translate_batch_with_failover(
    client: &reqwest::Client,
    gate: &Arc<Semaphore>,
    source_lang: &str,
    target_lang: &str,
    chunk: &[String],
) -> AppResult<BatchOutcome> {
    let mut last_err: Option<AppError> = None;

    for pass in 0..2u8 {
        if pass > 0 {
            tokio::time::sleep(Duration::from_millis(380)).await;
        }
        let endpoints = ordered_endpoints(now_epoch_ms());
        for ep in endpoints {
            let permit = gate
                .acquire()
                .await
                .map_err(|_| AppError::Translation("Translation gate closed".to_string()))?;
            let result = translate_batch_via_endpoint(client, ep, source_lang, target_lang, chunk)
                .await;
            tokio::time::sleep(Duration::from_millis(REQUEST_PACING_MS)).await;
            drop(permit);

            match result {
                Ok(outcome) => return Ok(outcome),
                Err(EndpointError::RateLimited(err)) => {
                    ep.mark_rate_limited(now_epoch_ms());
                    last_err = Some(err);
                    // Immediately try next healthy endpoint without sleeping or hammering `ep`
                }
                Err(EndpointError::Retryable(err)) | Err(EndpointError::Permanent(err)) => {
                    last_err = Some(err);
                }
            }
        }
    }

    Err(last_err.unwrap_or_else(|| AppError::Translation("Translation batch failed".to_string())))
}

fn build_form_body(chunk: &[String]) -> String {
    let joined = chunk
        .iter()
        .map(|s| s.replace('\n', " "))
        .collect::<Vec<_>>()
        .join(LINE_DELIMITER);

    url::form_urlencoded::Serializer::new(String::new())
        .append_pair("q", &joined)
        .finish()
}

async fn translate_batch_via_endpoint(
    client: &reqwest::Client,
    endpoint: TranslateEndpoint,
    source_lang: &str,
    target_lang: &str,
    chunk: &[String],
) -> Result<BatchOutcome, EndpointError> {
    let form_body = build_form_body(chunk);

    let mut query_params = vec![
        ("client", endpoint.client_param()),
        ("sl", source_lang),
        ("tl", target_lang),
    ];
    if endpoint.needs_dt_param() {
        query_params.push(("dt", "t"));
    }

    let resp = client
        .post(endpoint.base_url())
        .query(&query_params)
        .header(
            reqwest::header::CONTENT_TYPE,
            "application/x-www-form-urlencoded; charset=utf-8",
        )
        .header(reqwest::header::ACCEPT, "application/json")
        .body(form_body)
        .timeout(Duration::from_secs(9))
        .send()
        .await
        .map_err(|e| EndpointError::Retryable(e.into()))?;

    let status = resp.status();
    if !status.is_success() {
        let code = status.as_u16();
        let err = AppError::Translation(format!("Translate HTTP {code}"));
        return Err(if code == 429 || code == 403 {
            EndpointError::RateLimited(err)
        } else if is_retryable_http_status(code) {
            EndpointError::Retryable(err)
        } else {
            EndpointError::Permanent(err)
        });
    }

    let payload: serde_json::Value = resp
        .json()
        .await
        .map_err(|e| EndpointError::Retryable(e.into()))?;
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

/// Extracts translated text from all 3 Google Translate JSON payload shapes:
/// - `translate_a/single` (`gtx`/`tw-ob`): `[[["seg1", "orig1", ...], ...], null, "zh-CN"]`
/// - `clients5/translate_a/t` (explicit `sl`): `["translated text"]`
/// - `clients5/translate_a/t` (`sl=auto`): `[["translated text", "zh-CN"]]`
fn extract_translated_text(payload: &serde_json::Value) -> String {
    let Some(arr) = payload.as_array() else {
        return String::new();
    };
    let Some(first) = arr.first() else {
        return String::new();
    };
    if let Some(s) = first.as_str() {
        return s.to_string();
    }
    let Some(first_arr) = first.as_array() else {
        return String::new();
    };
    if let Some(s) = first_arr.first().and_then(|v| v.as_str()) {
        return s.to_string();
    }
    let mut out = String::new();
    for sentence in first_arr {
        if let Some(segment) = sentence.get(0).and_then(|v| v.as_str()) {
            out.push_str(segment);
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
    fn extracts_segments_from_all_three_translate_payload_formats() {
        // Format 1: translate_a/single (gtx / tw-ob)
        let single_json = serde_json::json!([
            [
                ["សួស្តី\n", "Hello\n", null, null, 1],
                ["ពិភពលោក", "World", null, null, 1]
            ],
            null,
            "en"
        ]);
        let extracted = extract_translated_text(&single_json);
        let lines: Vec<&str> = extracted.split('\n').collect();
        assert_eq!(lines, vec!["សួស្តី", "ពិភពលោក"]);

        // Format 2: clients5 explicit sl (`["translated"]`)
        let clients5_explicit = serde_json::json!(["ខ្ញុំស្រលាញ់អ្នក។\nអ្នកគឺជារបស់ខ្ញុំតែមួយគត់"]);
        assert_eq!(
            extract_translated_text(&clients5_explicit),
            "ខ្ញុំស្រលាញ់អ្នក។\nអ្នកគឺជារបស់ខ្ញុំតែមួយគត់"
        );

        // Format 3: clients5 auto sl (`[["translated", "zh-CN"]]`) — must not append `"zh-CN"`
        let clients5_auto =
            serde_json::json!([["ខ្ញុំស្រលាញ់អ្នក។\nអ្នកគឺជារបស់ខ្ញុំតែមួយគត់", "zh-CN"]]);
        assert_eq!(
            extract_translated_text(&clients5_auto),
            "ខ្ញុំស្រលាញ់អ្នក។\nអ្នកគឺជារបស់ខ្ញុំតែមួយគត់"
        );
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
    fn groups_mixed_scripts_and_disambiguates_chinese_vs_japanese_hanzi() {
        // Pure Chinese + English song => Han lines get explicit `"zh-CN"`
        let chinese_song = vec![
            "我爱你".to_string(),
            "Baby 我想你".to_string(),
            "Always forever".to_string(),
        ];
        let zh_jobs = build_script_batches(&chinese_song, "km");
        assert_eq!(zh_jobs.len(), 2);
        assert_eq!(zh_jobs[0].source_lang, "zh-CN");
        assert_eq!(zh_jobs[0].indices, vec![0, 1]);
        assert_eq!(zh_jobs[1].source_lang, "auto");
        assert_eq!(zh_jobs[1].indices, vec![2]);

        // Japanese song with a Kanji-only line => Han line inherits `"ja"` instead of `"zh-CN"`
        let japanese_song = vec!["愛してる forever".to_string(), "運命".to_string()];
        let ja_jobs = build_script_batches(&japanese_song, "km");
        assert_eq!(ja_jobs.len(), 2);
        assert_eq!(ja_jobs[0].source_lang, "ja");
        assert_eq!(ja_jobs[1].source_lang, "ja");
    }

    #[test]
    fn bounds_post_batches_skips_same_script_and_handles_endpoint_cooldown() {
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

        // Dense Chinese song batches cleanly up to BATCH_SIZE (16) or MAX_BATCH_UTF8_BYTES
        let chinese_lines: Vec<String> = (0..36)
            .map(|i| format!("爱就像蓝天白云晴空万里突然暴风雨 {i}"))
            .collect();
        let split_jobs = build_script_batches(&chinese_lines, "km");
        assert_eq!(split_jobs.len(), 3);
        assert!(split_jobs.iter().all(|j| j.source_lang == "zh-CN"));
        assert_eq!(
            split_jobs.iter().map(|j| j.lines.len()).sum::<usize>(),
            chinese_lines.len()
        );

        // Endpoint cooldown immediately moves rate-limited Gtx behind healthy TwOb & Clients5
        let base_now = 1_000_000u64;
        ENDPOINT_COOLDOWN_UNTIL_MS[0].store(base_now + ENDPOINT_COOLDOWN_MS, Ordering::Release);
        ENDPOINT_COOLDOWN_UNTIL_MS[1].store(0, Ordering::Release);
        ENDPOINT_COOLDOWN_UNTIL_MS[2].store(0, Ordering::Release);
        assert_eq!(
            ordered_endpoints(base_now),
            vec![TranslateEndpoint::TwOb, TranslateEndpoint::Clients5]
        );
        // Clean reset so global statics never leak across tests
        ENDPOINT_COOLDOWN_UNTIL_MS[0].store(0, Ordering::Release);

        assert!(is_retryable_http_status(429));
        assert!(is_retryable_http_status(503));
        assert!(!is_retryable_http_status(400));
        assert!(!is_retryable_http_status(414));
    }

    #[test]
    fn detects_misaligned_batch_recovers_blank_lines_and_residual_foreign_script() {
        // Merging 3 lines into 2 must fail alignment instead of shifting lines.
        assert!(parse_batch_response("line one\nline two", 3).is_none());
        // Blank inner line that drops count below expected must still fail alignment.
        assert!(parse_batch_response("line one\n\nline three", 3).is_none());
        // Extra blank line around CJK punctuation that preserves exact 3 non-empty lines recovers!
        assert_eq!(
            parse_batch_response("មួយ\n\nពីរ\n\nបី\n", 3),
            Some(vec!["មួយ".to_string(), "ពីរ".to_string(), "បី".to_string()])
        );
        assert_eq!(
            parse_batch_response("មួយ\nពីរ\nបី\n", 3),
            Some(vec!["មួយ".to_string(), "ពីរ".to_string(), "បី".to_string()])
        );

        // Residual Hangul or Chinese Hanzi in Khmer target triggers single-line recheck.
        assert!(needs_single_line_recheck(
            "이게 아닌데 This ain't it",
            "이게 아닌데 នេះមិនមែនទេ។",
            "km"
        ));
        assert!(needs_single_line_recheck("我爱你", "我爱你", "km"));
        assert!(!needs_single_line_recheck("我爱你", "ខ្ញុំស្រលាញ់អ្នក", "km"));
    }

    #[test]
    fn splits_mixed_script_runs_and_hashes_cache_key_by_content() {
        let runs = split_script_runs("Baby 我想你 forever");
        assert_eq!(
            runs,
            vec![
                (ScriptBucket::Latin, "Baby".to_string()),
                (ScriptBucket::Han, "我想你".to_string()),
                (ScriptBucket::Latin, "forever".to_string()),
            ]
        );
        assert_eq!(ScriptBucket::Han.source_lang(), "zh-CN");

        let a = build_translation_cache_key("song::artist", "km", &["Line A".into(), "Line B".into()]);
        let b = build_translation_cache_key("song::artist", "km", &["Line X".into(), "Line Y".into()]);
        assert_ne!(a, b);
        assert!(a.starts_with("t4::"));

        let encoded = build_form_body(&["我爱你".to_string(), "你是我的唯一".to_string()]);
        assert!(encoded.starts_with("q="));
        assert!(encoded.contains("%0A"));
    }
}

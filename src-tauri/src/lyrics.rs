use std::collections::{HashMap, VecDeque};
use std::fs;
use std::future::Future;
use std::path::PathBuf;
use std::pin::Pin;
use std::sync::{Arc, Mutex};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant, SystemTime};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};
use tokio::sync::Notify;

use crate::error::{AppError, AppResult};

static JSON_TMP_SEQ: AtomicU64 = AtomicU64::new(1);

const MAX_LYRICS_MEM_ENTRIES: usize = 64;
const NEGATIVE_CACHE_TTL: Duration = Duration::from_secs(120);
pub const MAX_DISK_CACHE_FILES: usize = 400;
const LYRICS_USER_AGENT: &str = concat!(
    "K2YouTubeMusic/",
    env!("CARGO_PKG_VERSION"),
    " (https://music.youtube.com)"
);

/// Bump cache namespace when matching/validation logic improves so previously poisoned
/// cache entries (e.g. broken late-starting LRCLIB records) refresh automatically.
const CACHE_SCHEMA_VERSION: &str = "v2";

/// Query parameters for resolving synced lyrics for a track.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LyricsQuery {
    pub title: String,
    pub artist: String,
    pub album: String,
    pub duration_ms: u64,
    #[serde(default)]
    pub force_refresh: bool,
}

/// Optional word-level timing inside an enhanced LRC line (`<mm:ss.xx>word`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WordTiming {
    pub start_ms: u64,
    pub end_ms: u64,
    pub text: String,
}

/// A single timestamped (or plain) lyric line with optional translated subtitle.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LyricLine {
    pub time_ms: u64,
    pub text: String,
    pub translation: Option<String>,
    pub words: Vec<WordTiming>,
}

/// Parsed lyrics payload returned to the frontend overlay and persisted in disk cache.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LyricsDocument {
    pub track_key: String,
    pub provider: String,
    pub synced: bool,
    pub instrumental: bool,
    pub lines: Vec<LyricLine>,
}

/// Pluggable trait allowing additional synced-lyrics providers (e.g. Musixmatch, NetEase, YouTube).
pub trait LyricsProvider: Send + Sync {
    fn name(&self) -> &'static str;

    fn fetch<'a>(
        &'a self,
        client: &'a reqwest::Client,
        query: &'a LyricsQuery,
    ) -> Pin<Box<dyn Future<Output = AppResult<Option<LyricsDocument>>> + Send + 'a>>;
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LrcLibResponse {
    #[serde(default)]
    track_name: Option<String>,
    #[serde(default)]
    artist_name: Option<String>,
    #[serde(default)]
    instrumental: Option<bool>,
    #[serde(default)]
    synced_lyrics: Option<String>,
    #[serde(default)]
    plain_lyrics: Option<String>,
    #[serde(default)]
    duration: Option<f64>,
}

/// Primary open synced-lyrics provider backed by the LRCLIB API.
pub struct LrcLibProvider;

impl LyricsProvider for LrcLibProvider {
    fn name(&self) -> &'static str {
        "lrclib"
    }

    fn fetch<'a>(
        &'a self,
        client: &'a reqwest::Client,
        query: &'a LyricsQuery,
    ) -> Pin<Box<dyn Future<Output = AppResult<Option<LyricsDocument>>> + Send + 'a>> {
        Box::pin(async move {
            let clean_title = clean_track_title(&query.title);
            let clean_artist = clean_artist_name(&query.artist);
            let track_key = build_track_key(&clean_title, &clean_artist);
            let duration_sec = (query.duration_ms / 1000).to_string();

            let primary_query = if clean_artist.is_empty() {
                clean_title.clone()
            } else {
                format!("{clean_title} {clean_artist}")
            };

            // Step 1: Race exact `/api/get` and ranked `/api/search` concurrently in a single RTT
            // so misses or corrupted exact matches never stall waiting for a second round-trip.
            let exact_fut = async {
                if clean_artist.is_empty() {
                    return None;
                }
                let mut exact_params = vec![
                    ("track_name", clean_title.as_str()),
                    ("artist_name", clean_artist.as_str()),
                ];
                if !query.album.trim().is_empty() {
                    exact_params.push(("album_name", query.album.trim()));
                }
                if query.duration_ms >= 10_000 {
                    exact_params.push(("duration", duration_sec.as_str()));
                }
                fetch_lrclib_exact_with_retry(client, &exact_params)
                    .await
                    .ok()
                    .flatten()
            };
            let search_fut = async {
                search_lrclib(client, &primary_query)
                    .await
                    .unwrap_or_default()
            };

            let (exact_item, mut candidates) = tokio::join!(exact_fut, search_fut);

            let mut fallback_exact: Option<LyricsDocument> = None;
            if let Some(item) = exact_item
                && let Some(doc) = convert_lrclib_item(&track_key, self.name(), &item)
            {
                if doc.instrumental
                    || (doc.synced && is_synced_timing_sane(&doc.lines, query.duration_ms))
                {
                    return Ok(Some(doc));
                }
                // Demote corrupted late-start synced lyrics to plain so broken timestamps never poison cache
                fallback_exact = Some(demote_corrupted_synced(doc, query.duration_ms));
            }

            // Step 2: Title-only search fallback when title + artist returned nothing.
            if candidates.is_empty()
                && !clean_artist.is_empty()
                && let Ok(found) = search_lrclib(client, &clean_title).await
            {
                candidates.extend(found);
            }

            if let Some(best) = select_best_lrclib_candidate(
                candidates,
                &clean_title,
                &query.title,
                &clean_artist,
                query.duration_ms,
                &track_key,
                self.name(),
            ) {
                return Ok(Some(demote_corrupted_synced(best, query.duration_ms)));
            }

            Ok(fallback_exact)
        })
    }
}

async fn fetch_lrclib_exact_with_retry(
    client: &reqwest::Client,
    params: &[(&str, &str)],
) -> AppResult<Option<LrcLibResponse>> {
    for attempt in 0..2u8 {
        let resp = client
            .get("https://lrclib.net/api/get")
            .header("User-Agent", LYRICS_USER_AGENT)
            .query(params)
            .timeout(Duration::from_secs(7))
            .send()
            .await;

        match resp {
            Ok(r) if r.status().is_success() => {
                return Ok(r.json::<LrcLibResponse>().await.ok());
            }
            Ok(r) if r.status().as_u16() == 404 => return Ok(None),
            Ok(r) if r.status().is_server_error() && attempt == 0 => {
                tokio::time::sleep(Duration::from_millis(300)).await;
            }
            Err(_) if attempt == 0 => {
                tokio::time::sleep(Duration::from_millis(300)).await;
            }
            _ => return Ok(None),
        }
    }
    Ok(None)
}

async fn search_lrclib(
    client: &reqwest::Client,
    q: &str,
) -> AppResult<Vec<LrcLibResponse>> {
    for attempt in 0..2u8 {
        let resp = client
            .get("https://lrclib.net/api/search")
            .header("User-Agent", LYRICS_USER_AGENT)
            .query(&[("q", q)])
            .timeout(Duration::from_secs(7))
            .send()
            .await;

        match resp {
            Ok(r) if r.status().is_success() => {
                return Ok(r.json::<Vec<LrcLibResponse>>().await?);
            }
            Ok(r) if r.status().is_server_error() && attempt == 0 => {
                tokio::time::sleep(Duration::from_millis(300)).await;
            }
            Err(_) if attempt == 0 => {
                tokio::time::sleep(Duration::from_millis(300)).await;
            }
            Ok(_) => return Ok(Vec::new()),
            Err(err) => return Err(err.into()),
        }
    }
    Ok(Vec::new())
}

/// Rejects corrupted/truncated LRC files where synced lines start past the midpoint of a normal track
/// (e.g. a 3-minute song whose first LRC timestamp is `02:18`) or overshoot the track duration badly.
fn is_synced_timing_sane(lines: &[LyricLine], query_duration_ms: u64) -> bool {
    if lines.is_empty() {
        return false;
    }
    if query_duration_ms >= 60_000 {
        let first_ms = lines[0].time_ms;
        if lines.len() >= 8 && first_ms > query_duration_ms / 2 {
            return false;
        }
        if let Some(last) = lines.last()
            && last.time_ms > query_duration_ms.saturating_add(60_000)
        {
            return false;
        }
    }
    true
}

/// Demotes a synced document with corrupted timestamps (e.g. starting past the midpoint of a song)
/// into plain unsynced lyrics so broken timestamps never break scrolling or poison the disk cache.
fn demote_corrupted_synced(mut doc: LyricsDocument, query_duration_ms: u64) -> LyricsDocument {
    if doc.synced && !doc.instrumental && !is_synced_timing_sane(&doc.lines, query_duration_ms) {
        doc.synced = false;
        for line in &mut doc.lines {
            line.time_ms = 0;
            line.words.clear();
        }
    }
    doc
}

fn select_best_lrclib_candidate(
    candidates: Vec<LrcLibResponse>,
    clean_title: &str,
    raw_title: &str,
    clean_artist: &str,
    duration_ms: u64,
    track_key: &str,
    provider: &str,
) -> Option<LyricsDocument> {
    let mut best: Option<(i64, LyricsDocument)> = None;

    for item in candidates {
        let Some(doc) = convert_lrclib_item(track_key, provider, &item) else {
            continue;
        };
        let Some(score) = score_lrclib_candidate(
            &item,
            &doc,
            clean_title,
            raw_title,
            clean_artist,
            duration_ms,
        ) else {
            continue;
        };

        let replace = match &best {
            None => true,
            Some((best_score, _)) => score < *best_score,
        };
        if replace {
            best = Some((score, doc));
        }
    }

    best.map(|(_, doc)| doc)
}

fn normalize_match_text(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut prev_space = true;
    for ch in input.chars() {
        if ch.is_alphanumeric() {
            for lc in ch.to_lowercase() {
                out.push(lc);
            }
            prev_space = false;
        } else if !prev_space {
            out.push(' ');
            prev_space = true;
        }
    }
    out.trim().to_string()
}

fn score_lrclib_candidate(
    item: &LrcLibResponse,
    doc: &LyricsDocument,
    clean_title: &str,
    raw_title: &str,
    clean_artist: &str,
    duration_ms: u64,
) -> Option<i64> {
    let norm_query_title = normalize_match_text(clean_title);
    let norm_raw_title = normalize_match_text(raw_title);
    let norm_query_artist = normalize_match_text(clean_artist);

    let cand_title = item.track_name.as_deref().unwrap_or("");
    let cand_artist = item.artist_name.as_deref().unwrap_or("");
    let norm_cand_title = normalize_match_text(cand_title);
    let norm_cand_artist = normalize_match_text(cand_artist);

    // 1. Sync quality penalty
    let mut penalty: i64 = if doc.instrumental {
        if norm_raw_title.contains("instrumental") {
            0
        } else {
            16_000
        }
    } else if doc.synced {
        if is_synced_timing_sane(&doc.lines, duration_ms) {
            0
        } else {
            45_000
        }
    } else {
        12_000
    };

    // 2. Title match check
    if !norm_query_title.is_empty() && !norm_cand_title.is_empty() {
        if norm_cand_title == norm_query_title {
            // Exact normalized title match
        } else if norm_cand_title.contains(&norm_query_title)
            || norm_query_title.contains(&norm_cand_title)
        {
            penalty += 250;
        } else {
            let query_tokens: Vec<&str> = norm_query_title.split_whitespace().collect();
            let matched = query_tokens
                .iter()
                .filter(|tok| norm_cand_title.contains(*tok))
                .count();
            if matched == 0 {
                return None;
            }
            let missing_ratio =
                ((query_tokens.len().saturating_sub(matched)) * 8_000) / query_tokens.len().max(1);
            penalty += missing_ratio as i64;
        }
    }

    // 3. Penalize unwanted remixes/covers/sped-up versions unless the queried title explicitly asked for them
    let cand_combined = format!("{norm_cand_title} {norm_cand_artist}");
    for variant in [
        "remix",
        "sped up",
        "slowed",
        "nightcore",
        "karaoke",
        "mashup",
        "cover",
        "8d",
        "instrumental",
        "live",
        "acoustic",
    ] {
        if cand_combined.contains(variant) && !norm_raw_title.contains(variant) {
            penalty += 6_500;
        }
    }

    // 4. Artist match check (check both artist_name and track_name since YouTube-style entries often put artist in track_name)
    if !norm_query_artist.is_empty() {
        let artist_exact = (!norm_cand_artist.is_empty()
            && (norm_cand_artist.contains(&norm_query_artist)
                || norm_query_artist.contains(&norm_cand_artist)))
            || norm_cand_title.contains(&norm_query_artist);
        if !artist_exact {
            let artist_tokens: Vec<&str> = norm_query_artist
                .split_whitespace()
                .filter(|t| t.len() >= 2)
                .collect();
            let matched = artist_tokens
                .iter()
                .filter(|tok| cand_combined.contains(*tok))
                .count();
            if matched == 0 {
                penalty += 9_500;
            } else {
                penalty += 2_000;
            }
        }
    }

    // 5. Duration proximity (ONLY when track duration is known; never score against 0ms!)
    if duration_ms >= 10_000 {
        let target_sec = duration_ms as f64 / 1000.0;
        if let Some(cand_dur) = item.duration {
            let diff = (cand_dur - target_sec).abs();
            penalty += (diff * 35.0).min(12_000.0) as i64;
            if diff > 45.0 {
                penalty += 6_000;
            }
        } else {
            penalty += 400;
        }
    }

    Some(penalty)
}

fn convert_lrclib_item(
    track_key: &str,
    provider: &str,
    item: &LrcLibResponse,
) -> Option<LyricsDocument> {
    if item.instrumental.unwrap_or(false) {
        return Some(LyricsDocument {
            track_key: track_key.to_string(),
            provider: provider.to_string(),
            synced: true,
            instrumental: true,
            lines: Vec::new(),
        });
    }

    if let Some(synced) = item
        .synced_lyrics
        .as_deref()
        .filter(|s| !s.trim().is_empty())
    {
        let lines = parse_lrc(synced);
        if !lines.is_empty() {
            return Some(LyricsDocument {
                track_key: track_key.to_string(),
                provider: provider.to_string(),
                synced: true,
                instrumental: false,
                lines,
            });
        }
    }

    if let Some(plain) = item.plain_lyrics.as_deref().filter(|s| !s.trim().is_empty()) {
        let lines: Vec<LyricLine> = plain
            .lines()
            .map(str::trim)
            .filter(|line| !line.is_empty())
            .map(|text| LyricLine {
                time_ms: 0,
                text: text.to_string(),
                translation: None,
                words: Vec::new(),
            })
            .collect();
        if !lines.is_empty() {
            return Some(LyricsDocument {
                track_key: track_key.to_string(),
                provider: provider.to_string(),
                synced: false,
                instrumental: false,
                lines,
            });
        }
    }

    None
}

struct LyricsMemCache {
    entries: HashMap<String, LyricsDocument>,
    order: VecDeque<String>,
    misses: HashMap<String, Instant>,
}

/// Manages pluggable lyrics providers, bounded in-memory LRU caching, single-flight in-flight
/// request coalescing, and non-blocking `%APPDATA%` JSON caching.
pub struct LyricsService {
    cache_dir: PathBuf,
    mem_cache: Mutex<LyricsMemCache>,
    in_flight: Mutex<HashMap<String, Arc<Notify>>>,
    providers: Vec<Box<dyn LyricsProvider>>,
}

struct LyricsFlightGuard<'a> {
    service: &'a LyricsService,
    key: String,
    notify: Arc<Notify>,
}

impl Drop for LyricsFlightGuard<'_> {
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

impl LyricsService {
    pub fn from_app(app: &AppHandle) -> AppResult<Self> {
        let dir = app
            .path()
            .app_config_dir()
            .map_err(|e| AppError::Lyrics(format!("Failed to resolve lyrics cache dir: {e}")))?
            .join("cache")
            .join("lyrics");
        fs::create_dir_all(&dir)?;

        Ok(Self {
            cache_dir: dir,
            mem_cache: Mutex::new(LyricsMemCache {
                entries: HashMap::new(),
                order: VecDeque::new(),
                misses: HashMap::new(),
            }),
            in_flight: Mutex::new(HashMap::new()),
            providers: vec![Box::new(LrcLibProvider)],
        })
    }

    fn acquire_flight(&self, key: &str) -> Result<LyricsFlightGuard<'_>, Arc<Notify>> {
        let mut guard = self
            .in_flight
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(existing) = guard.get(key) {
            return Err(Arc::clone(existing));
        }
        let notify = Arc::new(Notify::new());
        guard.insert(key.to_string(), Arc::clone(&notify));
        Ok(LyricsFlightGuard {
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

    fn get_mem_cached(&self, key: &str) -> Option<Option<LyricsDocument>> {
        let mut guard = self
            .mem_cache
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(doc) = guard.entries.get(key).cloned() {
            if let Some(pos) = guard.order.iter().position(|k| k == key) {
                guard.order.remove(pos);
            }
            guard.order.push_back(key.to_string());
            return Some(Some(doc));
        }
        if let Some(&missed_at) = guard.misses.get(key) {
            if missed_at.elapsed() < NEGATIVE_CACHE_TTL {
                return Some(None);
            }
            guard.misses.remove(key);
        }
        None
    }

    fn insert_mem_cached(&self, key: String, doc: LyricsDocument) {
        let mut guard = self
            .mem_cache
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        guard.misses.remove(&key);
        if let Some(pos) = guard.order.iter().position(|k| k == &key) {
            guard.order.remove(pos);
        } else if guard.entries.len() >= MAX_LYRICS_MEM_ENTRIES
            && let Some(oldest) = guard.order.pop_front()
        {
            guard.entries.remove(&oldest);
        }
        guard.order.push_back(key.clone());
        guard.entries.insert(key, doc);
    }

    fn record_miss(&self, key: String) {
        let mut guard = self
            .mem_cache
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if guard.misses.len() >= 128 {
            guard.misses.retain(|_, t| t.elapsed() < NEGATIVE_CACHE_TTL);
        }
        guard.misses.insert(key, Instant::now());
    }

    pub async fn fetch_or_cached(
        &self,
        client: &reqwest::Client,
        query: &LyricsQuery,
    ) -> AppResult<Option<LyricsDocument>> {
        let clean_title = clean_track_title(&query.title);
        let clean_artist = clean_artist_name(&query.artist);
        if clean_title.is_empty() {
            return Ok(None);
        }

        let track_key = build_track_key(&clean_title, &clean_artist);
        let versioned_key = format!("{CACHE_SCHEMA_VERSION}::{track_key}");

        // Tier 1: Instant 0ms in-memory LRU cache
        if !query.force_refresh
            && let Some(hit) = self.get_mem_cached(&versioned_key)
        {
            match hit {
                Some(doc)
                    if !doc.synced
                        || doc.instrumental
                        || is_synced_timing_sane(&doc.lines, query.duration_ms) =>
                {
                    return Ok(Some(doc));
                }
                None => return Ok(None),
                _ => {}
            }
        }

        // Coalesce concurrent requests for the same track so duplicate network fetches never fire
        let _flight_guard = if !query.force_refresh {
            Some(loop {
                match self.acquire_flight(&versioned_key) {
                    Ok(guard) => break guard,
                    Err(notify) => {
                        notify.notified().await;
                        if let Some(hit) = self.get_mem_cached(&versioned_key) {
                            match hit {
                                Some(doc)
                                    if !doc.synced
                                        || doc.instrumental
                                        || is_synced_timing_sane(&doc.lines, query.duration_ms) =>
                                {
                                    return Ok(Some(doc));
                                }
                                None => return Ok(None),
                                _ => {}
                            }
                        }
                    }
                }
            })
        } else {
            None
        };

        if !query.force_refresh
            && let Some(hit) = self.get_mem_cached(&versioned_key)
        {
            match hit {
                Some(doc)
                    if !doc.synced
                        || doc.instrumental
                        || is_synced_timing_sane(&doc.lines, query.duration_ms) =>
                {
                    return Ok(Some(doc));
                }
                None => return Ok(None),
                _ => {}
            }
        }

        let cache_file = self
            .cache_dir
            .join(format!("{}.json", fnv1a_hex(&versioned_key)));

        // Tier 2: Non-blocking disk cache lookup via `spawn_blocking`
        if !query.force_refresh {
            let path_clone = cache_file.clone();
            let duration_ms = query.duration_ms;
            let disk_hit = tokio::task::spawn_blocking(move || {
                if !path_clone.exists() {
                    return None;
                }
                let raw = fs::read_to_string(&path_clone).ok()?;
                let doc = serde_json::from_str::<LyricsDocument>(&raw).ok()?;
                if !doc.synced
                    || doc.instrumental
                    || is_synced_timing_sane(&doc.lines, duration_ms)
                {
                    Some(doc)
                } else {
                    None
                }
            })
            .await
            .ok()
            .flatten();

            if let Some(doc) = disk_hit {
                self.insert_mem_cached(versioned_key, doc.clone());
                return Ok(Some(doc));
            }
        }

        // Tier 3: Remote provider fetch with transient retry
        for provider in &self.providers {
            match provider.fetch(client, query).await {
                Ok(Some(doc)) => {
                    self.insert_mem_cached(versioned_key, doc.clone());
                    let path_clone = cache_file.clone();
                    let doc_clone = doc.clone();
                    drop(tokio::task::spawn_blocking(move || {
                        let _ = save_json_atomic(&path_clone, &doc_clone);
                    }));
                    return Ok(Some(doc));
                }
                Ok(None) => continue,
                Err(err) => {
                    eprintln!(
                        "[K2YouTube Music] Lyrics provider '{}' warning: {err}",
                        provider.name()
                    );
                }
            }
        }

        self.record_miss(versioned_key);
        Ok(None)
    }
}

/// Parses standard LRC (`[mm:ss.xx]`) and enhanced word-by-word LRC (`<mm:ss.xx>word`) formats.
pub fn parse_lrc(raw: &str) -> Vec<LyricLine> {
    let mut lines = Vec::new();

    for raw_line in raw.lines() {
        let trimmed = raw_line.trim();
        if trimmed.is_empty() {
            continue;
        }

        let mut rest = trimmed;
        let mut timestamps = Vec::new();

        while let Some(after_open) = rest.strip_prefix('[') {
            let Some(close_idx) = after_open.find(']') else {
                break;
            };
            let tag = &after_open[..close_idx];
            if let Some(ms) = parse_lrc_timestamp(tag) {
                timestamps.push(ms);
            }
            rest = &after_open[close_idx + 1..];
        }

        if timestamps.is_empty() {
            continue;
        }

        let content = rest.trim();
        if content.is_empty() {
            continue;
        }

        for &time_ms in &timestamps {
            let (plain_text, words) = parse_enhanced_words(content, time_ms);
            lines.push(LyricLine {
                time_ms,
                text: plain_text,
                translation: None,
                words,
            });
        }
    }

    lines.sort_by_key(|line| line.time_ms);
    lines
}

fn parse_enhanced_words(content: &str, line_start_ms: u64) -> (String, Vec<WordTiming>) {
    if !content.contains('<') || !content.contains('>') {
        return (content.to_string(), Vec::new());
    }

    let mut segments: Vec<(u64, String)> = Vec::new();
    let mut plain = String::new();
    let mut cursor = content;
    let mut current_start = line_start_ms;
    let mut found_word_timestamp = false;

    while let Some(open_idx) = cursor.find('<') {
        let before = &cursor[..open_idx];
        if !before.is_empty() {
            plain.push_str(before);
            segments.push((current_start, before.to_string()));
        }

        let after_open = &cursor[open_idx + 1..];
        let Some(close_idx) = after_open.find('>') else {
            let tail = &cursor[open_idx..];
            plain.push_str(tail);
            segments.push((current_start, tail.to_string()));
            cursor = "";
            break;
        };

        let tag = &after_open[..close_idx];
        if let Some(ms) = parse_lrc_timestamp(tag) {
            found_word_timestamp = true;
            current_start = ms;
        } else {
            let literal = &cursor[open_idx..open_idx + 1 + close_idx + 1];
            plain.push_str(literal);
            segments.push((current_start, literal.to_string()));
        }
        cursor = &after_open[close_idx + 1..];
    }

    if !cursor.is_empty() {
        plain.push_str(cursor);
        segments.push((current_start, cursor.to_string()));
    }

    if !found_word_timestamp {
        return (plain.trim().to_string(), Vec::new());
    }

    let mut words = Vec::with_capacity(segments.len());
    for i in 0..segments.len() {
        let (start_ms, ref text) = segments[i];
        let end_ms = segments
            .get(i + 1)
            .map(|(next_start, _)| (*next_start).max(start_ms.saturating_add(120)))
            .unwrap_or(start_ms.saturating_add(600));
        words.push(WordTiming {
            start_ms,
            end_ms,
            text: text.clone(),
        });
    }

    (plain.trim().to_string(), words)
}

fn parse_lrc_timestamp(tag: &str) -> Option<u64> {
    let (min_str, sec_part) = tag.split_once(':')?;
    let minutes: u64 = min_str.trim().parse().ok()?;
    let (sec_str, frac_str) = match sec_part.split_once('.') {
        Some((s, f)) => (s, f),
        None => (sec_part, "0"),
    };
    let seconds: u64 = sec_str.trim().parse().ok()?;
    let frac_clean = frac_str.trim();
    if !frac_clean.is_ascii() {
        return None;
    }
    let millis: u64 = match frac_clean.len() {
        0 => 0,
        1 => frac_clean.parse::<u64>().ok()?.saturating_mul(100),
        2 => frac_clean.parse::<u64>().ok()?.saturating_mul(10),
        _ => frac_clean.get(..3)?.parse::<u64>().ok()?,
    };
    Some(
        minutes
            .saturating_mul(60_000)
            .saturating_add(seconds.saturating_mul(1_000))
            .saturating_add(millis),
    )
}

fn strip_bracketed_noise(input: &str, open: char, close: char) -> String {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;

    while let Some(start) = rest.find(open) {
        out.push_str(&rest[..start]);
        let after = &rest[start + open.len_utf8()..];
        let Some(end) = after.find(close) else {
            out.push_str(&rest[start..]);
            return out;
        };
        let inside = after[..end].trim();
        let lower = inside.to_ascii_lowercase();
        let is_noise = [
            "official",
            "lyric",
            "audio",
            "video",
            "visualizer",
            "mv",
            "m/v",
            "feat.",
            "feat ",
            "ft.",
            "ft ",
            "explicit",
            "hd",
            "4k",
            "hq",
            "prod.",
            "vietsub",
            "khmer sub",
            "pinyin",
            "歌詞",
            "歌词",
            "官方",
            "高音質",
            "高音质",
            "完整版",
            "純享",
            "纯享",
        ]
        .iter()
        .any(|kw| lower.contains(kw));

        if !is_noise {
            out.push(open);
            out.push_str(inside);
            out.push(close);
        }
        rest = &after[end + close.len_utf8()..];
    }

    out.push_str(rest);
    out
}

pub fn clean_track_title(title: &str) -> String {
    let mut cleaned = strip_bracketed_noise(title.trim(), '(', ')');
    cleaned = strip_bracketed_noise(&cleaned, '[', ']');
    cleaned = strip_bracketed_noise(&cleaned, '【', '】');
    cleaned = strip_bracketed_noise(&cleaned, '（', '）');

    // Trim YouTube pipe metadata suffixes like "Song Name | Official MV"
    if let Some((before_pipe, _)) = cleaned.split_once('|') {
        let candidate = before_pipe.trim();
        if !candidate.is_empty() {
            cleaned = candidate.to_string();
        }
    }

    // Trim inline trailing "ft. ..." / "feat. ..." outside parentheses
    let lower = cleaned.to_ascii_lowercase();
    for marker in [" feat. ", " ft. ", " - official ", " - lyrics", " - audio"] {
        if let Some(idx) = lower.find(marker) {
            let prefix = cleaned[..idx].trim();
            if !prefix.is_empty() {
                cleaned = prefix.to_string();
                break;
            }
        }
    }

    cleaned.split_whitespace().collect::<Vec<_>>().join(" ")
}

pub fn clean_artist_name(artist: &str) -> String {
    let first_segment = artist
        .split(['•', '·', ',', '&'])
        .next()
        .unwrap_or(artist)
        .trim();

    let stripped_topic = first_segment
        .trim_end_matches(" - Topic")
        .trim_end_matches("VEVO")
        .trim();

    let lower = stripped_topic.to_ascii_lowercase();
    for sep in [" feat. ", " ft. ", " featuring ", " x "] {
        if let Some(idx) = lower.find(sep) {
            let head = stripped_topic[..idx].trim();
            if !head.is_empty() {
                return head.to_string();
            }
        }
    }

    stripped_topic.to_string()
}

pub fn build_track_key(title: &str, artist: &str) -> String {
    format!(
        "{}::{}",
        title.trim().to_ascii_lowercase(),
        artist.trim().to_ascii_lowercase()
    )
}

pub fn fnv1a_hex(input: &str) -> String {
    let mut hash: u64 = 0xcbf29ce484222325;
    for byte in input.as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x100000001b3);
    }
    format!("{hash:016x}")
}

pub fn save_json_atomic<T: Serialize>(path: &PathBuf, value: &T) -> AppResult<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let serialized = serde_json::to_string(value)?;
    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("cache");

    let mut last_err: Option<std::io::Error> = None;
    for delay_ms in [0u64, 30] {
        if delay_ms > 0 {
            std::thread::sleep(Duration::from_millis(delay_ms));
        }
        let seq = JSON_TMP_SEQ.fetch_add(1, Ordering::Relaxed);
        let tmp = path.with_file_name(format!("{file_name}.{seq}.tmp"));
        if let Err(err) = fs::write(&tmp, &serialized) {
            let _ = fs::remove_file(&tmp);
            last_err = Some(err);
            continue;
        }
        if fs::rename(&tmp, path).is_ok() {
            return Ok(());
        }
        let _ = fs::remove_file(&tmp);
        match fs::write(path, &serialized) {
            Ok(()) => return Ok(()),
            Err(err) => last_err = Some(err),
        }
    }

    Err(AppError::Io(last_err.unwrap_or_else(|| {
        std::io::Error::other("Failed to write cache JSON")
    })))
}

/// Bounds a disk cache directory to `max_files` by removing the oldest `.json` entries first,
/// and cleans up any orphaned `.tmp` files left from interrupted writes.
pub fn prune_cache_dir(dir: &PathBuf, max_files: usize) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    let mut json_files: Vec<(SystemTime, PathBuf)> = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("");
        if ext == "tmp" {
            let _ = fs::remove_file(&path);
            continue;
        }
        if ext == "json" {
            let modified = entry
                .metadata()
                .and_then(|m| m.modified())
                .unwrap_or(SystemTime::UNIX_EPOCH);
            json_files.push((modified, path));
        }
    }
    if json_files.len() <= max_files {
        return;
    }
    json_files.sort_by_key(|(mtime, _)| *mtime);
    let to_remove = json_files.len().saturating_sub(max_files);
    for (_, path) in json_files.into_iter().take(to_remove) {
        let _ = fs::remove_file(path);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_standard_and_enhanced_lrc_lines() {
        let sample = r#"
[ti:Test Song]
[00:05.50]Hello world
[00:10.250]<00:10.25>Sing <00:11.00>along
[00:02.00][00:20.00]Repeated chorus
"#;
        let parsed = parse_lrc(sample);
        assert_eq!(parsed.len(), 4);
        assert_eq!(parsed[0].time_ms, 2_000);
        assert_eq!(parsed[0].text, "Repeated chorus");
        assert_eq!(parsed[1].time_ms, 5_500);
        assert_eq!(parsed[2].time_ms, 10_250);
        assert_eq!(parsed[2].text, "Sing along");
        assert_eq!(parsed[2].words.len(), 2);
        assert_eq!(parsed[2].words[0].start_ms, 10_250);
        assert_eq!(parsed[3].time_ms, 20_000);
    }

    #[test]
    fn cleans_youtube_topic_and_official_video_tags() {
        assert_eq!(
            clean_track_title("Blinding Lights (Official Audio)"),
            "Blinding Lights"
        );
        assert_eq!(
            clean_track_title("Peaches (feat. Daniel Caesar & Giveon) [Official MV] | HD"),
            "Peaches"
        );
        assert_eq!(
            clean_artist_name("The Weeknd - Topic • After Hours"),
            "The Weeknd"
        );
        assert_eq!(
            clean_artist_name("The Weeknd, JENNIE & Lily-Rose Depp"),
            "The Weeknd"
        );
    }

    #[test]
    fn prune_cache_dir_removes_orphan_tmp_and_caps_json_count() -> AppResult<()> {
        let dir = std::env::temp_dir().join(format!(
            "k2ytm_prune_test_{}",
            SystemTime::now()
                .duration_since(SystemTime::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        fs::create_dir_all(&dir)?;
        fs::write(dir.join("orphan.tmp"), "partial")?;
        for i in 0..6 {
            fs::write(dir.join(format!("item_{i}.json")), "{}")?;
        }

        prune_cache_dir(&dir, 3);

        assert!(!dir.join("orphan.tmp").exists());
        let remaining = fs::read_dir(&dir)?
            .flatten()
            .filter(|e| e.path().extension().and_then(|s| s.to_str()) == Some("json"))
            .count();
        assert_eq!(remaining, 3);

        let _ = fs::remove_dir_all(&dir);
        Ok(())
    }

    #[test]
    fn rejects_corrupted_late_start_and_prefers_clean_synced_match() {
        let corrupted_peaches = LrcLibResponse {
            track_name: Some("Peaches".to_string()),
            artist_name: Some("Justin Bieber".to_string()),
            instrumental: Some(false),
            synced_lyrics: Some(
                (0..12)
                    .map(|i| format!("[02:{:02}.00]Late line {i}", 18 + i))
                    .collect::<Vec<_>>()
                    .join("\n"),
            ),
            plain_lyrics: None,
            duration: Some(198.0),
        };
        let remix_peaches = LrcLibResponse {
            track_name: Some("Peaches - justin bieber (remix)".to_string()),
            artist_name: Some("Trinix Remix".to_string()),
            instrumental: Some(false),
            synced_lyrics: Some("[00:10.00]Remix peaches".to_string()),
            plain_lyrics: None,
            duration: Some(116.0),
        };
        let clean_peaches = LrcLibResponse {
            track_name: Some("Justin Bieber - Peaches ft. Daniel Caesar, Giveon".to_string()),
            artist_name: Some("Justin Bieber".to_string()),
            instrumental: Some(false),
            synced_lyrics: Some("[00:09.56]I got my peaches out in Georgia".to_string()),
            plain_lyrics: None,
            duration: Some(198.0),
        };

        let chosen = select_best_lrclib_candidate(
            vec![corrupted_peaches, remix_peaches, clean_peaches],
            "Peaches",
            "Peaches",
            "Justin Bieber",
            198_000,
            "peaches::justin bieber",
            "lrclib",
        );

        let Some(doc) = chosen else {
            panic!("expected clean synced match");
        };
        assert!(doc.synced);
        assert_eq!(doc.lines[0].time_ms, 9_560);
        assert_eq!(doc.lines[0].text, "I got my peaches out in Georgia");
    }

    #[test]
    fn handles_non_ascii_lrc_timestamps_and_preserves_angle_brackets() {
        // Must never panic on multi-byte UTF-8 inside timestamp fraction
        let sample = "[00:01.ខ្មែរ]Bad tag\n[00:05.50]I <3> Khmer music\n[00:08.00]Still <3 here";
        let parsed = parse_lrc(sample);
        assert_eq!(parsed.len(), 2);
        assert_eq!(parsed[0].text, "I <3> Khmer music");
        assert!(parsed[0].words.is_empty());
        assert_eq!(parsed[1].text, "Still <3 here");
    }

    #[test]
    fn penalizes_empty_artist_candidate_over_matching_artist() {
        let missing_artist = LrcLibResponse {
            track_name: Some("Replay".to_string()),
            artist_name: Some(String::new()),
            instrumental: Some(false),
            synced_lyrics: Some("[00:10.00]Wrong artistless entry".to_string()),
            plain_lyrics: None,
            duration: Some(183.0),
        };
        let matching_artist = LrcLibResponse {
            track_name: Some("Replay".to_string()),
            artist_name: Some("Iyaz".to_string()),
            instrumental: Some(false),
            synced_lyrics: Some("[00:10.00]Shawty's like a melody".to_string()),
            plain_lyrics: None,
            duration: Some(183.0),
        };

        let chosen = select_best_lrclib_candidate(
            vec![missing_artist, matching_artist],
            "Replay",
            "Replay",
            "Iyaz",
            183_000,
            "replay::iyaz",
            "lrclib",
        );
        let Some(doc) = chosen else {
            panic!("expected matching artist candidate");
        };
        assert_eq!(doc.lines[0].text, "Shawty's like a melody");
    }

    #[test]
    fn cleans_fullwidth_brackets_and_demotes_corrupted_late_synced_lyrics() {
        assert_eq!(
            clean_track_title("ស្នេហ៍ពិត 【Official MV】 （Official Audio）"),
            "ស្នេហ៍ពិត"
        );
        let bad = LyricsDocument {
            track_key: "test::artist".to_string(),
            provider: "lrclib".to_string(),
            synced: true,
            instrumental: false,
            lines: (0..10)
                .map(|i| LyricLine {
                    time_ms: 140_000 + i * 2_000,
                    text: format!("Line {i}"),
                    translation: None,
                    words: Vec::new(),
                })
                .collect(),
        };
        let fixed = demote_corrupted_synced(bad, 200_000);
        assert!(!fixed.synced);
        assert!(fixed.lines.iter().all(|l| l.time_ms == 0));
    }
}

use std::collections::{HashMap, VecDeque};
use std::sync::Mutex;

use image::imageops::FilterType;
use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};

const MAX_PALETTE_CACHE_ENTRIES: usize = 96;
const MAX_ARTWORK_DOWNLOAD_BYTES: usize = 4 * 1024 * 1024; // 4 MB safety cap

/// Dynamic color palette extracted from the active track's album artwork.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ThemePalette {
    pub source_url: Option<String>,
    pub bg_primary: String,
    pub bg_secondary: String,
    pub accent_color: String,
    pub accent_glow: String,
}

impl Default for ThemePalette {
    fn default() -> Self {
        Self {
            source_url: None,
            bg_primary: "rgba(18, 16, 24, 0.86)".to_string(),
            bg_secondary: "rgba(28, 22, 36, 0.78)".to_string(),
            accent_color: "#f43f5e".to_string(),
            accent_glow: "rgba(244, 63, 94, 0.34)".to_string(),
        }
    }
}

struct PaletteLruInner {
    map: HashMap<String, ThemePalette>,
    order: VecDeque<String>,
}

/// Bounded LRU in-memory palette cache preventing redundant album-art downloads and memory growth.
pub struct PaletteCache {
    inner: Mutex<PaletteLruInner>,
}

impl PaletteCache {
    pub fn new() -> Self {
        Self {
            inner: Mutex::new(PaletteLruInner {
                map: HashMap::new(),
                order: VecDeque::new(),
            }),
        }
    }

    pub fn get(&self, url: &str) -> Option<ThemePalette> {
        let mut guard = self
            .inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let val = guard.map.get(url).cloned()?;
        if let Some(pos) = guard.order.iter().position(|k| k == url) {
            guard.order.remove(pos);
        }
        guard.order.push_back(url.to_string());
        Some(val)
    }

    pub fn insert(&self, url: String, palette: ThemePalette) {
        let mut guard = self
            .inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(pos) = guard.order.iter().position(|k| k == &url) {
            guard.order.remove(pos);
        } else if guard.map.len() >= MAX_PALETTE_CACHE_ENTRIES
            && let Some(oldest) = guard.order.pop_front()
        {
            guard.map.remove(&oldest);
        }
        guard.order.push_back(url.clone());
        guard.map.insert(url, palette);
    }
}

/// Downloads an album art thumbnail (with a 4 MB safety cap) and extracts a harmonized dark-glass
/// & accent palette off the async runtime via `spawn_blocking`.
pub async fn extract_palette_from_url(
    client: &reqwest::Client,
    cache: &PaletteCache,
    url: &str,
) -> AppResult<ThemePalette> {
    if let Some(cached) = cache.get(url) {
        return Ok(cached);
    }

    let parsed = url::Url::parse(url)?;
    if parsed.scheme() != "https" {
        return Ok(ThemePalette::default());
    }

    let mut response = client
        .get(parsed)
        .timeout(std::time::Duration::from_secs(6))
        .send()
        .await?
        .error_for_status()?;

    if let Some(len) = response.content_length()
        && len as usize > MAX_ARTWORK_DOWNLOAD_BYTES
    {
        return Ok(ThemePalette::default());
    }

    let initial_cap = response
        .content_length()
        .map(|l| (l as usize).min(MAX_ARTWORK_DOWNLOAD_BYTES))
        .unwrap_or(64 * 1024);
    let mut bytes = Vec::with_capacity(initial_cap);
    while let Some(chunk) = response.chunk().await? {
        if bytes.len().saturating_add(chunk.len()) > MAX_ARTWORK_DOWNLOAD_BYTES {
            return Ok(ThemePalette::default());
        }
        bytes.extend_from_slice(&chunk);
    }

    let owned_url = url.to_string();
    let palette = tokio::task::spawn_blocking(move || {
        extract_palette_from_bytes(&bytes, Some(owned_url))
    })
    .await
    .map_err(|e| AppError::Image(format!("Palette worker interrupted: {e}")))??;

    cache.insert(url.to_string(), palette.clone());
    Ok(palette)
}

/// Extracts dominant dark-backdrop and vibrant accent colors from raw image bytes.
pub fn extract_palette_from_bytes(
    bytes: &[u8],
    source_url: Option<String>,
) -> AppResult<ThemePalette> {
    let img = image::load_from_memory(bytes)
        .map_err(|e| AppError::Image(format!("Failed to decode artwork: {e}")))?;

    let small = img.resize_exact(32, 32, FilterType::Triangle).to_rgb8();

    let mut r_sum: u64 = 0;
    let mut g_sum: u64 = 0;
    let mut b_sum: u64 = 0;
    let mut count: u64 = 0;

    let mut best_accent = (244u8, 63u8, 94u8);
    let mut best_accent_score: f32 = 0.0;

    for pixel in small.pixels() {
        let [r, g, b] = pixel.0;
        r_sum += u64::from(r);
        g_sum += u64::from(g);
        b_sum += u64::from(b);
        count += 1;

        let (sat, lum) = rgb_saturation_luminance(r, g, b);
        // Prefer vivid, mid-bright colors for UI highlights and lyric glow.
        let lum_weight = 1.0 - (lum - 0.56).abs() * 1.4;
        let score = sat * lum_weight.max(0.0);
        if score > best_accent_score {
            best_accent_score = score;
            best_accent = (r, g, b);
        }
    }

    if count == 0 {
        return Ok(ThemePalette::default());
    }

    let avg_r = (r_sum / count) as u8;
    let avg_g = (g_sum / count) as u8;
    let avg_b = (b_sum / count) as u8;

    // Deepen average color for readable translucent dark surfaces.
    let bg1_r = (f32::from(avg_r) * 0.24).clamp(10.0, 48.0) as u8;
    let bg1_g = (f32::from(avg_g) * 0.24).clamp(10.0, 48.0) as u8;
    let bg1_b = (f32::from(avg_b) * 0.28).clamp(12.0, 56.0) as u8;

    let bg2_r = (f32::from(best_accent.0) * 0.28).clamp(14.0, 64.0) as u8;
    let bg2_g = (f32::from(best_accent.1) * 0.26).clamp(14.0, 64.0) as u8;
    let bg2_b = (f32::from(best_accent.2) * 0.30).clamp(18.0, 72.0) as u8;

    let (ar, ag, ab) = if best_accent_score < 0.14 {
        (244u8, 63u8, 94u8)
    } else {
        boost_accent_visibility(best_accent.0, best_accent.1, best_accent.2)
    };

    Ok(ThemePalette {
        source_url,
        bg_primary: format!("rgba({bg1_r}, {bg1_g}, {bg1_b}, 0.84)"),
        bg_secondary: format!("rgba({bg2_r}, {bg2_g}, {bg2_b}, 0.74)"),
        accent_color: format!("#{ar:02x}{ag:02x}{ab:02x}"),
        accent_glow: format!("rgba({ar}, {ag}, {ab}, 0.36)"),
    })
}

fn rgb_saturation_luminance(r: u8, g: u8, b: u8) -> (f32, f32) {
    let rf = f32::from(r) / 255.0;
    let gf = f32::from(g) / 255.0;
    let bf = f32::from(b) / 255.0;
    let max = rf.max(gf).max(bf);
    let min = rf.min(gf).min(bf);
    let lum = (max + min) * 0.5;
    let delta = max - min;
    let sat = if delta < 0.001 {
        0.0
    } else {
        delta / (1.0 - (2.0 * lum - 1.0).abs()).max(0.001)
    };
    (sat, lum)
}

fn boost_accent_visibility(r: u8, g: u8, b: u8) -> (u8, u8, u8) {
    let max_c = r.max(g).max(b);
    if max_c >= 180 || max_c == 0 {
        return (r, g, b);
    }
    let factor = 205.0 / f32::from(max_c);
    (
        (f32::from(r) * factor).min(255.0) as u8,
        (f32::from(g) * factor).min(255.0) as u8,
        (f32::from(b) * factor).min(255.0) as u8,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{ImageBuffer, Rgb};
    use std::io::Cursor;

    #[test]
    fn extracts_vibrant_accent_from_solid_png() -> AppResult<()> {
        let img = ImageBuffer::from_pixel(16, 16, Rgb([45u8, 175u8, 240u8]));
        let mut buf = Cursor::new(Vec::new());
        img.write_to(&mut buf, image::ImageFormat::Png)
            .map_err(|e| AppError::Image(e.to_string()))?;

        let palette = extract_palette_from_bytes(buf.get_ref(), None)?;
        assert!(palette.accent_color.starts_with('#'));
        assert!(palette.bg_primary.starts_with("rgba("));
        assert_ne!(palette.accent_color, "#f43f5e");
        Ok(())
    }

    #[test]
    fn lru_cache_evicts_least_recently_used_entry() {
        let cache = PaletteCache::new();
        for i in 0..MAX_PALETTE_CACHE_ENTRIES {
            let p = ThemePalette {
                accent_color: format!("#{i:06x}"),
                ..Default::default()
            };
            cache.insert(format!("https://img/{i}"), p);
        }
        // Promote entry 0 as most-recently-used before triggering eviction
        assert!(cache.get("https://img/0").is_some());

        cache.insert("https://img/new".to_string(), ThemePalette::default());
        assert!(cache.get("https://img/0").is_some());
        assert!(cache.get("https://img/1").is_none());
        assert!(cache.get("https://img/new").is_some());
    }
}

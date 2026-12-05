export type ThemeMode =
  | "dynamic_background"
  | "glassy_blur"
  | "fluent"
  | "apple_music"
  | "oled_dark"
  | "nord_frost"
  | "cyber_neon"
  | "sakura_lofi"
  | "emerald_studio"
  | "sunset_vapor"
  | "midnight_ocean"
  | "crimson_vinyl";

export type UiStyleMode = "sharp" | "rounded" | "pill";

export type VisualizerStyleMode =
  | "none"
  | "aurora_bars"
  | "liquid_wave"
  | "radial_halo"
  | "starfield_particles"
  | "retro_led";

export type ArtworkStyleMode =
  | "standard"
  | "cover_flow"
  | "orbit_carousel"
  | "vinyl"
  | "vinyl_sleeve"
  | "cd_disc"
  | "floating_3d"
  | "glass_prism"
  | "polaroid_frame"
  | "cassette_deck"
  | "cinema_focus";

export type LyricsStyleMode =
  | "apple_music"
  | "karaoke_glow"
  | "neon_wave"
  | "spotlight_focus"
  | "minimal";

export type VibrancyMode = "mica" | "acrylic" | "none";

export type OverlayPanel =
  | "none"
  | "lyrics_split"
  | "lyrics_full"
  | "settings"
  | "devices";

export interface GeneralSettings {
  launch_on_startup: boolean;
  start_minimized_to_tray: boolean;
  close_to_tray: boolean;
  audio_output_device_id: string;
}

export interface AppearanceSettings {
  theme: ThemeMode;
  ui_style: UiStyleMode;
  visualizer_style: VisualizerStyleMode;
  artwork_style: ArtworkStyleMode;
  player_bar_visualizer: boolean;
  beat_pulse: boolean;
  vibrancy_effect: VibrancyMode;
  blur_intensity: number;
  bg_brightness: number;
  custom_bg_enabled: boolean;
  custom_bg_blur: number;
  custom_bg_opacity: number;
  custom_bg_on_lyrics: boolean;
  custom_css: string;
}

export interface LyricsSettings {
  style: LyricsStyleMode;
  font_size: number;
  blur_inactive_lines: boolean;
  translation_enabled: boolean;
  target_language: string;
}

export interface ShortcutSettings {
  play_pause: string;
  next_track: string;
  previous_track: string;
  toggle_lyrics: string;
  app_play_pause: string;
  app_next_track: string;
  app_previous_track: string;
  app_seek_forward: string;
  app_seek_backward: string;
  app_volume_up: string;
  app_volume_down: string;
  app_toggle_mute: string;
  app_toggle_lyrics: string;
  app_open_settings: string;
}

export interface AppConfig {
  general: GeneralSettings;
  appearance: AppearanceSettings;
  lyrics: LyricsSettings;
  shortcuts: ShortcutSettings;
}

export interface PlaybackSnapshot {
  title: string;
  artist: string;
  album: string;
  cover_url: string | null;
  is_playing: boolean;
  position_ms: number;
  duration_ms: number;
  volume: number;
}

export type PlaybackAction =
  | { action: "play_pause" }
  | { action: "play" }
  | { action: "pause" }
  | { action: "next" }
  | { action: "previous" }
  | { action: "stop" }
  | { action: "seek_ms"; value: number }
  | { action: "seek_relative_ms"; value: number }
  | { action: "set_volume"; value: number }
  | { action: "adjust_volume"; value: number }
  | { action: "toggle_mute" };

export interface ThemePalette {
  source_url: string | null;
  bg_primary: string;
  bg_secondary: string;
  accent_color: string;
  accent_glow: string;
}

export interface WordTiming {
  start_ms: number;
  end_ms: number;
  text: string;
}

export interface LyricLine {
  time_ms: number;
  text: string;
  translation: string | null;
  words: WordTiming[];
}

export interface LyricsDocument {
  track_key: string;
  provider: string;
  synced: boolean;
  instrumental: boolean;
  lines: LyricLine[];
}

export interface LyricsQuery {
  title: string;
  artist: string;
  album: string;
  duration_ms: number;
  force_refresh?: boolean;
}

export interface AccountInfo {
  config_dir: string;
  data_dir: string;
  autostart_enabled: boolean;
}

export interface AudioOutputDevice {
  deviceId: string;
  label: string;
}

export const DEFAULT_CONFIG: AppConfig = {
  general: {
    launch_on_startup: false,
    start_minimized_to_tray: false,
    close_to_tray: true,
    audio_output_device_id: "default",
  },
  appearance: {
    theme: "dynamic_background",
    ui_style: "rounded",
    visualizer_style: "aurora_bars",
    artwork_style: "standard",
    player_bar_visualizer: true,
    beat_pulse: true,
    vibrancy_effect: "mica",
    blur_intensity: 75,
    bg_brightness: 85,
    custom_bg_enabled: false,
    custom_bg_blur: 0,
    custom_bg_opacity: 85,
    custom_bg_on_lyrics: true,
    custom_css: "",
  },
  lyrics: {
    style: "apple_music",
    font_size: 28,
    blur_inactive_lines: true,
    translation_enabled: false,
    target_language: "en",
  },
  shortcuts: {
    play_pause: "MediaPlayPause",
    next_track: "MediaTrackNext",
    previous_track: "MediaTrackPrevious",
    toggle_lyrics: "Ctrl+Shift+L",
    app_play_pause: "Space",
    app_next_track: "Ctrl+ArrowRight",
    app_previous_track: "Ctrl+ArrowLeft",
    app_seek_forward: "ArrowRight",
    app_seek_backward: "ArrowLeft",
    app_volume_up: "Ctrl+ArrowUp",
    app_volume_down: "Ctrl+ArrowDown",
    app_toggle_mute: "M",
    app_toggle_lyrics: "L",
    app_open_settings: "Ctrl+,",
  },
};

export const DEFAULT_PALETTE: ThemePalette = {
  source_url: null,
  bg_primary: "rgba(18, 16, 24, 0.86)",
  bg_secondary: "rgba(28, 22, 36, 0.78)",
  accent_color: "#f43f5e",
  accent_glow: "rgba(244, 63, 94, 0.34)",
};

export interface LanguageOption {
  code: string;
  label: string;
  badge: string;
  primary?: boolean;
}

/**
 * Shared target translation languages reused identically across Lyrics quick picker and Settings.
 */
export const TRANSLATE_LANGUAGES: readonly LanguageOption[] = [
  { code: "km", label: "Khmer (ភាសាខ្មែរ)", badge: "ខ្មែរ", primary: true },
  { code: "en", label: "English", badge: "EN", primary: true },
  { code: "vi", label: "Vietnamese (Tiếng Việt)", badge: "VI" },
  { code: "ja", label: "Japanese (日本語)", badge: "JA" },
  { code: "ko", label: "Korean (한국어)", badge: "KO" },
  { code: "zh-CN", label: "Chinese Simplified (简体中文)", badge: "ZH" },
  { code: "th", label: "Thai (ภาษาไทย)", badge: "TH" },
  { code: "es", label: "Spanish (Español)", badge: "ES" },
  { code: "fr", label: "French (Français)", badge: "FR" },
  { code: "de", label: "German (Deutsch)", badge: "DE" },
];

export interface ArtworkStyleOption {
  id: ArtworkStyleMode;
  shortLabel: string;
  name: string;
  desc: string;
}

/**
 * Shared artwork showcase presets reused identically across Lyrics Visuals Bar and Settings.
 */
export const ARTWORK_STYLE_OPTIONS: readonly ArtworkStyleOption[] = [
  { id: "standard", shortLabel: "Rounded", name: "Classic Rounded", desc: "Clean Apple Music cover" },
  { id: "cover_flow", shortLabel: "Cover Flow", name: "3D Cover Flow", desc: "3D tilted queue carousel" },
  { id: "orbit_carousel", shortLabel: "Orbit 3D", name: "3D Orbit Carousel", desc: "Circular 3D orbiting albums" },
  { id: "vinyl", shortLabel: "Vinyl", name: "Spinning Vinyl", desc: "Rotating record disc" },
  { id: "vinyl_sleeve", shortLabel: "Sleeve", name: "Vinyl Sleeve", desc: "Jacket with peeking LP" },
  { id: "cd_disc", shortLabel: "CD Disc", name: "CD Disc", desc: "Holographic spinning CD" },
  { id: "floating_3d", shortLabel: "3D Float", name: "3D Float Card", desc: "Perspective glass tilt" },
  { id: "glass_prism", shortLabel: "Liquid Glass", name: "Liquid Glass", desc: "Frosted prism depth frame" },
  { id: "polaroid_frame", shortLabel: "Polaroid", name: "Polaroid Print", desc: "Gallery instant photo frame" },
  { id: "cassette_deck", shortLabel: "Cassette", name: "Retro Cassette", desc: "Dual spinning tape reels" },
  { id: "cinema_focus", shortLabel: "Cinema", name: "Cinema Focus", desc: "Centered wide lyrics" },
];

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  Cast,
  Check,
  Image as ImageIcon,
  Keyboard,
  Languages,
  type LucideIcon,
  Palette,
  RotateCcw,
  Search,
  ShieldCheck,
  Sliders,
  Trash2,
  Upload,
  User,
  X,
} from "lucide-react";
import {
  DEFAULT_CONFIG,
  TRANSLATE_LANGUAGES,
  type AccountInfo,
  type AppConfig,
  type ArtworkStyleMode,
  type AudioOutputDevice,
  type LyricsStyleMode,
  type ShortcutSettings,
  type ThemeMode,
  type ThemePalette,
  type UiStyleMode,
  type VibrancyMode,
  type VisualizerStyleMode,
} from "../types/ipc";
import {
  formatAcceleratorLabel,
  formatKeyEventToAccelerator,
  isSafeGlobalAccelerator,
} from "../shortcuts";
import { applyAudioOutputDevice, listAudioOutputDevices } from "../ytm-bridge";
import { useDialogA11y } from "../hooks/useDialogA11y";

type SettingsTab =
  | "general"
  | "appearance"
  | "lyrics"
  | "shortcuts"
  | "accounts";

interface SettingsModalProps {
  config: AppConfig;
  palette: ThemePalette;
  customBgUrl: string | null;
  saveStatus: "idle" | "saving" | "saved" | "error";
  saveError: string | null;
  onRetrySave: () => void;
  onConfigChange: (next: AppConfig) => void;
  onCustomBgChange: (url: string | null) => void;
  onOpenDevices: () => void;
  onClose: () => void;
}

const THEME_CARDS: Array<{
  id: ThemeMode;
  name: string;
  desc: string;
  previewBg: string;
  accent: string;
}> = [
  {
    id: "dynamic_background",
    name: "Dynamic Background",
    desc: "Album art dominant color mesh across the app.",
    previewBg:
      "radial-gradient(circle at 25% 25%, rgba(244,63,94,0.6), transparent 60%), radial-gradient(circle at 80% 70%, rgba(56,189,248,0.45), transparent 60%), #12121a",
    accent: "#f43f5e",
  },
  {
    id: "glassy_blur",
    name: "Glassy Blur",
    desc: "Translucent smoked glass over Windows Mica / Acrylic.",
    previewBg:
      "linear-gradient(135deg, rgba(255,255,255,0.16), rgba(16,16,24,0.78))",
    accent: "#a78bfa",
  },
  {
    id: "fluent",
    name: "Windows Fluent",
    desc: "Clean Windows 11 Fluent dark surfaces & crisp borders.",
    previewBg: "linear-gradient(160deg, #2b2b30, #18181b)",
    accent: "#60a5fa",
  },
  {
    id: "apple_music",
    name: "Apple Music",
    desc: "Rich crimson liquid glow with deep glass bars.",
    previewBg:
      "radial-gradient(circle at 20% 25%, rgba(250,35,59,0.6), transparent 60%), linear-gradient(160deg, #211018, #0e0c10)",
    accent: "#fa233b",
  },
  {
    id: "oled_dark",
    name: "OLED Midnight",
    desc: "True #000000 pitch-black minimal zero-glare look.",
    previewBg: "linear-gradient(160deg, #09090b, #000000)",
    accent: "#ffffff",
  },
  {
    id: "nord_frost",
    name: "Nord Frost",
    desc: "Calm Arctic slate blue with frost cyan highlights.",
    previewBg:
      "radial-gradient(circle at 25% 25%, rgba(136,192,208,0.4), transparent 60%), linear-gradient(160deg, #2e3440, #1e222a)",
    accent: "#88c0d0",
  },
  {
    id: "cyber_neon",
    name: "Cyber Neon",
    desc: "Deep indigo night with magenta & cyan neon accents.",
    previewBg:
      "radial-gradient(circle at 20% 25%, rgba(236,72,153,0.58), transparent 58%), radial-gradient(circle at 80% 70%, rgba(34,211,238,0.45), transparent 58%), #0b0718",
    accent: "#22d3ee",
  },
  {
    id: "sakura_lofi",
    name: "Sakura Lo-Fi",
    desc: "Warm twilight plum with cherry blossom rose glow.",
    previewBg:
      "radial-gradient(circle at 25% 25%, rgba(249,168,212,0.5), transparent 60%), radial-gradient(circle at 80% 75%, rgba(251,191,36,0.35), transparent 60%), #1f1421",
    accent: "#f9a8d4",
  },
  {
    id: "emerald_studio",
    name: "Emerald Studio",
    desc: "Deep forest obsidian with studio emerald-mint glow.",
    previewBg:
      "radial-gradient(circle at 25% 25%, rgba(16,185,129,0.55), transparent 60%), linear-gradient(160deg, #0b1915, #070d0c)",
    accent: "#10b981",
  },
  {
    id: "sunset_vapor",
    name: "Sunset Vapor",
    desc: "Warm twilight peach & magenta synthwave horizon.",
    previewBg:
      "radial-gradient(circle at 22% 25%, rgba(251,146,60,0.58), transparent 60%), radial-gradient(circle at 82% 72%, rgba(192,38,211,0.5), transparent 60%), #241123",
    accent: "#fb923c",
  },
  {
    id: "midnight_ocean",
    name: "Midnight Ocean",
    desc: "Deep sapphire abyss with bioluminescent sky highlights.",
    previewBg:
      "radial-gradient(circle at 22% 22%, rgba(56,189,248,0.52), transparent 60%), linear-gradient(165deg, #0b1628, #050a14)",
    accent: "#38bdf8",
  },
  {
    id: "crimson_vinyl",
    name: "Crimson Vinyl",
    desc: "Warm analog walnut-noir with vintage ruby-amber warmth.",
    previewBg:
      "radial-gradient(circle at 22% 25%, rgba(220,38,38,0.52), transparent 60%), radial-gradient(circle at 80% 75%, rgba(245,158,11,0.42), transparent 60%), #1d1210",
    accent: "#f59e0b",
  },
];

const VISUALIZER_STYLES: Array<{
  id: VisualizerStyleMode;
  name: string;
  desc: string;
}> = [
  { id: "aurora_bars", name: "Aurora Bars", desc: "Glowing spectrum bars + peak caps" },
  { id: "liquid_wave", name: "Liquid Wave", desc: "Layered silk sine ribbons" },
  { id: "radial_halo", name: "Orbital Halo", desc: "Circular pulse ring around artwork" },
  { id: "starfield_particles", name: "Cosmic Orbs", desc: "Floating bass-reactive light bokeh" },
  { id: "retro_led", name: "Retro LED", desc: "Classic hi-fi studio LED equalizer" },
  { id: "none", name: "Off", desc: "Disable live music visualizers" },
];

const ARTWORK_STYLES: Array<{
  id: ArtworkStyleMode;
  name: string;
  desc: string;
}> = [
  { id: "standard", name: "Classic Rounded", desc: "Clean Apple Music cover" },
  { id: "vinyl", name: "Spinning Vinyl", desc: "Rotating record disc" },
  { id: "cd_disc", name: "CD Disc", desc: "Holographic spinning CD" },
  { id: "floating_3d", name: "3D Float Card", desc: "Perspective glass tilt" },
  { id: "cinema_focus", name: "Cinema Focus", desc: "Centered wide lyrics" },
];

function ToggleRow({
  title,
  description,
  checked,
  onChange,
}: {
  title: string;
  description: string;
  checked: boolean;
  onChange: (value: boolean) => void;
}) {
  const titleId = useId();
  const descId = useId();
  return (
    <div className="flex items-center justify-between gap-4 rounded-xl border border-white/[0.09] bg-white/[0.055] px-4 py-3.5 hover:bg-white/[0.08] transition-colors">
      <div>
        <div id={titleId} className="text-sm font-medium text-white">
          {title}
        </div>
        <div id={descId} className="mt-0.5 text-xs text-zinc-300">
          {description}
        </div>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-labelledby={titleId}
        aria-describedby={descId}
        onClick={() => onChange(!checked)}
        className={`relative h-6 w-11 shrink-0 rounded-full transition-colors cursor-pointer active:scale-[0.96] ${
          checked ? "bg-white" : "bg-white/20"
        }`}
      >
        <span
          aria-hidden="true"
          className={`absolute top-0.5 left-0.5 h-5 w-5 rounded-full shadow transition-transform ${
            checked
              ? "translate-x-5 bg-zinc-950"
              : "translate-x-0 bg-white/95"
          }`}
        />
      </button>
    </div>
  );
}

function ShortcutRow({
  field,
  label,
  description,
  value,
  isRecording,
  accentColor,
  onToggleRecord,
  onClear,
}: {
  field: keyof ShortcutSettings;
  label: string;
  description: string;
  value: string;
  isRecording: boolean;
  accentColor: string;
  onToggleRecord: (field: keyof ShortcutSettings, currentlyRecording: boolean) => void;
  onClear: (field: keyof ShortcutSettings) => void;
}) {
  return (
    <div className="flex flex-wrap sm:flex-nowrap items-center justify-between gap-3 sm:gap-4 rounded-xl border border-white/10 bg-white/[0.045] px-4 py-3">
      <div className="min-w-0 flex-1">
        <div className="text-sm font-medium text-white">{label}</div>
        <div className="text-xs text-zinc-300 mt-0.5">{description}</div>
      </div>
      <div className="flex items-center gap-1.5 shrink-0">
        <button
          type="button"
          aria-pressed={isRecording}
          aria-label={`Record shortcut for ${label}, currently ${formatAcceleratorLabel(value)}`}
          onClick={() => onToggleRecord(field, isRecording)}
          style={
            isRecording
              ? { borderColor: accentColor, backgroundColor: "rgba(255,255,255,0.16)" }
              : undefined
          }
          className={`min-w-[148px] rounded-lg border px-3 py-1.5 text-xs font-mono font-semibold transition-colors cursor-pointer active:scale-[0.97] ${
            isRecording
              ? "text-white animate-pulse"
              : "border-white/18 bg-black/45 text-zinc-100 hover:border-white/35"
          }`}
        >
          {isRecording ? "Press keys… (Esc)" : formatAcceleratorLabel(value)}
        </button>
        {value ? (
          <button
            type="button"
            title="Clear shortcut"
            aria-label={`Clear ${label} shortcut`}
            onClick={() => onClear(field)}
            className="flex h-8 w-8 items-center justify-center rounded-lg bg-white/[0.07] text-zinc-300 hover:bg-white/15 hover:text-white transition-colors cursor-pointer active:scale-[0.95]"
          >
            <X aria-hidden="true" className="h-3.5 w-3.5" />
          </button>
        ) : null}
      </div>
    </div>
  );
}

/**
 * Preserves sharp custom wallpapers (lossless PNG/GIF when under 2.5 MB, otherwise crisp QHD 2560px
 * JPEG @ 0.94) so user photos never look soft or over-compressed while respecting the 6 MB cap.
 */
function compressImageFileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Failed to read image file"));
    reader.onload = () => {
      const rawUrl = String(reader.result ?? "");
      if (
        (file.type === "image/gif" ||
          file.type === "image/png" ||
          file.type === "image/webp") &&
        rawUrl.length < 3_500_000
      ) {
        resolve(rawUrl);
        return;
      }
      const img = new Image();
      img.onerror = () => reject(new Error("Invalid image file"));
      img.onload = () => {
        const maxDim = 2560;
        let { width, height } = img;
        if (width > maxDim || height > maxDim) {
          const scale = maxDim / Math.max(width, height);
          width = Math.round(width * scale);
          height = Math.round(height * scale);
        }
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          resolve(rawUrl);
          return;
        }
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = "high";
        ctx.drawImage(img, 0, 0, width, height);
        let result = canvas.toDataURL("image/jpeg", 0.94);
        // Ensure even huge high-detail images stay safely under the 12 MB storage cap
        if (result.length > 9_500_000) {
          result = canvas.toDataURL("image/jpeg", 0.82);
        }
        if (result.length > 9_500_000) {
          const smallCanvas = document.createElement("canvas");
          const scale = 1920 / Math.max(width, height);
          smallCanvas.width = Math.round(width * Math.min(1, scale));
          smallCanvas.height = Math.round(height * Math.min(1, scale));
          const sctx = smallCanvas.getContext("2d");
          if (sctx) {
            sctx.imageSmoothingEnabled = true;
            sctx.imageSmoothingQuality = "high";
            sctx.drawImage(img, 0, 0, smallCanvas.width, smallCanvas.height);
            result = smallCanvas.toDataURL("image/jpeg", 0.8);
          } else {
            result = canvas.toDataURL("image/jpeg", 0.68);
          }
        }
        resolve(result);
      };
      img.src = rawUrl;
    };
    reader.readAsDataURL(file);
  });
}

const GLOBAL_SHORTCUT_FIELDS = new Set<keyof ShortcutSettings>([
  "play_pause",
  "next_track",
  "previous_track",
  "toggle_lyrics",
]);

const IN_APP_SHORTCUT_ROWS: ReadonlyArray<
  readonly [keyof ShortcutSettings, string, string]
> = [
  [
    "app_play_pause",
    "Play / Pause",
    "Pause or resume music anywhere in K2YouTube Music",
  ],
  ["app_next_track", "Next Track", "Skip to the next song in queue"],
  ["app_previous_track", "Previous Track", "Return to the previous song"],
  ["app_seek_forward", "Seek Forward (+5s)", "Jump forward 5 seconds"],
  ["app_seek_backward", "Seek Backward (-5s)", "Rewind 5 seconds"],
  ["app_volume_up", "Volume Up (+5%)", "Increase playback volume"],
  ["app_volume_down", "Volume Down (-5%)", "Decrease playback volume"],
  ["app_toggle_mute", "Mute / Unmute", "Toggle audio mute instantly"],
  ["app_toggle_lyrics", "Toggle Lyrics", "Open or close full-screen lyrics"],
  ["app_open_settings", "Open Settings", "Open or close the Settings panel"],
];

const GLOBAL_SHORTCUT_ROWS: ReadonlyArray<
  readonly [keyof ShortcutSettings, string, string]
> = [
  ["play_pause", "Global Play / Pause", "Works even when minimized or in other apps"],
  ["next_track", "Global Next Track", "Skip song from anywhere in Windows"],
  ["previous_track", "Global Previous Track", "Previous song from anywhere in Windows"],
  ["toggle_lyrics", "Global Toggle Lyrics", "Show or hide synced lyrics globally"],
];

export function SettingsModal({
  config,
  palette,
  customBgUrl,
  saveStatus,
  saveError,
  onRetrySave,
  onConfigChange,
  onCustomBgChange,
  onOpenDevices,
  onClose,
}: SettingsModalProps) {
  const accentColor = palette.accent_color || "#f43f5e";
  const [activeTab, setActiveTab] = useState<SettingsTab>("appearance");
  const [searchQuery, setSearchQuery] = useState("");
  const [cssDraft, setCssDraft] = useState(config.appearance.custom_css);
  const [cssSaved, setCssSaved] = useState(false);
  const [photoUrlInput, setPhotoUrlInput] = useState("");
  const [photoStatus, setPhotoStatus] = useState<string | null>(null);
  const [recordingKey, setRecordingKey] = useState<
    keyof ShortcutSettings | null
  >(null);
  const [shortcutWarning, setShortcutWarning] = useState<string | null>(null);
  const [accountInfo, setAccountInfo] = useState<AccountInfo | null>(null);
  const [audioDevices, setAudioDevices] = useState<AudioOutputDevice[]>([]);
  const [clearingCache, setClearingCache] = useState(false);
  const [confirmClearCache, setConfirmClearCache] = useState(false);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const cssSavedTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (cssSavedTimerRef.current !== null) {
        window.clearTimeout(cssSavedTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    setCssDraft(config.appearance.custom_css);
  }, [config.appearance.custom_css]);

  useEffect(() => {
    void invoke<AccountInfo>("get_account_info")
      .then(setAccountInfo)
      .catch(() => {});
    void listAudioOutputDevices().then(setAudioDevices);
  }, []);

  const commitCssIfDirty = () => {
    if (cssDraft !== config.appearance.custom_css) {
      onConfigChange({
        ...config,
        appearance: {
          ...config.appearance,
          custom_css: cssDraft,
        },
      });
    }
  };

  const handleClose = () => {
    commitCssIfDirty();
    setConfirmClearCache(false);
    onClose();
  };

  const handleCloseRef = useRef(handleClose);
  handleCloseRef.current = handleClose;

  const handleEscapeFromDialog = useCallback(() => {
    handleCloseRef.current();
  }, []);

  // Accessible dialog focus management, Tab trapping, and Escape dismissal (skipped while recording a shortcut)
  useDialogA11y(dialogRef, handleEscapeFromDialog, Boolean(recordingKey), true);

  useEffect(() => {
    window.__K2YTM_RECORDING_SHORTCUT__ = Boolean(recordingKey);
    if (!recordingKey) return () => {
      window.__K2YTM_RECORDING_SHORTCUT__ = false;
    };
    const onKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      if (e.key === "Escape") {
        setRecordingKey(null);
        setShortcutWarning(null);
        return;
      }
      const combo = formatKeyEventToAccelerator(e);
      if (!combo) return;

      if (
        GLOBAL_SHORTCUT_FIELDS.has(recordingKey) &&
        !isSafeGlobalAccelerator(combo)
      ) {
        setShortcutWarning(
          `Global shortcuts require Ctrl / Alt / Shift or a Media / F-key so "${combo}" still works in other apps. Use In-App Shortcuts above for single keys like Space!`,
        );
        return;
      }

      setShortcutWarning(null);
      onConfigChange({
        ...config,
        shortcuts: {
          ...config.shortcuts,
          [recordingKey]: combo,
        },
      });
      setRecordingKey(null);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.__K2YTM_RECORDING_SHORTCUT__ = false;
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [recordingKey, config, onConfigChange]);

  const handlePhotoUpload = async (file: File) => {
    setPhotoStatus("Saving crisp photo...");
    try {
      const dataUrl = await compressImageFileToDataUrl(file);
      await invoke("save_custom_background", { imageSource: dataUrl });
      onCustomBgChange(dataUrl);
      onConfigChange({
        ...config,
        appearance: {
          ...config.appearance,
          custom_bg_enabled: true,
          custom_bg_blur: 0,
          custom_bg_opacity: Math.max(85, config.appearance.custom_bg_opacity),
          custom_bg_on_lyrics: true,
        },
      });
      setPhotoStatus("Custom photo applied (Clear 0px)!");
    } catch (err) {
      setPhotoStatus(
        typeof err === "string"
          ? err
          : err instanceof Error
            ? err.message
            : "Failed to save custom photo",
      );
    }
  };

  const handlePhotoUrlSave = async () => {
    const trimmed = photoUrlInput.trim();
    if (!trimmed.startsWith("https://")) {
      setPhotoStatus("Please enter a valid https:// image URL.");
      return;
    }
    try {
      await invoke("save_custom_background", { imageSource: trimmed });
      onCustomBgChange(trimmed);
      onConfigChange({
        ...config,
        appearance: {
          ...config.appearance,
          custom_bg_enabled: true,
          custom_bg_blur: 0,
          custom_bg_opacity: Math.max(85, config.appearance.custom_bg_opacity),
          custom_bg_on_lyrics: true,
        },
      });
      setPhotoUrlInput("");
      setPhotoStatus("Custom photo URL applied (Clear 0px)!");
    } catch (err) {
      setPhotoStatus(
        typeof err === "string"
          ? err
          : err instanceof Error
            ? err.message
            : "Failed to save photo URL",
      );
    }
  };

  const handleClearPhoto = async () => {
    try {
      await invoke("clear_custom_background");
      onCustomBgChange(null);
      onConfigChange({
        ...config,
        appearance: {
          ...config.appearance,
          custom_bg_enabled: false,
        },
      });
      setPhotoStatus("Custom photo removed.");
    } catch {
      // Ignore
    }
  };

  const tabs: Array<{
    id: SettingsTab;
    label: string;
    keywords: string;
    icon: LucideIcon;
  }> = [
    {
      id: "general",
      label: "General",
      keywords: "startup tray minimize close launch windows",
      icon: Sliders,
    },
    {
      id: "appearance",
      label: "Appearance & Themes",
      keywords:
        "theme photo wallpaper blur visualizer vinyl cd 3d glass mica acrylic css brightness",
      icon: Palette,
    },
    {
      id: "lyrics",
      label: "Lyrics & Translation",
      keywords: "lyrics font translate language khmer vietnamese karaoke neon",
      icon: Languages,
    },
    {
      id: "shortcuts",
      label: "Audio & Shortcuts",
      keywords:
        "audio speaker headphone bluetooth device tv cast hotkey shortcut space pause play mute volume seek next previous",
      icon: Keyboard,
    },
    {
      id: "accounts",
      label: "Account & Storage",
      keywords: "account cookie cache session google sign out data",
      icon: User,
    },
  ];

  const trimmedSearch = searchQuery.trim().toLowerCase();
  const visibleTabs = trimmedSearch
    ? tabs.filter(
        (t) =>
          t.label.toLowerCase().includes(trimmedSearch) ||
          t.keywords.includes(trimmedSearch),
      )
    : tabs;

  const filteredThemes = trimmedSearch
    ? THEME_CARDS.filter(
        (c) =>
          c.name.toLowerCase().includes(trimmedSearch) ||
          c.desc.toLowerCase().includes(trimmedSearch),
      )
    : THEME_CARDS;
  const themesToRender =
    filteredThemes.length > 0 ? filteredThemes : THEME_CARDS;

  return (
    <div
      ref={dialogRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-labelledby="k2-settings-title"
      className="k2-glass-surface pointer-events-auto fixed inset-0 z-50 flex overflow-hidden bg-black/55 backdrop-blur-2xl text-zinc-100 select-none"
    >
      {/* Full-bleed responsive Settings Shell (adapts cleanly down to 640px minWidth) */}
      <div className="mx-auto flex h-full w-full max-w-[1260px] flex-col md:flex-row overflow-hidden">
        {/* Navigation Rail / Compact Top Strip on narrow viewports */}
        <aside className="w-full md:w-[236px] lg:w-[248px] shrink-0 border-b md:border-b-0 md:border-r border-white/[0.08] bg-black/22 px-4 py-3.5 md:py-6 flex flex-col">
          <div className="flex items-center justify-between px-1.5 md:px-2 mb-3 md:mb-4">
            <h1
              id="k2-settings-title"
              className="text-xl md:text-2xl font-bold tracking-tight text-white"
            >
              Settings
            </h1>
            <button
              type="button"
              onClick={handleClose}
              title="Back to Music (Esc)"
              aria-label="Close Settings"
              className="flex h-8 w-8 items-center justify-center rounded-full bg-white/[0.1] text-white/85 hover:bg-white/20 hover:text-white transition-colors cursor-pointer active:scale-[0.95]"
            >
              <X aria-hidden="true" className="h-4 w-4" />
            </button>
          </div>

          {/* Search Settings input */}
          <div className="relative mb-3 md:mb-4">
            <label htmlFor="k2-settings-search" className="sr-only">
              Search settings
            </label>
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-white/60"
            />
            <input
              id="k2-settings-search"
              type="search"
              value={searchQuery}
              onChange={(e) => {
                const q = e.target.value;
                setSearchQuery(q);
                const lower = q.trim().toLowerCase();
                if (lower) {
                  const firstMatch = tabs.find(
                    (t) =>
                      t.label.toLowerCase().includes(lower) ||
                      t.keywords.includes(lower),
                  );
                  if (firstMatch) setActiveTab(firstMatch.id);
                }
              }}
              placeholder="Search settings…"
              className="w-full rounded-xl border border-white/12 bg-white/[0.08] py-2 pr-3 pl-8 text-xs text-white placeholder:text-white/60 focus:border-white/40 focus:bg-white/[0.12] focus:outline-none"
            />
          </div>

          <nav
            role="tablist"
            aria-label="Settings sections"
            onKeyDown={(e) => {
              const list = visibleTabs.length > 0 ? visibleTabs : tabs;
              if (list.length === 0) return;
              const idx = list.findIndex((t) => t.id === activeTab);
              let nextIdx = -1;
              if (e.key === "ArrowDown" || e.key === "ArrowRight") {
                nextIdx = (idx + 1) % list.length;
              } else if (e.key === "ArrowUp" || e.key === "ArrowLeft") {
                nextIdx = (idx - 1 + list.length) % list.length;
              }
              const nextTab = list[nextIdx];
              if (nextIdx >= 0 && nextTab) {
                e.preventDefault();
                setActiveTab(nextTab.id);
                dialogRef.current
                  ?.querySelector<HTMLButtonElement>(`#k2-tab-${nextTab.id}`)
                  ?.focus();
              }
            }}
            className="flex md:flex-col gap-1 overflow-x-auto md:overflow-x-visible md:flex-1 md:overflow-y-auto pulse-settings-scroll pb-1 md:pb-0"
          >
            {(visibleTabs.length > 0 ? visibleTabs : tabs).map((tab) => {
              const Icon = tab.icon;
              const selected = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  id={`k2-tab-${tab.id}`}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  aria-controls="k2-settings-tabpanel"
                  onClick={() => setActiveTab(tab.id)}
                  className={`flex shrink-0 md:shrink items-center gap-2 md:gap-2.5 rounded-xl px-3 py-2 md:py-2.5 text-left text-xs md:text-sm font-medium transition-colors cursor-pointer active:scale-[0.98] ${
                    selected
                      ? "bg-white/18 text-white shadow-sm"
                      : "text-white/75 hover:bg-white/[0.08] hover:text-white"
                  }`}
                >
                  <Icon aria-hidden="true" className="h-4 w-4 shrink-0" />
                  <span className="truncate">{tab.label}</span>
                </button>
              );
            })}
          </nav>

          <div className="hidden md:block pt-3 border-t border-white/[0.08] px-2 space-y-1">
            <div className="flex items-center justify-between text-xs font-semibold text-white/90">
              <span>K2YouTube Music</span>
              <span className="text-[11px] font-normal text-zinc-300">
                v0.2.6
              </span>
            </div>
            <div className="flex items-center justify-between text-[11px] text-zinc-300">
              <span>Developed by Kun</span>
              <span>Esc</span>
            </div>
          </div>
        </aside>

        {/* Right Scrollable Settings Canvas */}
        <section
          id="k2-settings-tabpanel"
          role="tabpanel"
          aria-labelledby={`k2-tab-${activeTab}`}
          className="flex-1 flex flex-col min-w-0 min-h-0"
        >
          <header className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] px-4 sm:px-6 md:px-8 py-4 md:py-5">
            <div>
              <h2 className="text-base md:text-lg font-semibold text-white">
                {tabs.find((t) => t.id === activeTab)?.label}
              </h2>
              <p className="text-xs text-zinc-300 mt-0.5">
                Changes apply live to YouTube Music without reloading.
              </p>
            </div>
            <div className="flex items-center gap-2.5">
              <div role="status" aria-live="polite">
                {saveStatus === "saving" ? (
                  <span className="rounded-full bg-white/12 px-3 py-1 text-[11px] font-medium text-white/90">
                    Saving…
                  </span>
                ) : saveStatus === "saved" ? (
                  <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/20 border border-emerald-400/35 px-3 py-1 text-[11px] font-semibold text-emerald-200">
                    <Check aria-hidden="true" className="h-3 w-3" />
                    Saved
                  </span>
                ) : saveStatus === "error" ? (
                  <button
                    type="button"
                    onClick={onRetrySave}
                    title={saveError ?? "Click to retry saving settings"}
                    className="inline-flex items-center gap-1.5 rounded-full bg-rose-500/25 border border-rose-400/45 px-3 py-1 text-[11px] font-semibold text-rose-100 hover:bg-rose-500/35 transition-colors cursor-pointer"
                  >
                    <span>Save error — Retry</span>
                  </button>
                ) : null}
              </div>
              <button
                type="button"
                onClick={handleClose}
                className="rounded-full bg-white/14 px-4 py-1.5 text-xs font-semibold text-white hover:bg-white/24 transition-colors cursor-pointer active:scale-[0.97]"
              >
                Done
              </button>
            </div>
          </header>

          <div className="pulse-settings-scroll flex-1 overflow-y-auto px-4 sm:px-6 md:px-8 py-5 md:py-6 space-y-6">
            {/* TAB 1: GENERAL */}
            {activeTab === "general" && (
              <div className="space-y-3">
                <ToggleRow
                  title="Launch on Windows startup"
                  description="Automatically start K2YouTube Music when you sign into Windows."
                  checked={config.general.launch_on_startup}
                  onChange={(value) =>
                    onConfigChange({
                      ...config,
                      general: { ...config.general, launch_on_startup: value },
                    })
                  }
                />
                <ToggleRow
                  title="Start minimized to tray"
                  description="Launch silently in the Windows System Tray without opening the window."
                  checked={config.general.start_minimized_to_tray}
                  onChange={(value) =>
                    onConfigChange({
                      ...config,
                      general: {
                        ...config.general,
                        start_minimized_to_tray: value,
                      },
                    })
                  }
                />
                <ToggleRow
                  title="Close to system tray"
                  description="Keep music playing in the background when clicking the Close button."
                  checked={config.general.close_to_tray}
                  onChange={(value) =>
                    onConfigChange({
                      ...config,
                      general: { ...config.general, close_to_tray: value },
                    })
                  }
                />
              </div>
            )}

            {/* TAB 2: THEMES, STYLES & CUSTOM PHOTO */}
            {activeTab === "appearance" && (
              <div className="space-y-5">
                {/* 12 Curated 16:9 Mini-App Theme Gallery Cards (ytm-rs style 00:14-00:22) */}
                <div>
                  <div className="flex items-center justify-between mb-3">
                    <div className="text-sm font-semibold text-white">
                      Themes ({THEME_CARDS.length} Curated Styles)
                    </div>
                    <span className="text-xs text-zinc-300">
                      Active:{" "}
                      {THEME_CARDS.find(
                        (c) => c.id === config.appearance.theme,
                      )?.name ?? "Dynamic Background"}
                    </span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3.5">
                    {themesToRender.map((card) => {
                      const active = config.appearance.theme === card.id;
                      return (
                        <button
                          key={card.id}
                          type="button"
                          aria-pressed={active}
                          onClick={() =>
                            onConfigChange({
                              ...config,
                              appearance: {
                                ...config.appearance,
                                theme: card.id,
                              },
                            })
                          }
                          className={`group text-left rounded-2xl border p-2.5 transition-all cursor-pointer active:scale-[0.985] ${
                            active
                              ? "border-white bg-white/14 ring-2 ring-white/55 shadow-lg"
                              : "border-white/10 bg-white/[0.05] hover:border-white/28 hover:bg-white/[0.09]"
                          }`}
                        >
                          {/* 16:9 Realistic Mini-Player App Preview */}
                          <div
                            aria-hidden="true"
                            className="relative aspect-[16/9] w-full rounded-xl overflow-hidden border border-white/12 mb-2.5 flex flex-col justify-between p-2"
                            style={{ background: card.previewBg }}
                          >
                            {/* Mini Top Bar */}
                            <div className="flex items-center justify-between">
                              <div className="flex items-center gap-1">
                                <span
                                  className="h-2 w-2 rounded-full"
                                  style={{ backgroundColor: card.accent }}
                                />
                                <span className="h-1.5 w-10 rounded-full bg-white/40" />
                              </div>
                              <span className="h-2 w-12 rounded-full bg-white/18" />
                            </div>

                            {/* Mini Sidebar + Album Tiles */}
                            <div className="flex items-center gap-2 my-auto py-1">
                              <div className="w-7 flex flex-col gap-1 opacity-70">
                                <span className="h-1 w-full rounded bg-white/35" />
                                <span className="h-1 w-4/5 rounded bg-white/25" />
                                <span className="h-1 w-3/5 rounded bg-white/20" />
                              </div>
                              <div className="flex-1 grid grid-cols-4 gap-1.5">
                                <span className="aspect-square rounded bg-white/22" />
                                <span className="aspect-square rounded bg-white/16" />
                                <span className="aspect-square rounded bg-white/20" />
                                <span className="aspect-square rounded bg-white/14" />
                              </div>
                            </div>

                            {/* Mini Bottom Player Bar */}
                            <div className="flex items-center justify-between rounded-md bg-black/35 px-1.5 py-1">
                              <span className="h-1.5 w-8 rounded-full bg-white/35" />
                              <span
                                className="h-1.5 w-10 rounded-full"
                                style={{ backgroundColor: card.accent }}
                              />
                              <span className="h-1.5 w-4 rounded-full bg-white/25" />
                            </div>

                            {active ? (
                              <span className="absolute top-2 right-2 flex h-5 w-5 items-center justify-center rounded-full bg-white text-zinc-950 shadow">
                                <Check aria-hidden="true" className="h-3 w-3 stroke-[2.5]" />
                              </span>
                            ) : null}
                          </div>
                          <div className="px-0.5">
                            <div className="text-xs font-semibold text-white truncate">
                              {card.name}
                            </div>
                            <div className="mt-0.5 text-[11px] text-zinc-300 leading-snug line-clamp-1">
                              {card.desc}
                            </div>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Custom Background Photo Wallpaper */}
                <div className="rounded-xl border border-white/10 bg-white/[0.045] p-4 space-y-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5">
                      <ImageIcon
                        aria-hidden="true"
                        className="h-4 w-4 shrink-0"
                        style={{ color: accentColor }}
                      />
                      <div>
                        <div className="text-sm font-semibold text-white">
                          Custom Background Photo
                        </div>
                        <div className="text-xs text-zinc-300">
                          Choose any photo from your computer or paste an HTTPS
                          image URL.
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      <input
                        ref={fileInputRef}
                        type="file"
                        accept="image/*"
                        className="hidden"
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          if (file) {
                            void handlePhotoUpload(file);
                          }
                          e.target.value = "";
                        }}
                      />
                      <button
                        type="button"
                        onClick={() => fileInputRef.current?.click()}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-white px-3 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-zinc-200 transition-colors cursor-pointer active:scale-[0.97]"
                      >
                        <Upload aria-hidden="true" className="h-3.5 w-3.5" />
                        <span>Choose Photo…</span>
                      </button>
                      {customBgUrl ? (
                        <button
                          type="button"
                          aria-label="Remove custom background photo"
                          onClick={() => void handleClearPhoto()}
                          className="inline-flex items-center gap-1 rounded-lg bg-white/10 px-2.5 py-1.5 text-xs font-medium text-zinc-200 hover:bg-rose-500/30 hover:text-rose-200 transition-colors cursor-pointer active:scale-[0.97]"
                        >
                          <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
                          <span>Remove</span>
                        </button>
                      ) : null}
                    </div>
                  </div>

                  {/* URL Input */}
                  <div className="flex gap-2">
                    <label htmlFor="k2-photo-url" className="sr-only">
                      Custom photo HTTPS image URL
                    </label>
                    <input
                      id="k2-photo-url"
                      type="url"
                      value={photoUrlInput}
                      onChange={(e) => setPhotoUrlInput(e.target.value)}
                      placeholder="Or paste https://… image URL"
                      className="flex-1 rounded-lg border border-white/14 bg-black/45 px-3 py-1.5 text-xs text-zinc-100 placeholder:text-zinc-400 focus:border-white/50 focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => void handlePhotoUrlSave()}
                      className="rounded-lg bg-white/12 px-3 py-1.5 text-xs font-medium text-zinc-100 hover:bg-white/22 transition-colors cursor-pointer active:scale-[0.97]"
                    >
                      Use URL
                    </button>
                  </div>

                  {photoStatus ? (
                    <p
                      role="status"
                      aria-live="polite"
                      className="text-xs text-zinc-200"
                    >
                      {photoStatus}
                    </p>
                  ) : null}

                  {customBgUrl ? (
                    <div className="space-y-3 pt-1">
                      {/* Quick 1-click Photo Style Presets */}
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-[11px] font-medium text-zinc-300 mr-1">
                          Style Preset:
                        </span>
                        {(
                          [
                            { label: "Clear (Sharp 0px)", blur: 0, opacity: 90 },
                            { label: "Frosted Glass", blur: 18, opacity: 82 },
                            { label: "Ambient Blur (ytm-rs)", blur: 58, opacity: 76 },
                          ] as const
                        ).map((preset) => {
                          const active =
                            config.appearance.custom_bg_blur === preset.blur;
                          return (
                            <button
                              key={preset.label}
                              type="button"
                              aria-pressed={active}
                              onClick={() =>
                                onConfigChange({
                                  ...config,
                                  appearance: {
                                    ...config.appearance,
                                    custom_bg_enabled: true,
                                    custom_bg_blur: preset.blur,
                                    custom_bg_opacity: preset.opacity,
                                  },
                                })
                              }
                              className={`rounded-lg px-2.5 py-1 text-xs font-semibold transition-colors cursor-pointer active:scale-[0.97] ${
                                active
                                  ? "bg-white text-zinc-950 shadow-sm"
                                  : "bg-white/10 text-zinc-200 hover:bg-white/18"
                              }`}
                            >
                              {preset.label}
                            </button>
                          );
                        })}
                      </div>

                      <div className="flex items-center gap-4">
                        <div className="h-16 w-28 shrink-0 overflow-hidden rounded-lg border border-white/15 bg-black">
                          <img
                            src={customBgUrl}
                            alt="Custom wallpaper preview"
                            className="h-full w-full object-cover"
                            style={{
                              filter:
                                config.appearance.custom_bg_blur > 0
                                  ? `blur(${Math.min(10, config.appearance.custom_bg_blur / 5)}px)`
                                  : "none",
                              opacity: Math.max(
                                0.3,
                                config.appearance.custom_bg_opacity / 100,
                              ),
                            }}
                          />
                        </div>
                        <div className="flex-1 space-y-2">
                          <div className="flex items-center justify-between gap-2 text-xs">
                            <label
                              htmlFor="k2-photo-opacity"
                              className="text-zinc-200 tabular-nums"
                            >
                              Photo Opacity ({config.appearance.custom_bg_opacity}%)
                            </label>
                            <input
                              id="k2-photo-opacity"
                              type="range"
                              min={15}
                              max={100}
                              value={config.appearance.custom_bg_opacity}
                              onChange={(e) =>
                                onConfigChange({
                                  ...config,
                                  appearance: {
                                    ...config.appearance,
                                    custom_bg_opacity: Number(e.target.value),
                                  },
                                })
                              }
                              style={{ accentColor }}
                              className="w-36 sm:w-40 cursor-pointer"
                            />
                          </div>
                          <div className="flex items-center justify-between gap-2 text-xs">
                            <label
                              htmlFor="k2-photo-blur"
                              className="text-zinc-200 tabular-nums"
                            >
                              Photo Blur ({config.appearance.custom_bg_blur}px)
                            </label>
                            <input
                              id="k2-photo-blur"
                              type="range"
                              min={0}
                              max={80}
                              value={config.appearance.custom_bg_blur}
                              onChange={(e) =>
                                onConfigChange({
                                  ...config,
                                  appearance: {
                                    ...config.appearance,
                                    custom_bg_blur: Number(e.target.value),
                                  },
                                })
                              }
                              style={{ accentColor }}
                              className="w-36 sm:w-40 cursor-pointer"
                            />
                          </div>
                        </div>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        <ToggleRow
                          title="Enable custom photo"
                          description="Show your photo behind YouTube Music."
                          checked={config.appearance.custom_bg_enabled}
                          onChange={(value) =>
                            onConfigChange({
                              ...config,
                              appearance: {
                                ...config.appearance,
                                custom_bg_enabled: value,
                              },
                            })
                          }
                        />
                        <ToggleRow
                          title="Use on Lyrics overlay"
                          description="Display your custom photo behind synced lyrics."
                          checked={config.appearance.custom_bg_on_lyrics}
                          onChange={(value) =>
                            onConfigChange({
                              ...config,
                              appearance: {
                                ...config.appearance,
                                custom_bg_on_lyrics: value,
                              },
                            })
                          }
                        />
                      </div>
                    </div>
                  ) : null}
                </div>

                {/* Music Visual Styles (Visualizers, Artwork Showcase & Beat Pulse) */}
                <div className="rounded-xl border border-white/10 bg-white/[0.045] p-4 space-y-4">
                  <div>
                    <div className="text-sm font-semibold text-white">
                      Music Visualizer Style (60 FPS)
                    </div>
                    <div className="text-xs text-zinc-300 mt-0.5 mb-3">
                      Live audio-reactive canvas visuals in Now Playing, Lyrics,
                      and Player Bar.
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                      {VISUALIZER_STYLES.map((vis) => {
                        const active =
                          config.appearance.visualizer_style === vis.id;
                        return (
                          <button
                            key={vis.id}
                            type="button"
                            aria-pressed={active}
                            onClick={() =>
                              onConfigChange({
                                ...config,
                                appearance: {
                                  ...config.appearance,
                                  visualizer_style: vis.id,
                                },
                              })
                            }
                            style={
                              active
                                ? {
                                    borderColor: accentColor,
                                    backgroundColor: "rgba(255, 255, 255, 0.14)",
                                  }
                                : undefined
                            }
                            className={`rounded-xl border p-2.5 text-left transition-colors cursor-pointer active:scale-[0.98] ${
                              active
                                ? "text-white ring-1 ring-white/40"
                                : "border-white/10 bg-white/[0.04] text-zinc-200 hover:bg-white/[0.09]"
                            }`}
                          >
                            <div className="text-xs font-semibold">
                              {vis.name}
                            </div>
                            <div className="mt-0.5 text-[11px] text-zinc-300 leading-snug">
                              {vis.desc}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div>
                    <div className="text-sm font-semibold text-white">
                      Now Playing Artwork Showcase
                    </div>
                    <div className="text-xs text-zinc-300 mt-0.5 mb-3">
                      Choose how album artwork animates inside Full-Screen
                      Lyrics.
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                      {ARTWORK_STYLES.map((art) => {
                        const active =
                          config.appearance.artwork_style === art.id;
                        return (
                          <button
                            key={art.id}
                            type="button"
                            aria-pressed={active}
                            onClick={() =>
                              onConfigChange({
                                ...config,
                                appearance: {
                                  ...config.appearance,
                                  artwork_style: art.id,
                                },
                              })
                            }
                            style={
                              active
                                ? {
                                    borderColor: accentColor,
                                    backgroundColor: "rgba(255, 255, 255, 0.14)",
                                  }
                                : undefined
                            }
                            className={`rounded-xl border p-2.5 text-left transition-colors cursor-pointer active:scale-[0.98] ${
                              active
                                ? "text-white ring-1 ring-white/40"
                                : "border-white/10 bg-white/[0.04] text-zinc-200 hover:bg-white/[0.09]"
                            }`}
                          >
                            <div className="text-xs font-semibold">
                              {art.name}
                            </div>
                            <div className="mt-0.5 text-[11px] text-zinc-300 leading-snug">
                              {art.desc}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <ToggleRow
                      title="Player bar visualizer ribbon"
                      description="Subtle animated spectrum along YouTube Music's bottom bar."
                      checked={config.appearance.player_bar_visualizer}
                      onChange={(value) =>
                        onConfigChange({
                          ...config,
                          appearance: {
                            ...config.appearance,
                            player_bar_visualizer: value,
                          },
                        })
                      }
                    />
                    <ToggleRow
                      title="Beat pulse glow aura"
                      description="Softly pulses luminous accent glow behind album art."
                      checked={config.appearance.beat_pulse}
                      onChange={(value) =>
                        onConfigChange({
                          ...config,
                          appearance: {
                            ...config.appearance,
                            beat_pulse: value,
                          },
                        })
                      }
                    />
                  </div>
                </div>

                {/* UI Surface Style & Windows Backdrop */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="rounded-xl border border-white/10 bg-white/[0.045] p-4">
                    <div className="text-sm font-medium text-white">
                      UI Corner Style
                    </div>
                    <div className="text-xs text-zinc-300 mt-0.5 mb-3">
                      Controls card, thumbnail, and chip roundness.
                    </div>
                    <div className="flex gap-1.5">
                      {(["sharp", "rounded", "pill"] as UiStyleMode[]).map(
                        (st) => {
                          const active = config.appearance.ui_style === st;
                          return (
                            <button
                              key={st}
                              type="button"
                              aria-pressed={active}
                              onClick={() =>
                                onConfigChange({
                                  ...config,
                                  appearance: {
                                    ...config.appearance,
                                    ui_style: st,
                                  },
                                })
                              }
                              className={`flex-1 rounded-lg py-1.5 text-xs capitalize transition-colors cursor-pointer active:scale-[0.97] ${
                                active
                                  ? "bg-white font-semibold text-zinc-950 shadow-sm"
                                  : "bg-white/10 font-medium text-zinc-200 hover:bg-white/18"
                              }`}
                            >
                              {st}
                            </button>
                          );
                        },
                      )}
                    </div>
                  </div>

                  <div className="rounded-xl border border-white/10 bg-white/[0.045] p-4">
                    <div className="text-sm font-medium text-white">
                      Windows Backdrop
                    </div>
                    <div className="text-xs text-zinc-300 mt-0.5 mb-3">
                      Native DWM glass via window-vibrancy.
                    </div>
                    <div className="flex gap-1.5">
                      {(["mica", "acrylic", "none"] as VibrancyMode[]).map(
                        (v) => {
                          const active =
                            config.appearance.vibrancy_effect === v;
                          return (
                            <button
                              key={v}
                              type="button"
                              aria-pressed={active}
                              onClick={() =>
                                onConfigChange({
                                  ...config,
                                  appearance: {
                                    ...config.appearance,
                                    vibrancy_effect: v,
                                  },
                                })
                              }
                              className={`flex-1 rounded-lg py-1.5 text-xs capitalize transition-colors cursor-pointer active:scale-[0.97] ${
                                active
                                  ? "bg-white font-semibold text-zinc-950 shadow-sm"
                                  : "bg-white/10 font-medium text-zinc-200 hover:bg-white/18"
                              }`}
                            >
                              {v}
                            </button>
                          );
                        },
                      )}
                    </div>
                  </div>
                </div>

                {/* Blur Intensity & Background Brightness Sliders */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="rounded-xl border border-white/10 bg-white/[0.045] p-4">
                    <div className="flex items-center justify-between mb-2">
                      <label
                        htmlFor="k2-blur-intensity"
                        className="text-sm font-medium text-white"
                      >
                        Glass Blur Intensity
                      </label>
                      <span className="text-xs font-semibold tabular-nums text-white">
                        {config.appearance.blur_intensity}%
                      </span>
                    </div>
                    <input
                      id="k2-blur-intensity"
                      type="range"
                      min={0}
                      max={100}
                      value={config.appearance.blur_intensity}
                      onChange={(e) =>
                        onConfigChange({
                          ...config,
                          appearance: {
                            ...config.appearance,
                            blur_intensity: Number(e.target.value),
                          },
                        })
                      }
                      style={{ accentColor }}
                      className="w-full cursor-pointer"
                    />
                  </div>

                  <div className="rounded-xl border border-white/10 bg-white/[0.045] p-4">
                    <div className="flex items-center justify-between mb-2">
                      <label
                        htmlFor="k2-bg-brightness"
                        className="text-sm font-medium text-white"
                      >
                        Background Brightness
                      </label>
                      <span className="text-xs font-semibold tabular-nums text-white">
                        {config.appearance.bg_brightness}%
                      </span>
                    </div>
                    <input
                      id="k2-bg-brightness"
                      type="range"
                      min={20}
                      max={100}
                      value={config.appearance.bg_brightness}
                      onChange={(e) =>
                        onConfigChange({
                          ...config,
                          appearance: {
                            ...config.appearance,
                            bg_brightness: Number(e.target.value),
                          },
                        })
                      }
                      style={{ accentColor }}
                      className="w-full cursor-pointer"
                    />
                  </div>
                </div>

                {/* Custom CSS Editor */}
                <div className="rounded-xl border border-white/10 bg-white/[0.045] p-4">
                  <div className="flex items-center justify-between mb-2">
                    <div>
                      <label
                        htmlFor="k2-custom-css"
                        className="text-sm font-medium text-white"
                      >
                        Custom CSS
                      </label>
                      <div
                        id="k2-custom-css-desc"
                        className="text-xs text-zinc-300"
                      >
                        Injected live into YouTube Music without reloading.
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        onConfigChange({
                          ...config,
                          appearance: {
                            ...config.appearance,
                            custom_css: cssDraft,
                          },
                        });
                        setCssSaved(true);
                        if (cssSavedTimerRef.current !== null) {
                          window.clearTimeout(cssSavedTimerRef.current);
                        }
                        cssSavedTimerRef.current = window.setTimeout(() => {
                          cssSavedTimerRef.current = null;
                          setCssSaved(false);
                        }, 1800);
                      }}
                      className="rounded-lg bg-white px-3 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-zinc-200 transition-colors cursor-pointer active:scale-[0.97]"
                    >
                      {cssSaved ? "Applied!" : "Apply CSS"}
                    </button>
                  </div>
                  <textarea
                    id="k2-custom-css"
                    aria-describedby="k2-custom-css-desc"
                    rows={4}
                    value={cssDraft}
                    onChange={(e) => setCssDraft(e.target.value)}
                    onBlur={commitCssIfDirty}
                    placeholder="/* Example: ytmusic-player-bar { border-top-color: rgba(255,255,255,0.2); } */"
                    spellCheck={false}
                    className="w-full rounded-lg border border-white/14 bg-black/45 p-3 font-mono text-xs text-zinc-100 placeholder:text-zinc-400 focus:border-white/50 focus:outline-none"
                  />
                </div>
              </div>
            )}

            {/* TAB 3: LYRICS & STYLE */}
            {activeTab === "lyrics" && (
              <div className="space-y-4">
                <div className="rounded-xl border border-white/10 bg-white/[0.045] p-4">
                  <div className="text-sm font-medium text-white">
                    Lyrics Visual Style
                  </div>
                  <div className="text-xs text-zinc-300 mt-0.5 mb-3">
                    Choose how active lyric lines animate as music plays.
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                    {(
                      [
                        ["apple_music", "Apple Music"],
                        ["karaoke_glow", "Karaoke Glow"],
                        ["neon_wave", "Cyber Neon"],
                        ["spotlight_focus", "Spotlight Focus"],
                        ["minimal", "Minimal Clean"],
                      ] as Array<[LyricsStyleMode, string]>
                    ).map(([id, label]) => {
                      const active = config.lyrics.style === id;
                      return (
                        <button
                          key={id}
                          type="button"
                          aria-pressed={active}
                          onClick={() =>
                            onConfigChange({
                              ...config,
                              lyrics: { ...config.lyrics, style: id },
                            })
                          }
                          className={`rounded-lg py-2 px-3 text-xs font-semibold transition-colors cursor-pointer active:scale-[0.97] ${
                            active
                              ? "bg-white text-zinc-950 shadow-sm"
                              : "bg-white/10 text-zinc-200 hover:bg-white/18"
                          }`}
                        >
                          {label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="rounded-xl border border-white/10 bg-white/[0.045] p-4">
                  <div className="flex items-center justify-between mb-2">
                    <div>
                      <label
                        htmlFor="k2-lyrics-font-size"
                        className="text-sm font-medium text-white"
                      >
                        Lyrics Font Size
                      </label>
                      <div
                        id="k2-lyrics-font-size-desc"
                        className="text-xs text-zinc-300"
                      >
                        Adjusts main lyric typography in Full-Screen and Split
                        view.
                      </div>
                    </div>
                    <span className="text-sm font-semibold tabular-nums text-white">
                      {config.lyrics.font_size}px
                    </span>
                  </div>
                  <input
                    id="k2-lyrics-font-size"
                    aria-describedby="k2-lyrics-font-size-desc"
                    type="range"
                    min={20}
                    max={44}
                    value={config.lyrics.font_size}
                    onChange={(e) =>
                      onConfigChange({
                        ...config,
                        lyrics: {
                          ...config.lyrics,
                          font_size: Number(e.target.value),
                        },
                      })
                    }
                    style={{ accentColor }}
                    className="w-full cursor-pointer"
                  />
                </div>

                <ToggleRow
                  title="Blur inactive lyric lines"
                  description="Softly blurs non-active lines for an Apple Music depth-of-field look."
                  checked={config.lyrics.blur_inactive_lines}
                  onChange={(value) =>
                    onConfigChange({
                      ...config,
                      lyrics: { ...config.lyrics, blur_inactive_lines: value },
                    })
                  }
                />

                <ToggleRow
                  title="Real-time lyrics translation"
                  description="Displays a cached translated subtitle directly beneath each lyric line."
                  checked={config.lyrics.translation_enabled}
                  onChange={(value) =>
                    onConfigChange({
                      ...config,
                      lyrics: { ...config.lyrics, translation_enabled: value },
                    })
                  }
                />

                <div className="flex flex-wrap sm:flex-nowrap items-center justify-between gap-4 rounded-xl border border-white/10 bg-white/[0.045] px-4 py-3.5">
                  <div>
                    <label
                      htmlFor="k2-translation-lang"
                      className="text-sm font-medium text-white"
                    >
                      Target Translation Language
                    </label>
                    <div className="text-xs text-zinc-300 mt-0.5">
                      Translations are cached locally in %APPDATA% per track.
                    </div>
                  </div>
                  <select
                    id="k2-translation-lang"
                    value={config.lyrics.target_language}
                    onChange={(e) =>
                      onConfigChange({
                        ...config,
                        lyrics: {
                          ...config.lyrics,
                          target_language: e.target.value,
                        },
                      })
                    }
                    className="rounded-lg border border-white/18 bg-zinc-900 px-3 py-2 text-sm text-white focus:border-white/50 focus:outline-none cursor-pointer"
                  >
                    {TRANSLATE_LANGUAGES.map((lang) => (
                      <option key={lang.code} value={lang.code}>
                        {lang.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            )}

            {/* TAB 4: AUDIO DEVICES & SHORTCUTS */}
            {activeTab === "shortcuts" && (
              <div className="space-y-4">
                {/* Audio Output & Connect Device */}
                <div className="rounded-xl border border-white/10 bg-white/[0.045] p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <label
                        htmlFor="k2-audio-output"
                        className="text-sm font-semibold text-white"
                      >
                        Audio Output &amp; Connected Devices
                      </label>
                      <div className="text-xs text-zinc-300 mt-0.5">
                        Switch Speakers / Bluetooth / Headphones or link a Smart
                        TV code.
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={onOpenDevices}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-white/14 px-3 py-1.5 text-xs font-semibold text-white hover:bg-white/24 transition-colors cursor-pointer active:scale-[0.97]"
                    >
                      <Cast aria-hidden="true" className="h-3.5 w-3.5" />
                      <span>Connect Device / TV…</span>
                    </button>
                  </div>

                  <select
                    id="k2-audio-output"
                    value={config.general.audio_output_device_id || "default"}
                    onChange={(e) => {
                      const nextId = e.target.value;
                      void applyAudioOutputDevice(nextId);
                      onConfigChange({
                        ...config,
                        general: {
                          ...config.general,
                          audio_output_device_id: nextId,
                        },
                      });
                    }}
                    className="w-full rounded-lg border border-white/18 bg-zinc-900 px-3 py-2 text-sm text-white focus:border-white/50 focus:outline-none cursor-pointer"
                  >
                    {audioDevices.map((d) => (
                      <option key={d.deviceId} value={d.deviceId}>
                        {d.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                  <div>
                    <div className="text-sm font-semibold text-white">
                      In-App Keyboard Shortcuts
                    </div>
                    <p className="text-xs text-zinc-300 mt-0.5">
                      Works anywhere inside K2YouTube Music (including Lyrics,
                      Titlebar &amp; Khmer/English keyboards). Automatically
                      ignored while typing in Search.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setRecordingKey(null);
                      setShortcutWarning(null);
                      onConfigChange({
                        ...config,
                        shortcuts: { ...DEFAULT_CONFIG.shortcuts },
                      });
                    }}
                    className="flex items-center gap-1.5 rounded-lg bg-white/10 px-3 py-1.5 text-xs font-medium text-zinc-100 hover:bg-white/18 cursor-pointer shrink-0 active:scale-[0.97]"
                  >
                    <RotateCcw aria-hidden="true" className="h-3.5 w-3.5" />
                    Reset Defaults
                  </button>
                </div>

                {shortcutWarning ? (
                  <div
                    role="alert"
                    className="rounded-xl border border-amber-400/40 bg-amber-500/18 px-3.5 py-2.5 text-xs text-amber-100"
                  >
                    {shortcutWarning}
                  </div>
                ) : null}

                <div className="space-y-2">
                  {IN_APP_SHORTCUT_ROWS.map(([field, label, desc]) => (
                    <ShortcutRow
                      key={field}
                      field={field}
                      label={label}
                      description={desc}
                      value={config.shortcuts[field]}
                      isRecording={recordingKey === field}
                      accentColor={accentColor}
                      onToggleRecord={(f, currentlyRecording) => {
                        setShortcutWarning(null);
                        setRecordingKey(currentlyRecording ? null : f);
                      }}
                      onClear={(f) =>
                        onConfigChange({
                          ...config,
                          shortcuts: {
                            ...config.shortcuts,
                            [f]: "",
                          },
                        })
                      }
                    />
                  ))}
                </div>

                <div className="pt-2">
                  <div className="text-sm font-semibold text-white">
                    Global Hotkeys (Background / System-Wide)
                  </div>
                  <p className="text-xs text-zinc-300 mt-0.5">
                    Works even when minimized to System Tray or using other
                    Windows apps (requires Ctrl / Alt / Shift or Media / F-key).
                  </p>
                </div>

                <div className="space-y-2">
                  {GLOBAL_SHORTCUT_ROWS.map(([field, label, desc]) => (
                    <ShortcutRow
                      key={field}
                      field={field}
                      label={label}
                      description={desc}
                      value={config.shortcuts[field]}
                      isRecording={recordingKey === field}
                      accentColor={accentColor}
                      onToggleRecord={(f, currentlyRecording) => {
                        setShortcutWarning(null);
                        setRecordingKey(currentlyRecording ? null : f);
                      }}
                      onClear={(f) =>
                        onConfigChange({
                          ...config,
                          shortcuts: {
                            ...config.shortcuts,
                            [f]: "",
                          },
                        })
                      }
                    />
                  ))}
                </div>
              </div>
            )}

            {/* TAB 5: ACCOUNTS, STORAGE & ABOUT */}
            {activeTab === "accounts" && (
              <div className="space-y-4">
                <div className="rounded-xl border border-white/12 bg-white/[0.06] p-4 flex items-center justify-between gap-4">
                  <div>
                    <div className="text-sm font-semibold text-white">
                      K2YouTube Music{" "}
                      <span className="ml-1.5 rounded-full bg-white/14 px-2 py-0.5 text-[11px] font-medium text-white/90">
                        v0.2.6
                      </span>
                    </div>
                    <p className="text-xs text-zinc-300 mt-1">
                      Developed by <strong className="text-white">Kun</strong>{" "}
                      &bull; Ultra-lightweight native YouTube Music client for
                      Windows (Tauri v2 + Rust + WebView2).
                    </p>
                  </div>
                </div>

                <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/12 p-4 flex items-start gap-3">
                  <ShieldCheck
                    aria-hidden="true"
                    className="h-5 w-5 text-emerald-300 shrink-0 mt-0.5"
                  />
                  <div>
                    <div className="text-sm font-semibold text-emerald-100">
                      Session &amp; Cookie Persistence Active
                    </div>
                    <p className="text-xs text-emerald-100/90 mt-1 leading-relaxed">
                      Your Google / YouTube Music sign-in cookies and
                      preferences persist locally inside WebView2&apos;s
                      isolated Windows profile directory.
                    </p>
                  </div>
                </div>

                {accountInfo ? (
                  <div className="rounded-xl border border-white/10 bg-white/[0.045] p-4 space-y-2.5 text-xs">
                    <div>
                      <span className="text-zinc-300 block">
                        Configuration Directory (%APPDATA%):
                      </span>
                      <code className="text-zinc-100 break-all">
                        {accountInfo.config_dir}
                      </code>
                    </div>
                    <div>
                      <span className="text-zinc-300 block">
                        WebView2 Session Profile (%LOCALAPPDATA%):
                      </span>
                      <code className="text-zinc-100 break-all">
                        {accountInfo.data_dir}
                      </code>
                    </div>
                  </div>
                ) : null}

                <div className="flex flex-wrap sm:flex-nowrap items-center justify-between gap-4 rounded-xl border border-rose-500/30 bg-rose-500/12 p-4">
                  <div>
                    <div className="text-sm font-medium text-rose-100">
                      Clear Cache &amp; Cookies
                    </div>
                    <div className="text-xs text-rose-100/85 mt-0.5">
                      Signs you out of YouTube Music and clears WebView2 cached
                      browsing data.
                    </div>
                  </div>
                  {confirmClearCache ? (
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        disabled={clearingCache}
                        onClick={() => setConfirmClearCache(false)}
                        className="rounded-lg bg-white/12 px-3 py-2 text-xs font-medium text-zinc-100 hover:bg-white/22 disabled:opacity-50 transition-colors cursor-pointer"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        disabled={clearingCache}
                        onClick={() => {
                          setClearingCache(true);
                          void invoke("clear_browsing_cache")
                            .then(() => {
                              setConfirmClearCache(false);
                              onClose();
                            })
                            .finally(() => setClearingCache(false));
                        }}
                        className="flex items-center gap-1.5 rounded-lg bg-rose-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-rose-500 disabled:opacity-50 transition-colors cursor-pointer active:scale-[0.97]"
                      >
                        <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
                        <span>
                          {clearingCache ? "Clearing…" : "Confirm Sign Out & Clear"}
                        </span>
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      disabled={clearingCache}
                      onClick={() => setConfirmClearCache(true)}
                      className="flex items-center gap-1.5 rounded-lg bg-rose-600/85 px-3.5 py-2 text-xs font-semibold text-white hover:bg-rose-600 disabled:opacity-50 transition-colors cursor-pointer shrink-0 active:scale-[0.97]"
                    >
                      <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
                      <span>Clear Cache…</span>
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}

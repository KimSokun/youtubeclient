import {
  type CSSProperties,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  Disc3,
  Languages,
  ListMusic,
  Maximize2,
  Minimize2,
  Minus,
  Music2,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Search,
  SkipBack,
  SkipForward,
  Sparkles,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import type {
  AppConfig,
  ArtworkStyleMode,
  LyricLine,
  LyricsDocument,
  OverlayPanel,
  PlaybackAction,
  PlaybackSnapshot,
  ThemePalette,
  VisualizerStyleMode,
} from "../types/ipc";
import {
  playYtmQueueItem,
  readYtmNativeLyrics,
  readYtmQueueItems,
  type YtmQueueItem,
} from "../ytm-bridge";
import { MusicVisualizer } from "./MusicVisualizer";

interface LyricsOverlayProps {
  mode: "lyrics_full" | "lyrics_split";
  playback: PlaybackSnapshot;
  getLivePositionMs: () => number;
  config: AppConfig;
  palette: ThemePalette;
  customBgUrl: string | null;
  onConfigChange: (next: AppConfig) => void;
  onModeChange: (next: OverlayPanel) => void;
}

const QUICK_VISUALIZERS: Array<{ id: VisualizerStyleMode; label: string }> = [
  { id: "none", label: "Off" },
  { id: "aurora_bars", label: "Aurora Bars" },
  { id: "liquid_wave", label: "Liquid Wave" },
  { id: "radial_halo", label: "Orbital Halo" },
  { id: "starfield_particles", label: "Cosmic Orbs" },
  { id: "retro_led", label: "Retro LED" },
];

const QUICK_ARTWORKS: Array<{ id: ArtworkStyleMode; label: string }> = [
  { id: "standard", label: "Rounded" },
  { id: "vinyl", label: "Vinyl" },
  { id: "cd_disc", label: "CD Disc" },
  { id: "floating_3d", label: "3D Float" },
  { id: "cinema_focus", label: "Cinema" },
];

function formatTime(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${min}:${sec.toString().padStart(2, "0")}`;
}

function sendPlayback(command: PlaybackAction): void {
  void invoke("control_playback", { command }).catch(() => {});
}

interface ActiveLineWordsProps {
  line: LyricLine;
  nextLineTimeMs: number | null;
  liveMs: number;
  durationMs: number;
  synced: boolean;
  styleMode: AppConfig["lyrics"]["style"];
  accentColor: string;
}

/**
 * Renders Apple Music / ytm-rs smooth left-to-right word illumination, Karaoke Glow,
 * Cyber Neon, Spotlight Focus, or Minimal Clean typography.
 */
function ActiveLineWords({
  line,
  nextLineTimeMs,
  liveMs,
  durationMs,
  synced,
  styleMode,
  accentColor,
}: ActiveLineWordsProps) {
  if (!synced || styleMode === "minimal" || styleMode === "spotlight_focus") {
    return (
      <span
        className="text-white"
        style={
          styleMode === "spotlight_focus"
            ? { textShadow: "0 0 22px rgba(255, 255, 255, 0.28)" }
            : undefined
        }
      >
        {line.text}
      </span>
    );
  }

  const isKaraoke = styleMode === "karaoke_glow";
  const isNeon = styleMode === "neon_wave";

  if (line.words.length > 0) {
    return (
      <span>
        {line.words.map((word, idx) => {
          const span = Math.max(120, word.end_ms - word.start_ms);
          const progress = Math.max(
            0,
            Math.min(1, (liveMs - word.start_ms) / span),
          );
          const opacity = 0.36 + progress * 0.64;
          return (
            <span
              key={`${word.start_ms}-${idx}`}
              style={{
                color:
                  isKaraoke && progress > 0.35
                    ? accentColor
                    : isNeon && progress > 0.35
                      ? "#67e8f9"
                      : `rgba(255, 255, 255, ${opacity.toFixed(2)})`,
                textShadow:
                  progress > 0.45
                    ? isNeon
                      ? `0 0 18px #22d3ee, 0 0 32px ${accentColor}`
                      : isKaraoke
                        ? `0 0 24px ${accentColor}`
                        : "0 0 18px rgba(255, 255, 255, 0.34)"
                    : "none",
              }}
              className="transition-colors duration-75"
            >
              {word.text}
            </span>
          );
        })}
      </span>
    );
  }

  const tokens = line.text.split(/(\s+)/);
  const wordCount = Math.max(
    1,
    tokens.filter((t) => t.trim().length > 0).length,
  );
  const endMs =
    nextLineTimeMs ??
    (durationMs > line.time_ms
      ? Math.min(durationMs, line.time_ms + 5000)
      : line.time_ms + 4000);
  const lineSpan = Math.max(800, endMs - line.time_ms);
  const lineProgress = Math.max(
    0,
    Math.min(1, (liveMs - line.time_ms) / lineSpan),
  );

  let wordIdx = 0;
  return (
    <span>
      {tokens.map((tok, idx) => {
        if (!tok.trim()) {
          return <span key={idx}>{tok}</span>;
        }
        const startRatio = wordIdx / wordCount;
        const endRatio = (wordIdx + 1) / wordCount;
        wordIdx += 1;
        const localProgress = Math.max(
          0,
          Math.min(
            1,
            (lineProgress - startRatio) / Math.max(0.01, endRatio - startRatio),
          ),
        );
        const opacity = 0.35 + localProgress * 0.65;
        return (
          <span
            key={idx}
            style={{
              color:
                isKaraoke && localProgress > 0.4
                  ? accentColor
                  : isNeon && localProgress > 0.38
                    ? "#67e8f9"
                    : `rgba(255, 255, 255, ${opacity.toFixed(2)})`,
              textShadow:
                localProgress > 0.5
                  ? isNeon
                    ? `0 0 16px #22d3ee, 0 0 30px ${accentColor}`
                    : isKaraoke
                      ? `0 0 24px ${accentColor}`
                      : "0 0 18px rgba(255, 255, 255, 0.32)"
                  : "none",
            }}
          >
            {tok}
          </span>
        );
      })}
    </span>
  );
}

interface ArtworkShowcaseProps {
  artworkStyle: ArtworkStyleMode;
  visualizerStyle: VisualizerStyleMode;
  beatPulse: boolean;
  playback: PlaybackSnapshot;
  palette: ThemePalette;
  trackSeed: string;
  getLivePositionMs: () => number;
}

function ArtworkShowcase({
  artworkStyle,
  visualizerStyle,
  beatPulse,
  playback,
  palette,
  trackSeed,
  getLivePositionMs,
}: ArtworkShowcaseProps) {
  const spinPlayState: CSSProperties = {
    animationPlayState: playback.is_playing ? "running" : "paused",
  };
  const showHalo = visualizerStyle === "radial_halo";

  const renderArtworkVisual = () => {
    if (artworkStyle === "vinyl") {
      return (
        <div
          style={{
            ...spinPlayState,
            background:
              "repeating-radial-gradient(circle at center, #141418 0px, #141418 2px, #0b0b0f 3px, #191920 4.5px)",
          }}
          className="pulse-vinyl-spin relative aspect-square w-full rounded-full p-[15%] shadow-[0_26px_80px_rgba(0,0,0,0.65)] ring-1 ring-white/15"
        >
          <div
            className="pointer-events-none absolute inset-0 rounded-full"
            style={{
              background:
                "conic-gradient(from 35deg, transparent 0deg, rgba(255,255,255,0.14) 32deg, transparent 68deg, transparent 180deg, rgba(255,255,255,0.12) 215deg, transparent 255deg)",
            }}
          />
          <div className="relative h-full w-full overflow-hidden rounded-full bg-zinc-900 ring-2 ring-black/70">
            {playback.cover_url ? (
              <img
                src={playback.cover_url}
                alt={playback.title}
                className="h-full w-full object-cover"
              />
            ) : (
              <div className="flex h-full w-full items-center justify-center">
                <Disc3 className="h-16 w-16 text-white/35" />
              </div>
            )}
            <div className="absolute top-1/2 left-1/2 h-5 w-5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-zinc-950 ring-2 ring-white/35 shadow-inner" />
          </div>
        </div>
      );
    }

    if (artworkStyle === "cd_disc") {
      return (
        <div
          style={spinPlayState}
          className="pulse-vinyl-spin relative aspect-square w-full overflow-hidden rounded-full bg-zinc-900 shadow-[0_26px_80px_rgba(0,0,0,0.65)] ring-2 ring-white/25"
        >
          {playback.cover_url ? (
            <img
              src={playback.cover_url}
              alt={playback.title}
              className="h-full w-full object-cover"
            />
          ) : (
            <div className="flex h-full w-full items-center justify-center">
              <Disc3 className="h-20 w-20 text-white/35" />
            </div>
          )}
          <div
            className="pointer-events-none absolute inset-0 rounded-full mix-blend-screen opacity-45"
            style={{
              background:
                "conic-gradient(from 0deg, rgba(56,189,248,0.45), rgba(244,114,182,0.45), rgba(250,204,21,0.4), rgba(52,211,153,0.45), rgba(56,189,248,0.45))",
            }}
          />
          <div className="pointer-events-none absolute top-1/2 left-1/2 h-[28%] w-[28%] -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white/40 bg-white/15 backdrop-blur-sm flex items-center justify-center">
            <div className="h-6 w-6 rounded-full bg-zinc-950/95 ring-2 ring-white/45" />
          </div>
        </div>
      );
    }

    if (artworkStyle === "floating_3d") {
      return (
        <div
          style={spinPlayState}
          className="pulse-3d-float relative aspect-square w-full overflow-hidden rounded-2xl bg-white/10 shadow-[0_28px_80px_rgba(0,0,0,0.65)] ring-1 ring-white/25"
        >
          {playback.cover_url ? (
            <img
              src={playback.cover_url}
              alt={playback.title}
              className="h-full w-full object-cover"
            />
          ) : (
            <div className="flex h-full w-full items-center justify-center">
              <Disc3 className="h-20 w-20 text-white/30" />
            </div>
          )}
          <div
            className="pointer-events-none absolute inset-0"
            style={{
              background:
                "linear-gradient(135deg, rgba(255,255,255,0.22) 0%, transparent 42%, rgba(0,0,0,0.18) 100%)",
            }}
          />
        </div>
      );
    }

    return (
      <div className="aspect-square w-full overflow-hidden rounded-2xl bg-white/10 shadow-[0_26px_75px_rgba(0,0,0,0.52)] ring-1 ring-white/15">
        {playback.cover_url ? (
          <img
            src={playback.cover_url}
            alt={playback.title}
            className="h-full w-full object-cover transition-transform duration-500"
            style={{
              transform: playback.is_playing ? "scale(1.0)" : "scale(0.95)",
            }}
          />
        ) : (
          <div className="flex h-full w-full items-center justify-center">
            <Disc3 className="h-20 w-20 text-white/30" />
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="hidden lg:flex h-full min-h-0 flex-col items-center justify-center overflow-hidden py-4">
      <div className="relative flex flex-col items-center w-[min(340px,42vh)] max-w-full">
        {beatPulse ? (
          <div
            aria-hidden="true"
            style={{
              background: `radial-gradient(circle, ${palette.accent_glow} 0%, transparent 70%)`,
              animationPlayState: playback.is_playing ? "running" : "paused",
            }}
            className="pulse-beat-aura pointer-events-none absolute -inset-9 -z-10 rounded-full blur-2xl"
          />
        ) : null}

        <div className="relative w-full flex items-center justify-center">
          {showHalo ? (
            <div className="pointer-events-none absolute -inset-9 z-0">
              <MusicVisualizer
                styleMode="radial_halo"
                variant="halo"
                accentColor={palette.accent_color}
                isPlaying={playback.is_playing}
                volume={playback.volume}
                trackSeed={trackSeed}
                getLivePositionMs={getLivePositionMs}
                className="h-full w-full"
              />
            </div>
          ) : null}
          <div className="relative z-10 w-full">{renderArtworkVisual()}</div>
        </div>

        <div className="mt-5 w-full text-left">
          <h2 className="truncate text-[20px] font-bold tracking-tight text-white">
            {playback.title || "No Track Playing"}
          </h2>
          <p className="mt-1 truncate text-sm font-medium text-white/68">
            {playback.artist || "Play a song in YouTube Music"}
          </p>
          {playback.album ? (
            <p className="mt-0.5 truncate text-xs text-white/45">
              {playback.album}
            </p>
          ) : null}
        </div>
      </div>
    </div>
  );
}

export function LyricsOverlay({
  mode,
  playback,
  getLivePositionMs,
  config,
  palette,
  customBgUrl,
  onConfigChange,
  onModeChange,
}: LyricsOverlayProps) {
  const [rightTab, setRightTab] = useState<"lyrics" | "queue">("lyrics");
  const [queueItems, setQueueItems] = useState<YtmQueueItem[]>([]);
  const [lyrics, setLyrics] = useState<LyricsDocument | null>(null);
  const [translations, setTranslations] = useState<string[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [translating, setTranslating] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [liveMs, setLiveMs] = useState(() => getLivePositionMs());
  const [offsetMs, setOffsetMs] = useState(0);
  const [searchOpen, setSearchOpen] = useState(false);
  const [visualsOpen, setVisualsOpen] = useState(false);
  const [customTitle, setCustomTitle] = useState("");
  const [customArtist, setCustomArtist] = useState("");

  const fetchSeqRef = useRef(0);
  const translateSeqRef = useRef(0);
  const durationRef = useRef(playback.duration_ms);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const lineRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const userScrollingUntilRef = useRef(0);
  const lastActiveIdxRef = useRef(-1);

  durationRef.current = playback.duration_ms;

  const trackId = `${playback.title.trim()}::${playback.artist.trim()}::${playback.album.trim()}`;

  // Escape key closes full-screen lyrics smoothly
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !searchOpen) {
        onModeChange("none");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onModeChange, searchOpen]);

  // Sync immediately when paused or seeked without burning CPU on an idle rAF loop
  useEffect(() => {
    setLiveMs(getLivePositionMs());
  }, [playback.position_ms, playback.is_playing, getLivePositionMs]);

  // Throttled live playback clock (~30 FPS on Lyrics, ~4 FPS on Queue, 0 FPS when paused/hidden)
  useEffect(() => {
    if (!playback.is_playing) {
      return undefined;
    }

    let rafId = 0;
    let lastCommit = 0;
    const minIntervalMs = rightTab === "lyrics" ? 33 : 240;

    const tick = (now: number) => {
      rafId = 0;
      if (document.hidden) {
        return;
      }
      if (now - lastCommit >= minIntervalMs) {
        lastCommit = now;
        const next = getLivePositionMs();
        setLiveMs((prev) => (prev === next ? prev : next));
      }
      rafId = window.requestAnimationFrame(tick);
    };

    const handleVisibility = () => {
      if (document.hidden) {
        if (rafId) {
          window.cancelAnimationFrame(rafId);
          rafId = 0;
        }
      } else if (!rafId) {
        lastCommit = 0;
        rafId = window.requestAnimationFrame(tick);
      }
    };

    document.addEventListener("visibilitychange", handleVisibility);
    if (!document.hidden) {
      rafId = window.requestAnimationFrame(tick);
    }

    return () => {
      document.removeEventListener("visibilitychange", handleVisibility);
      if (rafId) {
        window.cancelAnimationFrame(rafId);
      }
    };
  }, [playback.is_playing, rightTab, getLivePositionMs]);

  // Refresh live Up Next queue whenever Queue tab is open or track changes
  useEffect(() => {
    if (rightTab !== "queue") return;
    const syncQueue = () => setQueueItems(readYtmQueueItems());
    syncQueue();
    const timer = window.setInterval(syncQueue, 1800);
    return () => window.clearInterval(timer);
  }, [rightTab, trackId]);

  const runLyricsFetch = useCallback(
    (
      title: string,
      artist: string,
      album: string,
      durationMs: number,
      forceRefresh: boolean,
    ) => {
      const seq = ++fetchSeqRef.current;
      lineRefs.current = [];
      lastActiveIdxRef.current = -1;
      setTranslations(null);

      if (!title.trim()) {
        setLyrics(null);
        setLoading(false);
        setErrorMsg(null);
        return;
      }

      setLoading(true);
      setErrorMsg(null);

      void invoke<LyricsDocument | null>("fetch_lyrics", {
        query: {
          title: title.trim(),
          artist: artist.trim(),
          album: album.trim(),
          duration_ms: durationMs,
          force_refresh: forceRefresh,
        },
      })
        .then((doc) => {
          if (fetchSeqRef.current !== seq) return;
          if (doc && (doc.instrumental || doc.lines.length > 0)) {
            setLyrics(doc);
            setLoading(false);
            return;
          }

          const nativeLines = readYtmNativeLyrics();
          if (nativeLines && nativeLines.length > 0) {
            setLyrics({
              track_key: `${title.trim().toLowerCase()}::${artist.trim().toLowerCase()}`,
              provider: "ytm-native",
              synced: false,
              instrumental: false,
              lines: nativeLines.map((text) => ({
                time_ms: 0,
                text,
                translation: null,
                words: [],
              })),
            });
          } else {
            setLyrics(null);
          }
          setLoading(false);
        })
        .catch((err: unknown) => {
          if (fetchSeqRef.current !== seq) return;
          setLyrics(null);
          setLoading(false);
          setErrorMsg(err instanceof Error ? err.message : String(err));
        });
    },
    [],
  );

  // Fetch synced lyrics whenever track identity changes
  useEffect(() => {
    setOffsetMs(0);
    setCustomTitle(playback.title);
    setCustomArtist(playback.artist);
    setSearchOpen(false);

    if (!playback.title.trim()) {
      setLyrics(null);
      setLoading(false);
      setErrorMsg(null);
      return;
    }

    const delayMs = durationRef.current > 0 ? 0 : 220;
    const timer = window.setTimeout(() => {
      runLyricsFetch(
        playback.title,
        playback.artist,
        playback.album,
        durationRef.current,
        false,
      );
    }, delayMs);

    return () => {
      window.clearTimeout(timer);
    };
  }, [trackId, playback.title, playback.artist, playback.album, runLyricsFetch]);

  // Real-time cached translation whenever translation is enabled or target language changes
  useEffect(() => {
    const seq = ++translateSeqRef.current;
    if (
      !config.lyrics.translation_enabled ||
      !lyrics ||
      lyrics.lines.length === 0
    ) {
      setTranslations(null);
      setTranslating(false);
      return;
    }

    setTranslating(true);
    void invoke<string[]>("translate_lyrics", {
      trackKey: lyrics.track_key,
      targetLang: config.lyrics.target_language,
      lines: lyrics.lines.map((l) => l.text),
    })
      .then((translated) => {
        if (translateSeqRef.current !== seq) return;
        setTranslations(translated);
        setTranslating(false);
      })
      .catch(() => {
        if (translateSeqRef.current !== seq) return;
        setTranslating(false);
      });
  }, [
    lyrics,
    config.lyrics.translation_enabled,
    config.lyrics.target_language,
  ]);

  const effectiveMs = Math.max(0, liveMs + offsetMs);

  const activeIndex = useMemo(() => {
    if (!lyrics || !lyrics.synced || lyrics.lines.length === 0) return -1;
    const t = effectiveMs + 140;
    let idx = -1;
    for (let i = 0; i < lyrics.lines.length; i++) {
      const line = lyrics.lines[i];
      if (line && line.time_ms <= t) {
        idx = i;
      } else {
        break;
      }
    }
    return idx;
  }, [lyrics, effectiveMs]);

  const scrollActiveLineIntoView = useCallback(
    (idx: number, smooth: boolean) => {
      const container = scrollContainerRef.current;
      const activeEl = lineRefs.current[idx];
      if (!container || !activeEl) return;

      const containerRect = container.getBoundingClientRect();
      const elRect = activeEl.getBoundingClientRect();
      const targetTop =
        container.scrollTop +
        (elRect.top - containerRect.top) -
        container.clientHeight * 0.36 +
        elRect.height * 0.5;

      container.scrollTo({
        top: Math.max(0, targetTop),
        behavior: smooth ? "smooth" : "auto",
      });
    },
    [],
  );

  const activeIndexRef = useRef(activeIndex);
  activeIndexRef.current = activeIndex;

  useEffect(() => {
    if (
      rightTab !== "lyrics" ||
      activeIndex < 0 ||
      activeIndex === lastActiveIdxRef.current
    ) {
      return;
    }
    const isInitialJump = lastActiveIdxRef.current === -1;
    lastActiveIdxRef.current = activeIndex;
    if (!isInitialJump && performance.now() < userScrollingUntilRef.current) {
      return;
    }
    scrollActiveLineIntoView(activeIndex, !isInitialJump);
  }, [activeIndex, rightTab, scrollActiveLineIntoView]);

  // Only perform an instant scroll recenter on layout/tab/track switches (never on every line advance!)
  useEffect(() => {
    const idx = activeIndexRef.current;
    if (rightTab === "lyrics" && idx >= 0) {
      const frame = window.requestAnimationFrame(() => {
        scrollActiveLineIntoView(idx, false);
      });
      return () => window.cancelAnimationFrame(frame);
    }
    return undefined;
  }, [
    mode,
    rightTab,
    config.appearance.artwork_style,
    lyrics,
    scrollActiveLineIntoView,
  ]);

  const showInstrumentalPulse = useMemo(() => {
    if (!lyrics || !lyrics.synced || lyrics.lines.length === 0) return false;
    if (activeIndex < 0) {
      const first = lyrics.lines[0];
      return Boolean(
        first && first.time_ms > 3000 && effectiveMs < first.time_ms - 800,
      );
    }
    const current = lyrics.lines[activeIndex];
    const next = lyrics.lines[activeIndex + 1];
    if (!current || !next) return false;
    return (
      next.time_ms - current.time_ms > 8500 &&
      effectiveMs - current.time_ms > 5000
    );
  }, [lyrics, activeIndex, effectiveMs]);

  const toggleTranslation = () => {
    onConfigChange({
      ...config,
      lyrics: {
        ...config.lyrics,
        translation_enabled: !config.lyrics.translation_enabled,
      },
    });
  };

  const progressRatio =
    playback.duration_ms > 0
      ? Math.max(0, Math.min(1, liveMs / playback.duration_ms))
      : 0;

  const isFull = mode === "lyrics_full";
  const isCinema = isFull && config.appearance.artwork_style === "cinema_focus";
  const visStyle = config.appearance.visualizer_style;
  const fontSizePx = config.lyrics.font_size;
  const subFontSizePx = Math.max(13, Math.round(fontSizePx * 0.54));

  const showBottomStageVis =
    visStyle === "aurora_bars" ||
    visStyle === "liquid_wave" ||
    visStyle === "retro_led";
  const showBackdropParticles = visStyle === "starfield_particles";
  const showCenterHalo = visStyle === "radial_halo" && (!isFull || isCinema);

  return (
    <div
      className={
        isFull
          ? "pointer-events-auto fixed inset-0 z-40 flex flex-col overflow-hidden text-white select-none"
          : "pointer-events-auto fixed top-0 right-0 bottom-0 z-40 w-[440px] max-w-[92vw] flex flex-col overflow-hidden text-white border-l border-white/12 shadow-2xl select-none"
      }
      style={{
        background: `linear-gradient(145deg, ${palette.bg_primary}, rgba(10, 11, 16, 0.96))`,
      }}
    >
      {/* Seamless full-bleed background: exact 0px crisp custom photo OR dreamy ytm-rs ambient art */}
      {config.appearance.custom_bg_enabled &&
      config.appearance.custom_bg_on_lyrics &&
      customBgUrl ? (
        <div className="pointer-events-none absolute inset-0 overflow-hidden bg-[#09090d]">
          <img
            src={customBgUrl}
            alt=""
            style={{
              filter:
                config.appearance.custom_bg_blur > 0
                  ? `blur(${config.appearance.custom_bg_blur}px) saturate(${
                      config.appearance.custom_bg_blur >= 24 ? "1.35" : "1.1"
                    })`
                  : "none",
              opacity: Math.max(
                0.25,
                config.appearance.custom_bg_opacity / 100,
              ),
              transform:
                config.appearance.custom_bg_blur > 0
                  ? `scale(${Math.min(
                      1.22,
                      1 + config.appearance.custom_bg_blur * 0.004,
                    ).toFixed(3)})`
                  : "none",
            }}
            className="h-full w-full object-cover transition-all duration-300"
          />
          <div className="absolute inset-0 bg-gradient-to-b from-black/22 via-black/26 to-black/62" />
        </div>
      ) : playback.cover_url ? (
        <div className="pointer-events-none absolute inset-0 overflow-hidden">
          <img
            src={playback.cover_url}
            alt=""
            className="pulse-ambient-bg h-full w-full object-cover opacity-75 blur-[88px] saturate-[1.65]"
          />
          <div className="absolute inset-0 bg-gradient-to-b from-black/18 via-black/24 to-black/58" />
        </div>
      ) : (
        <div
          className="pointer-events-none absolute inset-0"
          style={{
            background: `radial-gradient(circle at 24% 30%, ${palette.accent_glow}, transparent 58%)`,
          }}
        />
      )}

      {/* Ambient Visualizer Layers */}
      {showBackdropParticles ? (
        <div className="pointer-events-none absolute inset-0 z-[4] overflow-hidden">
          <MusicVisualizer
            styleMode="starfield_particles"
            accentColor={palette.accent_color}
            isPlaying={playback.is_playing}
            volume={playback.volume}
            trackSeed={trackId}
            getLivePositionMs={getLivePositionMs}
            className="h-full w-full"
          />
        </div>
      ) : null}

      {showCenterHalo ? (
        <div className="pointer-events-none absolute inset-0 z-[4] flex items-center justify-center opacity-55 overflow-hidden">
          <MusicVisualizer
            styleMode="radial_halo"
            accentColor={palette.accent_color}
            isPlaying={playback.is_playing}
            volume={playback.volume}
            trackSeed={trackId}
            getLivePositionMs={getLivePositionMs}
            className="h-full w-full"
          />
        </div>
      ) : null}

      {showBottomStageVis ? (
        <div className="pointer-events-none absolute inset-x-0 bottom-[66px] z-[5] h-28 opacity-70 overflow-hidden">
          <MusicVisualizer
            styleMode={visStyle}
            accentColor={palette.accent_color}
            isPlaying={playback.is_playing}
            volume={playback.volume}
            trackSeed={trackId}
            getLivePositionMs={getLivePositionMs}
            className="h-full w-full"
          />
        </div>
      ) : null}

      {/* Whisper-Quiet Floating Top Controls (blends invisibly into ambient stage like ytm-rs) */}
      <div
        className={
          isFull
            ? "relative z-20 shrink-0 px-6 pt-3 pb-1"
            : "relative z-20 shrink-0 border-b border-white/10 bg-black/25 px-4 py-2.5 backdrop-blur-md"
        }
      >
        <div className="flex items-center justify-between gap-2">
          {/* Left subtle tab badge */}
          <div className="flex items-center gap-2 min-w-0">
            {!isFull ? (
              <div className="flex items-center gap-1.5 text-xs font-semibold text-white/90">
                <Music2
                  className="h-3.5 w-3.5 shrink-0"
                  style={{ color: palette.accent_color }}
                />
                <span>{rightTab === "queue" ? "Up Next" : "Lyrics"}</span>
              </div>
            ) : (
              <div className="flex items-center gap-1 rounded-full bg-white/[0.06] p-0.5 backdrop-blur-md opacity-70 hover:opacity-100 transition-opacity">
                <button
                  type="button"
                  onClick={() => setRightTab("lyrics")}
                  className={`rounded-full px-3 py-1 text-xs font-medium transition-colors cursor-pointer ${
                    rightTab === "lyrics"
                      ? "bg-white/18 text-white"
                      : "text-white/65 hover:text-white"
                  }`}
                >
                  Lyrics
                </button>
                <button
                  type="button"
                  onClick={() => setRightTab("queue")}
                  className={`rounded-full px-3 py-1 text-xs font-medium transition-colors cursor-pointer ${
                    rightTab === "queue"
                      ? "bg-white/18 text-white"
                      : "text-white/65 hover:text-white"
                  }`}
                >
                  Up Next
                </button>
              </div>
            )}
            {translating ? (
              <span className="rounded-full bg-white/10 px-2.5 py-0.5 text-[11px] text-white/80">
                Translating ({config.lyrics.target_language.toUpperCase()})...
              </span>
            ) : null}
          </div>

          {/* Right quiet floating action cluster */}
          <div
            className={`flex items-center gap-1.5 shrink-0 transition-opacity duration-200 ${
              isFull && !visualsOpen && !searchOpen
                ? "opacity-65 hover:opacity-100"
                : "opacity-100"
            }`}
          >
            {rightTab === "lyrics" && lyrics?.synced && !lyrics.instrumental ? (
              <div
                title="Adjust Lyrics Sync Timing"
                className="hidden sm:flex items-center rounded-full bg-white/[0.08] border border-white/10 overflow-hidden backdrop-blur-md"
              >
                <button
                  type="button"
                  onClick={() => setOffsetMs((v) => v - 500)}
                  aria-label="Delay lyrics by 0.5s"
                  className="flex h-7 w-7 items-center justify-center text-white/75 hover:bg-white/15 hover:text-white cursor-pointer"
                >
                  <Minus className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  onClick={() => setOffsetMs(0)}
                  title="Reset Sync Offset"
                  className="px-1.5 text-[11px] tabular-nums text-white/85 hover:text-white cursor-pointer"
                >
                  {offsetMs === 0
                    ? "0.0s"
                    : `${offsetMs > 0 ? "+" : ""}${(offsetMs / 1000).toFixed(1)}s`}
                </button>
                <button
                  type="button"
                  onClick={() => setOffsetMs((v) => v + 500)}
                  aria-label="Advance lyrics by 0.5s"
                  className="flex h-7 w-7 items-center justify-center text-white/75 hover:bg-white/15 hover:text-white cursor-pointer"
                >
                  <Plus className="h-3 w-3" />
                </button>
              </div>
            ) : null}

            <button
              type="button"
              onClick={() => {
                setVisualsOpen((v) => !v);
                setSearchOpen(false);
              }}
              title="Music Visual Styles (Visualizer & Artwork)"
              className={`flex items-center gap-1.5 rounded-full px-2.5 py-1.5 text-xs font-medium backdrop-blur-md transition-colors cursor-pointer ${
                visualsOpen
                  ? "bg-white/22 text-white border border-white/25"
                  : "bg-white/[0.08] text-white/80 hover:bg-white/16 hover:text-white"
              }`}
            >
              <Sparkles className="h-3.5 w-3.5" />
              <span className="hidden md:inline">Visuals</span>
            </button>

            <button
              type="button"
              onClick={toggleTranslation}
              title="Toggle Real-Time Translation"
              className={`flex items-center gap-1.5 rounded-full px-2.5 py-1.5 text-xs font-medium backdrop-blur-md transition-colors cursor-pointer ${
                config.lyrics.translation_enabled
                  ? "bg-white/22 text-white border border-white/25"
                  : "bg-white/[0.08] text-white/80 hover:bg-white/16 hover:text-white"
              }`}
            >
              <Languages className="h-3.5 w-3.5" />
              <span>
                {config.lyrics.translation_enabled
                  ? config.lyrics.target_language.toUpperCase()
                  : "Translate"}
              </span>
            </button>

            <button
              type="button"
              onClick={() => {
                setSearchOpen((v) => !v);
                setVisualsOpen(false);
              }}
              title="Search or Fix Track Lyrics"
              className={`flex h-8 w-8 items-center justify-center rounded-full backdrop-blur-md transition-colors cursor-pointer ${
                searchOpen
                  ? "bg-white/22 text-white border border-white/25"
                  : "bg-white/[0.08] text-white/80 hover:bg-white/16 hover:text-white"
              }`}
            >
              <Search className="h-3.5 w-3.5" />
            </button>

            <button
              type="button"
              onClick={() =>
                runLyricsFetch(
                  customTitle || playback.title,
                  customArtist || playback.artist,
                  playback.album,
                  playback.duration_ms,
                  true,
                )
              }
              title="Refresh Lyrics"
              className="flex h-8 w-8 items-center justify-center rounded-full bg-white/[0.08] text-white/80 backdrop-blur-md hover:bg-white/16 hover:text-white transition-colors cursor-pointer"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`}
              />
            </button>

            <button
              type="button"
              onClick={() =>
                onModeChange(isFull ? "lyrics_split" : "lyrics_full")
              }
              title={isFull ? "Switch to Split View" : "Expand Full Screen"}
              className="flex h-8 w-8 items-center justify-center rounded-full bg-white/[0.08] text-white/80 backdrop-blur-md hover:bg-white/16 hover:text-white transition-colors cursor-pointer"
            >
              {isFull ? (
                <Minimize2 className="h-3.5 w-3.5" />
              ) : (
                <Maximize2 className="h-3.5 w-3.5" />
              )}
            </button>

            <button
              type="button"
              onClick={() => onModeChange("none")}
              title="Close (Esc)"
              className="flex h-8 w-8 items-center justify-center rounded-full bg-white/[0.08] text-white/80 backdrop-blur-md hover:bg-white/18 hover:text-white transition-colors cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {/* Collapsible Live Music Visuals Bar */}
        {visualsOpen ? (
          <div className="mt-2.5 flex flex-wrap items-center gap-x-5 gap-y-2 rounded-2xl border border-white/12 bg-black/50 px-4 py-2.5 backdrop-blur-2xl">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-white/55 mr-1">
                Visualizer
              </span>
              {QUICK_VISUALIZERS.map((v) => {
                const active = config.appearance.visualizer_style === v.id;
                return (
                  <button
                    key={v.id}
                    type="button"
                    onClick={() =>
                      onConfigChange({
                        ...config,
                        appearance: {
                          ...config.appearance,
                          visualizer_style: v.id,
                        },
                      })
                    }
                    className={`rounded-full px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer ${
                      active
                        ? "bg-white text-zinc-950 font-semibold"
                        : "bg-white/10 text-white/80 hover:bg-white/20"
                    }`}
                  >
                    {v.label}
                  </button>
                );
              })}
            </div>

            {isFull ? (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-white/55 mr-1">
                  Artwork
                </span>
                {QUICK_ARTWORKS.map((a) => {
                  const active = config.appearance.artwork_style === a.id;
                  return (
                    <button
                      key={a.id}
                      type="button"
                      onClick={() =>
                        onConfigChange({
                          ...config,
                          appearance: {
                            ...config.appearance,
                            artwork_style: a.id,
                          },
                        })
                      }
                      className={`rounded-full px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer ${
                        active
                          ? "bg-white text-zinc-950 font-semibold"
                          : "bg-white/10 text-white/80 hover:bg-white/20"
                      }`}
                    >
                      {a.label}
                    </button>
                  );
                })}
              </div>
            ) : null}
          </div>
        ) : null}

        {/* Collapsible Manual Search Bar */}
        {searchOpen ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setRightTab("lyrics");
              runLyricsFetch(
                customTitle,
                customArtist,
                "",
                playback.duration_ms,
                true,
              );
              setSearchOpen(false);
            }}
            className="mt-2.5 flex flex-wrap items-center gap-2 rounded-2xl border border-white/12 bg-black/50 p-2.5 backdrop-blur-2xl"
          >
            <input
              type="text"
              value={customTitle}
              onChange={(e) => setCustomTitle(e.target.value)}
              placeholder="Song title..."
              className="flex-1 min-w-[140px] rounded-xl border border-white/15 bg-white/[0.06] px-3 py-1.5 text-xs text-white placeholder:text-white/40 focus:border-white/40 focus:outline-none"
            />
            <input
              type="text"
              value={customArtist}
              onChange={(e) => setCustomArtist(e.target.value)}
              placeholder="Artist name..."
              className="flex-1 min-w-[120px] rounded-xl border border-white/15 bg-white/[0.06] px-3 py-1.5 text-xs text-white placeholder:text-white/40 focus:border-white/40 focus:outline-none"
            />
            <button
              type="submit"
              className="rounded-xl bg-white px-4 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-white/90 transition-colors cursor-pointer"
            >
              Search
            </button>
          </form>
        ) : null}
      </div>

      {/* Main Content Stage: Strictly bounded `min-h-0 overflow-hidden` */}
      <div
        className={
          isFull && !isCinema
            ? "relative z-10 flex-1 min-h-0 overflow-hidden grid grid-cols-1 grid-rows-[minmax(0,1fr)] lg:grid-cols-[minmax(280px,42%)_minmax(0,1fr)] gap-8 px-8 lg:px-14"
            : isCinema
              ? "relative z-10 flex-1 min-h-0 overflow-hidden flex flex-col items-center px-6 lg:px-14"
              : "relative z-10 flex-1 min-h-0 overflow-hidden flex flex-col px-5 pt-3"
        }
      >
        {/* Left Artwork Showcase */}
        {isFull && !isCinema ? (
          <ArtworkShowcase
            artworkStyle={config.appearance.artwork_style}
            visualizerStyle={visStyle}
            beatPulse={config.appearance.beat_pulse}
            playback={playback}
            palette={palette}
            trackSeed={trackId}
            getLivePositionMs={getLivePositionMs}
          />
        ) : isCinema ? (
          <div className="shrink-0 mt-1 mb-2 flex items-center gap-3 rounded-full border border-white/12 bg-black/28 px-4 py-2 backdrop-blur-md max-w-full">
            <div className="h-9 w-9 shrink-0 overflow-hidden rounded-full bg-white/10 ring-1 ring-white/20">
              {playback.cover_url ? (
                <img
                  src={playback.cover_url}
                  alt=""
                  className="h-full w-full object-cover"
                />
              ) : (
                <div className="flex h-full w-full items-center justify-center">
                  <Disc3 className="h-5 w-5 text-white/40" />
                </div>
              )}
            </div>
            <div className="min-w-0 pr-2">
              <div className="truncate text-sm font-semibold text-white">
                {playback.title || "No Track Playing"}
              </div>
              <div className="truncate text-xs text-white/65">
                {playback.artist || "Play a song in YouTube Music"}
              </div>
            </div>
          </div>
        ) : (
          <div className="shrink-0 flex items-center gap-3.5 pb-3.5 border-b border-white/10">
            <div className="h-12 w-12 shrink-0 overflow-hidden rounded-lg bg-white/10 ring-1 ring-white/15">
              {playback.cover_url ? (
                <img
                  src={playback.cover_url}
                  alt=""
                  className="h-full w-full object-cover"
                />
              ) : (
                <div className="flex h-full w-full items-center justify-center">
                  <Disc3 className="h-6 w-6 text-white/40" />
                </div>
              )}
            </div>
            <div className="min-w-0">
              <div className="truncate text-sm font-semibold text-white">
                {playback.title || "No Track Playing"}
              </div>
              <div className="truncate text-xs text-white/65">
                {playback.artist || "Play a song in YouTube Music"}
              </div>
            </div>
          </div>
        )}

        {/* Right Column: Seamless Synced Lyrics OR Live Up Next Queue (like ytm-rs 00:27-00:28!) */}
        {rightTab === "queue" ? (
          <div
            className={
              isCinema
                ? "pulse-settings-scroll relative flex-1 min-h-0 w-full max-w-2xl overflow-y-auto overflow-x-hidden py-4 pr-2"
                : isFull
                  ? "pulse-settings-scroll relative h-full min-h-0 overflow-y-auto overflow-x-hidden py-6 pr-3"
                  : "pulse-settings-scroll relative flex-1 min-h-0 overflow-y-auto overflow-x-hidden py-4 pr-1"
            }
          >
            <div className="mb-3 px-2 flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wider text-white/60">
                Up Next ({queueItems.length})
              </span>
              <button
                type="button"
                onClick={() => setQueueItems(readYtmQueueItems())}
                className="text-xs text-white/55 hover:text-white cursor-pointer"
              >
                Refresh
              </button>
            </div>
            {queueItems.length === 0 ? (
              <div className="flex h-48 flex-col items-center justify-center text-center text-white/55">
                <ListMusic className="h-9 w-9 mb-2 opacity-40" />
                <p className="text-sm font-medium text-white/80">
                  No queue items loaded yet
                </p>
                <p className="mt-1 text-xs text-white/50 max-w-xs">
                  Start playing a playlist, album, or radio in YouTube Music to
                  browse upcoming songs here.
                </p>
              </div>
            ) : (
              <div className="flex flex-col gap-1 pb-24">
                {queueItems.map((item) => (
                  <button
                    key={`${item.index}-${item.title}`}
                    type="button"
                    onClick={() => {
                      playYtmQueueItem(item.index);
                      window.setTimeout(
                        () => setQueueItems(readYtmQueueItems()),
                        350,
                      );
                    }}
                    className={`flex items-center gap-3 rounded-xl px-3 py-2 text-left transition-colors cursor-pointer ${
                      item.selected
                        ? "bg-white/14 ring-1 ring-white/20"
                        : "hover:bg-white/[0.08]"
                    }`}
                  >
                    <div className="h-10 w-10 shrink-0 overflow-hidden rounded-lg bg-white/10">
                      {item.coverUrl ? (
                        <img
                          src={item.coverUrl}
                          alt=""
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <div className="flex h-full w-full items-center justify-center">
                          <Music2 className="h-4 w-4 text-white/40" />
                        </div>
                      )}
                    </div>
                    <div className="flex-1 min-w-0">
                      <div
                        className={`truncate text-sm font-medium ${
                          item.selected ? "text-white" : "text-white/90"
                        }`}
                      >
                        {item.title}
                      </div>
                      <div className="truncate text-xs text-white/55">
                        {item.artist}
                      </div>
                    </div>
                    {item.duration ? (
                      <span className="shrink-0 text-xs tabular-nums text-white/45">
                        {item.duration}
                      </span>
                    ) : null}
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : (
          <div
            ref={scrollContainerRef}
            onWheel={() => {
              userScrollingUntilRef.current = performance.now() + 4500;
            }}
            className={
              isCinema
                ? "pulse-lyrics-scroll relative flex-1 min-h-0 w-full max-w-3xl overflow-y-auto overflow-x-hidden py-12 px-2"
                : isFull
                  ? "pulse-lyrics-scroll relative h-full min-h-0 overflow-y-auto overflow-x-hidden py-14 pr-3"
                  : "pulse-lyrics-scroll relative flex-1 min-h-0 overflow-y-auto overflow-x-hidden py-8 pr-2"
            }
          >
            {!playback.title ? (
              <div className="flex h-full flex-col items-center justify-center text-center">
                <Music2 className="h-12 w-12 text-white/25 mb-3" />
                <p className="text-lg font-semibold text-white/85">
                  Start playing music
                </p>
                <p className="mt-1.5 max-w-sm text-sm text-white/55">
                  Synced lyrics and real-time translations will appear here
                  automatically.
                </p>
                <p className="mt-4 text-[11px] tracking-wide text-white/38">
                  K2YouTube Music • Developed by Kun
                </p>
              </div>
            ) : loading ? (
              <div className="flex h-full flex-col items-center justify-center text-center">
                <div
                  className="h-8 w-8 animate-spin rounded-full border-2 border-white/20"
                  style={{ borderTopColor: palette.accent_color }}
                />
                <p className="mt-3 text-sm text-white/75">
                  Fetching synced lyrics for “{playback.title}”...
                </p>
              </div>
            ) : errorMsg ? (
              <div className="flex h-full flex-col items-center justify-center text-center px-4">
                <p className="text-base font-medium text-white/90">
                  Unable to load lyrics
                </p>
                <p className="mt-1 text-xs text-white/55 max-w-md">{errorMsg}</p>
                <button
                  type="button"
                  onClick={() =>
                    runLyricsFetch(
                      playback.title,
                      playback.artist,
                      playback.album,
                      playback.duration_ms,
                      true,
                    )
                  }
                  className="mt-4 inline-flex items-center gap-1.5 rounded-full bg-white/14 px-4 py-2 text-xs font-semibold text-white hover:bg-white/22 cursor-pointer"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  <span>Retry</span>
                </button>
              </div>
            ) : lyrics?.instrumental ? (
              <div className="flex h-full flex-col items-center justify-center text-center">
                <span className="pulse-note-breathe text-5xl text-white/80">
                  ♪
                </span>
                <p className="mt-3 text-lg font-semibold text-white/85">
                  Instrumental Track
                </p>
              </div>
            ) : !lyrics || lyrics.lines.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center text-center px-4">
                <Music2 className="h-10 w-10 text-white/25 mb-3" />
                <p className="text-lg font-semibold text-white/90">
                  No lyrics found for this track
                </p>
                <p className="mt-1 text-xs text-white/60 max-w-sm">
                  Searched: “{playback.title}”
                  {playback.artist ? ` — ${playback.artist}` : ""}
                </p>
                <button
                  type="button"
                  onClick={() => setSearchOpen(true)}
                  className="mt-4 inline-flex items-center gap-1.5 rounded-full bg-white/14 px-4 py-2 text-xs font-semibold text-white hover:bg-white/22 cursor-pointer"
                >
                  <Search className="h-3.5 w-3.5" />
                  <span>Edit Title & Search Manually</span>
                </button>
              </div>
            ) : (
              <div className="flex flex-col gap-5 pb-40">
                {showInstrumentalPulse ? (
                  <div
                    className={`pulse-note-breathe text-2xl text-white/80 ${
                      isCinema ? "text-center" : "pl-3.5"
                    }`}
                  >
                    ♪
                  </div>
                ) : null}

                {lyrics.lines.map((line, idx) => {
                  const isActive = lyrics.synced && idx === activeIndex;
                  const isPast =
                    lyrics.synced && activeIndex >= 0 && idx < activeIndex;
                  const distance =
                    activeIndex >= 0 ? Math.abs(idx - activeIndex) : 0;
                  const blurPx =
                    !lyrics.synced || !config.lyrics.blur_inactive_lines || isActive
                      ? 0
                      : Math.min(3.0, 0.9 + distance * 0.52);
                  const translatedText = translations?.[idx] ?? line.translation;
                  const nextLineTimeMs = lyrics.lines[idx + 1]?.time_ms ?? null;
                  const isSpotlight =
                    config.lyrics.style === "spotlight_focus" && isActive;

                  const lineStyle = {
                    "--pulse-line-blur":
                      blurPx > 0 ? `${blurPx.toFixed(1)}px` : "0px",
                    transform: isActive ? "scale(1.02)" : "scale(1)",
                    transformOrigin: isCinema ? "center center" : "left center",
                    borderLeftColor: isSpotlight
                      ? palette.accent_color
                      : undefined,
                  } as CSSProperties;

                  return (
                    <button
                      key={`${line.time_ms}-${idx}`}
                      ref={(el) => {
                        lineRefs.current[idx] = el;
                      }}
                      type="button"
                      onClick={() => {
                        if (lyrics.synced) {
                          const seekTarget = Math.max(
                            0,
                            line.time_ms - offsetMs,
                          );
                          sendPlayback({ action: "seek_ms", value: seekTarget });
                        }
                      }}
                      style={lineStyle}
                      className={`pulse-lyric-line group block w-full rounded-xl px-3.5 py-1.5 transition-all duration-300 hover:bg-white/[0.06] ${
                        isCinema ? "text-center" : "text-left"
                      } ${
                        isSpotlight && !isCinema
                          ? "border-l-4 bg-white/[0.06]"
                          : ""
                      } ${lyrics.synced ? "cursor-pointer" : "cursor-default"} ${
                        isActive
                          ? "opacity-100"
                          : isPast
                            ? "opacity-40 hover:opacity-85"
                            : "opacity-50 hover:opacity-90"
                      }`}
                    >
                      <div
                        style={{
                          fontSize: `${isFull ? fontSizePx : Math.max(19, fontSizePx - 6)}px`,
                          lineHeight: 1.38,
                        }}
                        className="font-bold tracking-tight break-words"
                      >
                        {isActive ? (
                          <ActiveLineWords
                            line={line}
                            nextLineTimeMs={nextLineTimeMs}
                            liveMs={effectiveMs}
                            durationMs={playback.duration_ms}
                            synced={lyrics.synced}
                            styleMode={config.lyrics.style}
                            accentColor={palette.accent_color}
                          />
                        ) : (
                          <span className="text-white/90">{line.text}</span>
                        )}
                      </div>

                      {config.lyrics.translation_enabled && translatedText ? (
                        <div
                          style={{
                            fontSize: `${isFull ? subFontSizePx : Math.max(13, subFontSizePx - 2)}px`,
                            lineHeight: 1.46,
                          }}
                          className={`mt-1.5 font-normal break-words transition-opacity ${
                            isActive ? "text-white/75" : "text-white/45"
                          }`}
                        >
                          {translatedText}
                        </div>
                      ) : null}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Bottom 3-Zone Studio Dock (matches ytm-rs 00:23-02:05!) */}
      <div
        className={
          isFull
            ? "relative z-20 shrink-0 bg-gradient-to-t from-black/62 via-black/30 to-transparent"
            : "relative z-20 shrink-0 border-t border-white/10 bg-black/42 backdrop-blur-xl"
        }
      >
        {/* Full-width edge-to-edge thin interactive seek bar */}
        <div
          onClick={(e) => {
            if (playback.duration_ms <= 0) return;
            const rect = e.currentTarget.getBoundingClientRect();
            const ratio = Math.max(
              0,
              Math.min(1, (e.clientX - rect.left) / rect.width),
            );
            sendPlayback({
              action: "seek_ms",
              value: Math.round(ratio * playback.duration_ms),
            });
          }}
          className="group relative h-2.5 w-full cursor-pointer flex items-center"
        >
          <div className="h-[2.5px] group-hover:h-[4px] w-full bg-white/18 transition-all overflow-hidden">
            <div
              className="h-full bg-white/95 transition-all duration-100"
              style={{
                width: `${(progressRatio * 100).toFixed(2)}%`,
              }}
            />
          </div>
        </div>

        <div className="flex items-center justify-between gap-4 px-5 pb-3 pt-1">
          {/* Left Zone: Mini Track Card (Full-Screen) / Time (Split) */}
          {isFull ? (
            <div className="flex items-center gap-3 min-w-0 w-[260px] max-w-[30vw]">
              <div className="h-10 w-10 shrink-0 overflow-hidden rounded-lg bg-white/10 ring-1 ring-white/15">
                {playback.cover_url ? (
                  <img
                    src={playback.cover_url}
                    alt=""
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <div className="flex h-full w-full items-center justify-center">
                    <Disc3 className="h-5 w-5 text-white/40" />
                  </div>
                )}
              </div>
              <div className="min-w-0">
                <div className="truncate text-xs font-semibold text-white">
                  {playback.title || "No Track Playing"}
                </div>
                <div className="truncate text-[11px] text-white/60">
                  {playback.artist || "YouTube Music"}
                </div>
              </div>
            </div>
          ) : (
            <div className="text-xs tabular-nums text-white/70 w-24 shrink-0">
              {formatTime(liveMs)} / {formatTime(playback.duration_ms)}
            </div>
          )}

          {/* Center Zone: Clean Transport Controls */}
          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() => sendPlayback({ action: "previous" })}
              aria-label="Previous Track"
              className="flex h-9 w-9 items-center justify-center rounded-full text-white/80 hover:bg-white/12 hover:text-white transition-colors cursor-pointer"
            >
              <SkipBack className="h-4 w-4 fill-current" />
            </button>

            <button
              type="button"
              onClick={() => sendPlayback({ action: "play_pause" })}
              aria-label={playback.is_playing ? "Pause" : "Play"}
              className="flex h-10 w-10 items-center justify-center rounded-full bg-white text-zinc-950 shadow-lg hover:scale-105 active:scale-95 transition-transform cursor-pointer"
            >
              {playback.is_playing ? (
                <Pause className="h-4 w-4 fill-current" />
              ) : (
                <Play className="h-4 w-4 fill-current ml-0.5" />
              )}
            </button>

            <button
              type="button"
              onClick={() => sendPlayback({ action: "next" })}
              aria-label="Next Track"
              className="flex h-9 w-9 items-center justify-center rounded-full text-white/80 hover:bg-white/12 hover:text-white transition-colors cursor-pointer"
            >
              <SkipForward className="h-4 w-4 fill-current" />
            </button>
          </div>

          {/* Right Zone: Time, Volume & Queue Toggle */}
          <div className="flex items-center justify-end gap-2.5 w-[260px] max-w-[34vw] shrink-0">
            {isFull ? (
              <span className="hidden md:inline text-xs tabular-nums text-white/60">
                {formatTime(liveMs)} / {formatTime(playback.duration_ms)}
              </span>
            ) : null}

            <div className="hidden sm:flex items-center gap-1.5">
              {playback.volume <= 0.01 ? (
                <VolumeX className="h-4 w-4 text-white/60 shrink-0" />
              ) : (
                <Volume2 className="h-4 w-4 text-white/60 shrink-0" />
              )}
              <input
                type="range"
                min={0}
                max={100}
                value={Math.round(playback.volume * 100)}
                onChange={(e) => {
                  const vol = Number(e.target.value) / 100;
                  sendPlayback({ action: "set_volume", value: vol });
                }}
                aria-label="Volume"
                className="w-16 accent-white cursor-pointer"
              />
            </div>

            <button
              type="button"
              onClick={() =>
                setRightTab((t) => (t === "queue" ? "lyrics" : "queue"))
              }
              title={
                rightTab === "queue" ? "Back to Synced Lyrics" : "Up Next Queue"
              }
              className={`flex h-8 w-8 items-center justify-center rounded-full transition-colors cursor-pointer ${
                rightTab === "queue"
                  ? "bg-white/22 text-white"
                  : "text-white/70 hover:bg-white/12 hover:text-white"
              }`}
            >
              <ListMusic className="h-4 w-4" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

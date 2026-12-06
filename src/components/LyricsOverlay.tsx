import {
  type CSSProperties,
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  ChevronLeft,
  ChevronRight,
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
import {
  ARTWORK_STYLE_OPTIONS,
  TRANSLATE_LANGUAGES,
  type AppConfig,
  type ArtworkStyleMode,
  type LyricLine,
  type LyricsDocument,
  type OverlayPanel,
  type PlaybackAction,
  type PlaybackSnapshot,
  type ThemePalette,
  type VisualizerStyleMode,
} from "../types/ipc";
import {
  playYtmQueueItem,
  readYtmCaptionTracks,
  readYtmNativeLyrics,
  readYtmQueueItems,
  setYtmCaptionTrack,
  type YtmCaptionTrack,
  type YtmQueueItem,
} from "../ytm-bridge";
import { areQueueItemsEqual } from "../utils/ytm-queue";
import { MusicVisualizer } from "./MusicVisualizer";
import { useDialogA11y } from "../hooks/useDialogA11y";
import { useArtworkSwipeGesture } from "../hooks/useArtworkSwipeGesture";
import {
  buildCoverFlowSlots,
  buildOrbitCarouselNodes,
  computeCoverFlowPose,
} from "../utils/artwork-gesture";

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

const QUICK_TRANSLATE_PRIMARY = TRANSLATE_LANGUAGES.filter((l) => l.primary);
const OTHER_TRANSLATE_LANGUAGES = TRANSLATE_LANGUAGES.filter((l) => !l.primary);

function formatTime(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${min}:${sec.toString().padStart(2, "0")}`;
}

function sendPlayback(command: PlaybackAction): void {
  void invoke("control_playback", { command }).catch(() => {});
}

function triggerTrackDirection(direction: "previous" | "next"): void {
  sendPlayback({ action: direction });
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
  queueItems: YtmQueueItem[];
  onSelectQueueItem: (queueIndex: number) => boolean;
  getLivePositionMs: () => number;
}

const ArtworkShowcase = memo(
  function ArtworkShowcase({
    artworkStyle,
    visualizerStyle,
    beatPulse,
    playback,
    palette,
    trackSeed,
    queueItems,
    onSelectQueueItem,
    getLivePositionMs,
  }: ArtworkShowcaseProps) {
  const spinPlayState: CSSProperties = {
    animationPlayState: playback.is_playing ? "running" : "paused",
  };
  const showHalo = visualizerStyle === "radial_halo";

  // In carousel modes, Next/Previous must play exactly the neighbor album shown on screen
  // (YouTube's generic "next" can differ when Autoplay/Automix or shuffle reorders the queue).
  const isCarouselMode =
    artworkStyle === "cover_flow" || artworkStyle === "orbit_carousel";
  const neighborSlots = isCarouselMode
    ? buildCoverFlowSlots(queueItems, {
        title: playback.title,
        artist: playback.artist,
        coverUrl: playback.cover_url,
      })
    : [];
  const prevQueueIndex =
    neighborSlots.find((s) => s.offset === -1)?.queueIndex ?? null;
  const nextQueueIndex =
    neighborSlots.find((s) => s.offset === 1)?.queueIndex ?? null;

  const handleTrackSwitch = useCallback(
    (direction: "previous" | "next") => {
      const target = direction === "next" ? nextQueueIndex : prevQueueIndex;
      if (target !== null && onSelectQueueItem(target)) {
        return;
      }
      triggerTrackDirection(direction);
    },
    [nextQueueIndex, prevQueueIndex, onSelectQueueItem],
  );
  const swipe = useArtworkSwipeGesture(handleTrackSwitch);

  const renderArtworkVisual = () => {
    if (artworkStyle === "cover_flow") {
      const slots = buildCoverFlowSlots(queueItems, {
        title: playback.title,
        artist: playback.artist,
        coverUrl: playback.cover_url,
      });
      const dragSteps = -(
        (swipe.isDragging ? swipe.dragOffsetX : swipe.switchNudgeX) / 115
      );

      return (
        <div className="relative flex w-full flex-col items-center">
          <div
            style={{ perspective: "880px" }}
            className="relative flex h-[min(272px,36vh)] w-full items-center justify-center pb-7"
          >
            {/* Subtle glossy dark horizon floor spotlight beneath the 3D shelf */}
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-[4%] bottom-0 h-14 rounded-full blur-xl opacity-80"
              style={{
                background: `radial-gradient(ellipse at center, ${palette.accent_glow} 0%, rgba(15,23,42,0.45) 55%, transparent 80%)`,
              }}
            />

            {slots.map((slot) => {
              const pose = computeCoverFlowPose(slot.offset - dragSteps);
              const isCenter = slot.offset === 0;
              const wrapperStyle = {
                transform: `translate3d(${pose.xPercent}%, 0px, ${pose.zPx}px) rotateY(${pose.rotateYDeg}deg) scale(${pose.scale})`,
                opacity: pose.opacity,
                zIndex: pose.zIndex,
                "--orbit-brightness": String(pose.brightness),
                "--orbit-blur": `${pose.blurPx}px`,
                transition: swipe.isDragging
                  ? "none"
                  : "transform 420ms cubic-bezier(0.22, 1, 0.36, 1), opacity 300ms ease, filter 260ms ease",
              } as CSSProperties;

              const reflectionEl = (
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-x-0 top-[calc(100%+5px)] h-[32%] overflow-hidden rounded-2xl opacity-38"
                  style={{
                    maskImage:
                      "linear-gradient(to bottom, rgba(0,0,0,0.8) 0%, transparent 86%)",
                    WebkitMaskImage:
                      "linear-gradient(to bottom, rgba(0,0,0,0.8) 0%, transparent 86%)",
                  }}
                >
                  {slot.coverUrl ? (
                    <img
                      src={slot.coverUrl}
                      alt=""
                      draggable={false}
                      className="h-full w-full object-cover blur-[2.5px] scale-y-[-1]"
                    />
                  ) : (
                    <div className="h-full w-full bg-gradient-to-b from-white/15 to-transparent" />
                  )}
                </div>
              );

              if (isCenter) {
                return (
                  <div
                    key="center"
                    style={wrapperStyle}
                    className="relative aspect-square h-[min(208px,28vh)] w-[min(208px,28vh)]"
                  >
                    <div
                      style={{
                        boxShadow: `0 24px 68px rgba(0,0,0,0.88), 0 0 36px ${palette.accent_glow}, inset 0 1px 0 rgba(255,255,255,0.45)`,
                      }}
                      className="relative h-full w-full overflow-hidden rounded-2xl bg-zinc-900 ring-1 ring-white/55"
                    >
                      {slot.coverUrl ? (
                        <img
                          src={slot.coverUrl}
                          alt={slot.title}
                          draggable={false}
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <div className="flex h-full w-full items-center justify-center">
                          <Disc3 className="h-16 w-16 text-white/30" />
                        </div>
                      )}
                      <div
                        className="pointer-events-none absolute inset-0"
                        style={{
                          background:
                            "linear-gradient(135deg, rgba(255,255,255,0.32) 0%, transparent 30%, transparent 74%, rgba(255,255,255,0.16) 100%)",
                        }}
                      />
                    </div>
                    {reflectionEl}
                  </div>
                );
              }

              const fallbackDir = slot.offset < 0 ? "previous" : "next";
              const slotTag =
                slot.offset === 1
                  ? "Next"
                  : slot.offset === -1
                    ? "Previous"
                    : slot.offset > 1
                      ? "Up Next"
                      : "Earlier";
              const label = slot.title
                ? `Play ${slot.title}${slot.artist ? ` — ${slot.artist}` : ""}`
                : fallbackDir === "previous"
                  ? "Previous song"
                  : "Next song";

              return (
                <button
                  key={slot.offset}
                  type="button"
                  aria-label={label}
                  title={slot.title ? `${slotTag}: ${slot.title}` : label}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (slot.queueIndex !== null && onSelectQueueItem(slot.queueIndex)) {
                      return;
                    }
                    swipe.triggerTrackSwitch(fallbackDir);
                  }}
                  style={wrapperStyle}
                  className="pulse-orbit-wing group/cfcard absolute aspect-square h-[min(198px,27vh)] w-[min(198px,27vh)] cursor-pointer active:scale-95"
                >
                  <div
                    style={{
                      boxShadow:
                        "0 18px 50px rgba(0,0,0,0.78), inset 0 1px 0 rgba(255,255,255,0.34)",
                    }}
                    className="relative h-full w-full overflow-hidden rounded-2xl border border-white/28 bg-zinc-900/92"
                  >
                    {slot.coverUrl ? (
                      <img
                        src={slot.coverUrl}
                        alt={slot.title}
                        draggable={false}
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <div
                        className="flex h-full w-full items-center justify-center"
                        style={{
                          background:
                            "linear-gradient(145deg, rgba(255,255,255,0.12), rgba(14,14,22,0.88))",
                        }}
                      >
                        <Disc3 className="h-9 w-9 text-white/22" />
                      </div>
                    )}
                    <div
                      className="pointer-events-none absolute inset-0"
                      style={{
                        background:
                          slot.offset < 0
                            ? "linear-gradient(90deg, rgba(0,0,0,0.44) 0%, transparent 62%, rgba(255,255,255,0.24) 100%)"
                            : "linear-gradient(270deg, rgba(0,0,0,0.44) 0%, transparent 62%, rgba(255,255,255,0.24) 100%)",
                      }}
                    />
                    {slot.title ? (
                      <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/88 via-black/55 to-transparent px-2.5 pb-2 pt-5 text-left opacity-0 group-hover/cfcard:opacity-100 group-focus-visible/cfcard:opacity-100 transition-opacity duration-200">
                        <div className="text-[10px] font-semibold uppercase tracking-wider text-white/70">
                          {slotTag}
                        </div>
                        <div className="truncate text-xs font-semibold text-white">
                          {slot.title}
                        </div>
                      </div>
                    ) : null}
                  </div>
                  {reflectionEl}
                </button>
              );
            })}
          </div>

          {/* Interactive 5-slot Cover Flow position pips */}
          <div
            aria-label="Cover Flow queue positions"
            data-no-swipe="true"
            className="mt-0.5 flex items-center justify-center gap-1.5"
          >
            {slots.map((slot) => {
              const isCenter = slot.offset === 0;
              const hasTrack = Boolean(slot.title);
              return (
                <button
                  key={slot.offset}
                  type="button"
                  disabled={isCenter}
                  aria-label={
                    isCenter
                      ? "Currently playing"
                      : slot.title
                        ? `Jump to ${slot.title}`
                        : slot.offset < 0
                          ? "Previous song"
                          : "Next song"
                  }
                  onClick={(e) => {
                    e.stopPropagation();
                    if (isCenter) return;
                    if (slot.queueIndex !== null && onSelectQueueItem(slot.queueIndex)) {
                      return;
                    }
                    swipe.triggerTrackSwitch(
                      slot.offset < 0 ? "previous" : "next",
                    );
                  }}
                  style={
                    isCenter
                      ? { backgroundColor: palette.accent_color }
                      : undefined
                  }
                  className={`h-1.5 rounded-full transition-all duration-300 ${
                    isCenter
                      ? "w-6 shadow-sm"
                      : hasTrack
                        ? "w-1.5 bg-white/45 hover:bg-white/85 cursor-pointer"
                        : "w-1.5 bg-white/18 cursor-pointer"
                  }`}
                />
              );
            })}
          </div>
        </div>
      );
    }

    if (artworkStyle === "orbit_carousel") {
      const orbitBiasDeg = -(
        (swipe.isDragging ? swipe.dragOffsetX : swipe.switchNudgeX) * 0.62
      );
      const nodes = buildOrbitCarouselNodes(
        queueItems,
        {
          title: playback.title,
          artist: playback.artist,
          coverUrl: playback.cover_url,
        },
        orbitBiasDeg,
      );
      const orderedPips = [-2, -1, 0, 1, 2] as const;

      return (
        <div className="relative flex w-full flex-col items-center">
          <div
            style={{ perspective: "1200px" }}
            className="relative flex h-[min(272px,36vh)] w-full items-center justify-center"
          >
            {/* Dual-layer luminous tilted 3D orbital track */}
            <div
              aria-hidden="true"
              className="pointer-events-none absolute flex items-center justify-center h-[240px] w-[96%]"
              style={{ transform: "rotateX(76deg) translateY(22px) translateZ(-40px)" }}
            >
              <div
                className="relative h-full w-full rounded-full border border-white/22"
                style={{
                  boxShadow: `0 0 38px ${palette.accent_glow}, inset 0 0 28px ${palette.accent_glow}`,
                }}
              >
                <div
                  style={{
                    ...spinPlayState,
                    background: `conic-gradient(from 0deg, transparent 0deg, ${palette.accent_color} 55deg, rgba(255,255,255,0.65) 75deg, transparent 120deg, transparent 360deg)`,
                    maskImage:
                      "radial-gradient(closest-side, transparent 94%, black 96%, black 100%)",
                    WebkitMaskImage:
                      "radial-gradient(closest-side, transparent 94%, black 96%, black 100%)",
                  }}
                  className="pulse-orbit-sweep absolute -inset-[2px] rounded-full opacity-75"
                />
              </div>
              <div className="absolute h-[70%] w-[70%] rounded-full border border-white/12" />
            </div>

            {nodes.map((node) => {
              const cardStyle = {
                transform: `translate3d(${node.xPercent}%, ${node.yPx}px, ${node.zPx}px) rotateY(${node.rotateYDeg}deg) scale(${node.scale})`,
                opacity: node.opacity,
                zIndex: node.zIndex,
                "--orbit-brightness": String(node.brightness),
                "--orbit-blur": `${node.blurPx}px`,
                transition: swipe.isDragging
                  ? "none"
                  : "transform 440ms cubic-bezier(0.22, 1, 0.36, 1), opacity 320ms ease, filter 260ms ease",
              } as CSSProperties;

              if (node.isFront) {
                return (
                  <div
                    key={node.slotKey}
                    style={cardStyle}
                    className="relative aspect-square h-[min(192px,27vh)] w-[min(192px,27vh)]"
                  >
                    <div
                      style={{
                        ...spinPlayState,
                        boxShadow: `0 26px 70px rgba(0,0,0,0.88), 0 0 36px ${palette.accent_glow}`,
                      }}
                      className="pulse-glass-float relative h-full w-full overflow-hidden rounded-2xl bg-zinc-900 ring-1 ring-white/55"
                    >
                      {node.coverUrl ? (
                        <img
                          src={node.coverUrl}
                          alt={node.title}
                          draggable={false}
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <div className="flex h-full w-full items-center justify-center">
                          <Disc3 className="h-16 w-16 text-white/30" />
                        </div>
                      )}
                      <div
                        className="pointer-events-none absolute inset-0"
                        style={{
                          background:
                            "linear-gradient(135deg, rgba(255,255,255,0.32) 0%, transparent 32%, transparent 72%, rgba(255,255,255,0.16) 100%)",
                        }}
                      />
                    </div>
                  </div>
                );
              }

              const fallbackDir = node.ringOffset < 0 ? "previous" : "next";
              const slotTag =
                node.ringOffset === 1
                  ? "Next"
                  : node.ringOffset === -1
                    ? "Previous"
                    : node.ringOffset > 1
                      ? "Up Next"
                      : "Earlier";
              const label = node.title
                ? `Play ${node.title}${node.artist ? ` — ${node.artist}` : ""}`
                : fallbackDir === "previous"
                  ? "Previous song"
                  : "Next song";

              return (
                <button
                  key={node.slotKey}
                  type="button"
                  aria-label={label}
                  title={node.title ? `${slotTag}: ${node.title}` : label}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (node.queueIndex !== null && onSelectQueueItem(node.queueIndex)) {
                      return;
                    }
                    swipe.triggerTrackSwitch(fallbackDir);
                  }}
                  style={cardStyle}
                  className="pulse-orbit-wing group/orbitcard absolute aspect-square h-[min(176px,24vh)] w-[min(176px,24vh)] overflow-hidden rounded-2xl border border-white/28 bg-zinc-900/92 shadow-[0_18px_50px_rgba(0,0,0,0.78)] active:scale-95 cursor-pointer"
                >
                  {node.coverUrl ? (
                    <img
                      src={node.coverUrl}
                      alt={node.title}
                      draggable={false}
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <div
                      className="flex h-full w-full items-center justify-center"
                      style={{
                        background:
                          "linear-gradient(145deg, rgba(255,255,255,0.12), rgba(14,14,22,0.88))",
                      }}
                    >
                      <Disc3 className="h-8 w-8 text-white/25" />
                    </div>
                  )}
                  <div
                    className="pointer-events-none absolute inset-0"
                    style={{
                      background:
                        node.ringOffset < 0
                          ? "linear-gradient(90deg, rgba(0,0,0,0.44) 0%, transparent 62%, rgba(255,255,255,0.22) 100%)"
                          : "linear-gradient(270deg, rgba(0,0,0,0.44) 0%, transparent 62%, rgba(255,255,255,0.22) 100%)",
                    }}
                  />
                  {node.title ? (
                    <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/88 via-black/55 to-transparent px-2.5 pb-2 pt-5 text-left opacity-0 group-hover/orbitcard:opacity-100 group-focus-visible/orbitcard:opacity-100 transition-opacity duration-200">
                      <div className="text-[10px] font-semibold uppercase tracking-wider text-white/70">
                        {slotTag}
                      </div>
                      <div className="truncate text-xs font-semibold text-white">
                        {node.title}
                      </div>
                    </div>
                  ) : null}
                </button>
              );
            })}
          </div>

          {/* Glossy studio floor reflection beneath Orbit 3D */}
          <div
            aria-hidden="true"
            className="pointer-events-none relative -mt-2 h-7 w-[82%] overflow-hidden"
            style={{
              maskImage:
                "linear-gradient(to bottom, rgba(0,0,0,0.65) 0%, transparent 92%)",
              WebkitMaskImage:
                "linear-gradient(to bottom, rgba(0,0,0,0.65) 0%, transparent 92%)",
            }}
          >
            <div
              className="absolute inset-0 blur-md opacity-75"
              style={{
                background: `radial-gradient(ellipse at center top, ${palette.accent_glow} 0%, transparent 72%)`,
              }}
            />
            {playback.cover_url ? (
              <img
                src={playback.cover_url}
                alt=""
                draggable={false}
                className="mx-auto h-20 w-[min(188px,26vh)] object-cover opacity-30 blur-[4px] scale-y-[-1]"
              />
            ) : null}
          </div>

          {/* Interactive 5-slot orbital position pips */}
          <div
            aria-label="Orbit queue positions"
            data-no-swipe="true"
            className="mt-1 flex items-center justify-center gap-1.5"
          >
            {orderedPips.map((off) => {
              const slotNode = nodes.find((n) => n.ringOffset === off);
              const isCenter = off === 0;
              const hasTrack = Boolean(slotNode?.title);
              return (
                <button
                  key={off}
                  type="button"
                  disabled={isCenter}
                  aria-label={
                    isCenter
                      ? "Currently playing"
                      : slotNode?.title
                        ? `Jump to ${slotNode.title}`
                        : off < 0
                          ? "Previous song"
                          : "Next song"
                  }
                  onClick={(e) => {
                    e.stopPropagation();
                    if (isCenter) return;
                    if (slotNode?.queueIndex != null && onSelectQueueItem(slotNode.queueIndex)) {
                      return;
                    }
                    swipe.triggerTrackSwitch(off < 0 ? "previous" : "next");
                  }}
                  style={
                    isCenter
                      ? { backgroundColor: palette.accent_color }
                      : undefined
                  }
                  className={`h-1.5 rounded-full transition-all duration-300 ${
                    isCenter
                      ? "w-6 shadow-sm"
                      : hasTrack
                        ? "w-1.5 bg-white/45 hover:bg-white/85 cursor-pointer"
                        : "w-1.5 bg-white/18 cursor-pointer"
                  }`}
                />
              );
            })}
          </div>
        </div>
      );
    }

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

    if (artworkStyle === "vinyl_sleeve") {
      return (
        <div className="relative aspect-square w-full flex items-center">
          {/* Peeking rotating LP record tucked behind jacket (wrapper handles positioning, inner disc handles transform rotation) */}
          <div className="absolute right-0 top-[11%] w-[78%] aspect-square">
            <div
              style={{
                ...spinPlayState,
                background:
                  "repeating-radial-gradient(circle at center, #141418 0px, #141418 2px, #0b0b0f 3px, #191920 4.5px)",
              }}
              className="pulse-vinyl-spin relative h-full w-full rounded-full p-[28%] shadow-[0_20px_60px_rgba(0,0,0,0.68)] ring-1 ring-white/15"
            >
              <div className="relative h-full w-full overflow-hidden rounded-full bg-zinc-900 ring-2 ring-black/75">
                {playback.cover_url ? (
                  <img
                    src={playback.cover_url}
                    alt=""
                    className="h-full w-full object-cover"
                  />
                ) : null}
                <div className="absolute top-1/2 left-1/2 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-zinc-950 ring-1 ring-white/40" />
              </div>
            </div>
          </div>

          {/* Outer matte sleeve jacket */}
          <div className="relative z-10 w-[78%] aspect-square overflow-hidden rounded-xl bg-zinc-900 shadow-[0_24px_65px_rgba(0,0,0,0.72)] ring-1 ring-white/25">
            {playback.cover_url ? (
              <img
                src={playback.cover_url}
                alt={playback.title}
                className="h-full w-full object-cover"
              />
            ) : (
              <div className="flex h-full w-full items-center justify-center">
                <Disc3 className="h-16 w-16 text-white/30" />
              </div>
            )}
            <div
              className="pointer-events-none absolute inset-0"
              style={{
                background:
                  "linear-gradient(125deg, rgba(255,255,255,0.18) 0%, transparent 45%, rgba(0,0,0,0.22) 100%)",
              }}
            />
          </div>
        </div>
      );
    }

    if (artworkStyle === "glass_prism") {
      return (
        <div
          style={{
            ...spinPlayState,
            boxShadow: `0 28px 80px rgba(0,0,0,0.62), inset 0 1px 0 rgba(255,255,255,0.35), 0 0 42px ${palette.accent_glow}`,
          }}
          className="pulse-glass-float k2-glass-surface relative aspect-square w-full rounded-[28px] border border-white/28 bg-white/[0.11] p-3.5 backdrop-blur-2xl"
        >
          <div className="relative h-full w-full overflow-hidden rounded-[18px] bg-zinc-900 ring-1 ring-white/25">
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
                  "linear-gradient(140deg, rgba(255,255,255,0.28) 0%, rgba(255,255,255,0.04) 36%, transparent 62%)",
              }}
            />
          </div>
        </div>
      );
    }

    if (artworkStyle === "polaroid_frame") {
      return (
        <div className="w-full rounded-xl bg-[#f4f1ea] p-3 pb-4 shadow-[0_26px_72px_rgba(0,0,0,0.62)] ring-1 ring-black/15 -rotate-2 hover:rotate-0 transition-transform duration-500">
          <div className="aspect-square w-full overflow-hidden rounded-md bg-zinc-200 ring-1 ring-black/10">
            {playback.cover_url ? (
              <img
                src={playback.cover_url}
                alt={playback.title}
                className="h-full w-full object-cover"
              />
            ) : (
              <div className="flex h-full w-full items-center justify-center bg-zinc-800">
                <Disc3 className="h-16 w-16 text-white/35" />
              </div>
            )}
          </div>
          <div className="mt-3 flex items-center justify-between gap-2 px-1">
            <span className="truncate text-xs font-semibold tracking-tight text-zinc-900">
              {playback.album || playback.artist || "K2YouTube Music"}
            </span>
            {playback.duration_ms > 0 ? (
              <span className="shrink-0 font-mono text-[11px] font-medium text-zinc-600">
                {formatTime(playback.duration_ms)}
              </span>
            ) : null}
          </div>
        </div>
      );
    }

    if (artworkStyle === "cassette_deck") {
      return (
        <div className="flex aspect-square w-full items-center justify-center">
          <div className="k2-glass-surface relative flex aspect-[4/3] w-full flex-col justify-between overflow-hidden rounded-2xl border border-white/22 bg-zinc-900/92 p-3.5 shadow-[0_26px_75px_rgba(0,0,0,0.68)]">
            {/* Corner cassette shell screws */}
            <span aria-hidden="true" className="absolute top-2 left-2 h-1.5 w-1.5 rounded-full bg-white/30" />
            <span aria-hidden="true" className="absolute top-2 right-2 h-1.5 w-1.5 rounded-full bg-white/30" />
            <span aria-hidden="true" className="absolute bottom-2 left-2 h-1.5 w-1.5 rounded-full bg-white/30" />
            <span aria-hidden="true" className="absolute bottom-2 right-2 h-1.5 w-1.5 rounded-full bg-white/30" />

            {/* Sticker artwork label & dual-reel cutout window */}
            <div className="relative flex flex-1 flex-col justify-between overflow-hidden rounded-xl border border-white/15 bg-zinc-950 p-2.5">
              {playback.cover_url ? (
                <img
                  src={playback.cover_url}
                  alt={playback.title}
                  className="pointer-events-none absolute inset-0 h-full w-full object-cover opacity-55"
                />
              ) : null}
              <div className="pointer-events-none absolute inset-0 bg-gradient-to-b from-black/70 via-black/35 to-black/75" />

              <div className="relative z-10 flex items-center justify-between gap-2 px-1">
                <span className="truncate text-[10px] font-bold uppercase tracking-widest text-white/90">
                  {playback.artist || "STEREO C-90"}
                </span>
                <span className="shrink-0 rounded bg-white/15 px-1.5 py-0.5 font-mono text-[9px] font-semibold text-white/90">
                  SIDE A
                </span>
              </div>

              <div className="relative z-10 mx-auto flex w-[88%] items-center justify-between gap-2 rounded-full border border-white/25 bg-zinc-950/92 px-3 py-1.5 shadow-inner">
                <div
                  style={spinPlayState}
                  className="pulse-reel-spin relative flex h-9 w-9 shrink-0 items-center justify-center rounded-full border-2 border-white/40 bg-zinc-800"
                >
                  <span className="absolute h-full w-0.5 bg-white/25" />
                  <span className="absolute h-0.5 w-full bg-white/25" />
                  <span className="relative h-3.5 w-3.5 rounded-full bg-zinc-950 ring-1 ring-white/55" />
                </div>
                <div className="h-5 min-w-0 flex-1 rounded border border-white/12 bg-zinc-900/95" />
                <div
                  style={spinPlayState}
                  className="pulse-reel-spin relative flex h-9 w-9 shrink-0 items-center justify-center rounded-full border-2 border-white/40 bg-zinc-800"
                >
                  <span className="absolute h-full w-0.5 bg-white/25" />
                  <span className="absolute h-0.5 w-full bg-white/25" />
                  <span className="relative h-3.5 w-3.5 rounded-full bg-zinc-950 ring-1 ring-white/55" />
                </div>
              </div>
            </div>

            {/* Bottom cassette bridge lip */}
            <div className="mx-auto mt-2.5 flex h-5 w-[72%] items-center justify-around rounded-t-lg border-x border-t border-white/15 bg-zinc-950/95 px-5">
              <span aria-hidden="true" className="h-2 w-2 rounded-full bg-zinc-800 ring-1 ring-white/25" />
              <span aria-hidden="true" className="h-1.5 w-10 rounded-full bg-white/15" />
              <span aria-hidden="true" className="h-2 w-2 rounded-full bg-zinc-800 ring-1 ring-white/25" />
            </div>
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

  const isCoverFlow = artworkStyle === "cover_flow";
  const isOrbit = artworkStyle === "orbit_carousel";
  const isCarouselStage = isCoverFlow || isOrbit;

  return (
    <div className="hidden lg:flex h-full min-h-0 flex-col items-center justify-center overflow-hidden py-4">
      <div
        className={`relative flex flex-col items-center max-w-full ${
          isCarouselStage ? "w-[min(480px,96%)]" : "w-[min(340px,42vh)]"
        }`}
      >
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
          <div className="relative z-10 w-full">
            <div
              role="group"
              aria-label="Album artwork — drag or scroll left and right to switch songs"
              tabIndex={0}
              {...swipe.handlers}
              style={
                isCarouselStage ? { touchAction: "pan-y" } : swipe.containerStyle
              }
              className="group relative w-full select-none rounded-2xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60 cursor-grab active:cursor-grabbing"
            >
              {renderArtworkVisual()}

              {swipe.pendingDirection ? (
                <div className="pointer-events-none absolute inset-x-0 bottom-3 z-30 flex justify-center">
                  <span className="k2-glass-surface rounded-full border border-white/25 bg-black/72 px-3 py-1 text-xs font-semibold text-white shadow-lg backdrop-blur-md">
                    {swipe.pendingDirection === "previous"
                      ? "← Previous Song"
                      : "Next Song →"}
                  </span>
                </div>
              ) : null}

              <button
                type="button"
                data-no-swipe="true"
                aria-label="Previous song"
                title="Previous song (scroll/drag right)"
                onClick={(e) => {
                  e.stopPropagation();
                  swipe.triggerTrackSwitch("previous");
                }}
                className={`k2-glass-surface absolute top-1/2 z-40 -translate-y-1/2 flex h-9 w-9 items-center justify-center rounded-full border border-white/22 bg-black/62 text-white shadow-lg backdrop-blur-md hover:bg-black/82 active:scale-90 transition-all cursor-pointer ${
                  isCarouselStage
                    ? "-left-2 opacity-85 hover:opacity-100"
                    : "-left-4 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100"
                }`}
              >
                <ChevronLeft aria-hidden="true" className="h-4.5 w-4.5" />
              </button>

              <button
                type="button"
                data-no-swipe="true"
                aria-label="Next song"
                title="Next song (scroll/drag left)"
                onClick={(e) => {
                  e.stopPropagation();
                  swipe.triggerTrackSwitch("next");
                }}
                className={`k2-glass-surface absolute top-1/2 z-40 -translate-y-1/2 flex h-9 w-9 items-center justify-center rounded-full border border-white/22 bg-black/62 text-white shadow-lg backdrop-blur-md hover:bg-black/82 active:scale-90 transition-all cursor-pointer ${
                  isCarouselStage
                    ? "-right-2 opacity-85 hover:opacity-100"
                    : "-right-4 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100"
                }`}
              >
                <ChevronRight aria-hidden="true" className="h-4.5 w-4.5" />
              </button>
            </div>
          </div>
        </div>

        <div
          className={`mt-5 w-full ${isCarouselStage ? "text-center" : "text-left"}`}
        >
          <h2 className="truncate text-[20px] font-bold tracking-tight text-white">
            {playback.title || "No Track Playing"}
          </h2>
          <p className="mt-1 truncate text-sm font-medium text-white/78">
            {playback.artist || "Play a song in YouTube Music"}
          </p>
          {playback.album ? (
            <p className="mt-0.5 truncate text-xs text-white/65">
              {playback.album}
            </p>
          ) : null}
        </div>
      </div>
    </div>
  );
  },
  (prev, next) =>
    prev.artworkStyle === next.artworkStyle &&
    prev.visualizerStyle === next.visualizerStyle &&
    prev.beatPulse === next.beatPulse &&
    prev.trackSeed === next.trackSeed &&
    prev.queueItems === next.queueItems &&
    prev.onSelectQueueItem === next.onSelectQueueItem &&
    prev.getLivePositionMs === next.getLivePositionMs &&
    prev.palette.accent_color === next.palette.accent_color &&
    prev.palette.accent_glow === next.palette.accent_glow &&
    prev.playback.title === next.playback.title &&
    prev.playback.artist === next.playback.artist &&
    prev.playback.album === next.playback.album &&
    prev.playback.cover_url === next.playback.cover_url &&
    prev.playback.is_playing === next.playback.is_playing &&
    prev.playback.duration_ms === next.playback.duration_ms &&
    prev.playback.volume === next.playback.volume,
);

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
  const [translateError, setTranslateError] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [liveMs, setLiveMs] = useState(() => getLivePositionMs());
  const [offsetMs, setOffsetMs] = useState(0);
  const [searchOpen, setSearchOpen] = useState(false);
  const [visualsOpen, setVisualsOpen] = useState(false);
  const [translateOpen, setTranslateOpen] = useState(false);
  const [captionTracks, setCaptionTracks] = useState<YtmCaptionTrack[]>([]);
  const [activeCaptionKey, setActiveCaptionKey] = useState<string | null>(null);
  const [customTitle, setCustomTitle] = useState("");
  const [customArtist, setCustomArtist] = useState("");

  const fetchSeqRef = useRef(0);
  const translateSeqRef = useRef(0);
  const durationRef = useRef(playback.duration_ms);
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const lineRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const userScrollingUntilRef = useRef(0);
  const lastActiveIdxRef = useRef(-1);
  const preSwitchNativeLyricsRef = useRef("");
  const queueSyncTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (queueSyncTimerRef.current !== null) {
        window.clearTimeout(queueSyncTimerRef.current);
      }
    };
  }, []);

  const syncQueueNow = useCallback(() => {
    const next = readYtmQueueItems();
    setQueueItems((prev) => (areQueueItemsEqual(prev, next) ? prev : next));
  }, []);

  const handleSelectQueueItem = useCallback(
    (idx: number): boolean => {
      const ok = playYtmQueueItem(idx);
      if (queueSyncTimerRef.current !== null) {
        window.clearTimeout(queueSyncTimerRef.current);
      }
      queueSyncTimerRef.current = window.setTimeout(() => {
        queueSyncTimerRef.current = null;
        syncQueueNow();
      }, 350);
      return ok;
    },
    [syncQueueNow],
  );

  durationRef.current = playback.duration_ms;

  const isFull = mode === "lyrics_full";
  useDialogA11y(overlayRef, undefined, false, isFull);
  const compactSwipe = useArtworkSwipeGesture(triggerTrackDirection);

  const trackId = `${playback.title.trim()}::${playback.artist.trim()}::${playback.album.trim()}`;

  const refreshCaptionTracks = useCallback(() => {
    const state = readYtmCaptionTracks();
    setCaptionTracks(state.tracks);
    setActiveCaptionKey(state.activeKey);
  }, []);

  useEffect(() => {
    refreshCaptionTracks();
    const t = window.setTimeout(refreshCaptionTracks, 750);
    return () => window.clearTimeout(t);
  }, [trackId, translateOpen, refreshCaptionTracks]);

  // Escape key closes open popovers/search first, or exits lyrics view
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (searchOpen) {
        e.preventDefault();
        setSearchOpen(false);
        return;
      }
      if (translateOpen) {
        e.preventDefault();
        setTranslateOpen(false);
        return;
      }
      if (visualsOpen) {
        e.preventDefault();
        setVisualsOpen(false);
        return;
      }
      onModeChange("none");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onModeChange, searchOpen, translateOpen, visualsOpen]);

  // Sync immediately when paused or seeked without burning CPU on an idle rAF loop
  useEffect(() => {
    setLiveMs(getLivePositionMs());
  }, [playback.position_ms, playback.is_playing, getLivePositionMs]);

  // Adaptive playback clock: 30 FPS only for active synced word-sweep styles, ~7 FPS for line-only
  // synced styles, ~4 FPS for Queue / unsynced / instrumental, and 0 FPS when paused/hidden.
  const hasSyncedLyrics = Boolean(lyrics?.synced && !lyrics.instrumental && lyrics.lines.length > 0);
  const needsWordSweepClock =
    rightTab === "lyrics" &&
    hasSyncedLyrics &&
    (config.lyrics.style === "apple_music" ||
      config.lyrics.style === "karaoke_glow" ||
      config.lyrics.style === "neon_wave");

  useEffect(() => {
    if (!playback.is_playing) {
      return undefined;
    }

    let rafId = 0;
    let lastCommit = 0;
    const minIntervalMs = needsWordSweepClock
      ? 33
      : rightTab === "lyrics" && hasSyncedLyrics
        ? 140
        : 250;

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
  }, [playback.is_playing, rightTab, hasSyncedLyrics, needsWordSweepClock, getLivePositionMs]);

  // Refresh live Up Next queue whenever Queue tab, Split View, or 3D Carousel styles are active.
  // Deduplicates via `areQueueItemsEqual` so ArtworkShowcase never re-renders unnecessarily, and
  // performs a fast 450ms follow-up sync after track switches while YouTube Music updates `selected`.
  useEffect(() => {
    const needQueue =
      rightTab === "queue" ||
      mode === "lyrics_split" ||
      (isFull &&
        (config.appearance.artwork_style === "cover_flow" ||
          config.appearance.artwork_style === "orbit_carousel"));
    if (!needQueue) return;
    syncQueueNow();
    const fastSync = window.setTimeout(syncQueueNow, 450);
    const timer = window.setInterval(syncQueueNow, 1800);
    return () => {
      window.clearTimeout(fastSync);
      window.clearInterval(timer);
    };
  }, [rightTab, mode, isFull, config.appearance.artwork_style, trackId, syncQueueNow]);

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
          const nativeSig = nativeLines ? nativeLines.join("\n") : "";
          if (
            nativeLines &&
            nativeLines.length > 0 &&
            nativeSig !== preSwitchNativeLyricsRef.current
          ) {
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

  // Reset old lyrics, scroll position, and clock immediately whenever track changes so Next Track starts from top / 0:00
  useEffect(() => {
    fetchSeqRef.current += 1;
    translateSeqRef.current += 1;
    preSwitchNativeLyricsRef.current = readYtmNativeLyrics()?.join("\n") ?? "";
    lineRefs.current = [];
    lastActiveIdxRef.current = -1;
    userScrollingUntilRef.current = 0;

    setOffsetMs(0);
    setLiveMs(0);
    setLyrics(null);
    setTranslations(null);
    setTranslating(false);
    setTranslateError(null);
    setErrorMsg(null);
    setCustomTitle(playback.title);
    setCustomArtist(playback.artist);
    setSearchOpen(false);
    scrollContainerRef.current?.scrollTo({ top: 0, behavior: "auto" });

    if (!playback.title.trim()) {
      setLoading(false);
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
      setTranslateError(null);
      return;
    }

    setTranslations(null);
    setTranslating(true);
    setTranslateError(null);
    void invoke<string[]>("translate_lyrics", {
      trackKey: lyrics.track_key,
      targetLang: config.lyrics.target_language,
      lines: lyrics.lines.map((l) => l.text),
    })
      .then((translated) => {
        if (translateSeqRef.current !== seq) return;
        setTranslations(translated);
        setTranslating(false);
        setTranslateError(null);
      })
      .catch((err: unknown) => {
        if (translateSeqRef.current !== seq) return;
        setTranslating(false);
        setTranslateError(
          err instanceof Error
            ? err.message
            : typeof err === "string"
              ? err
              : "Translation unavailable",
        );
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
    let lo = 0;
    let hi = lyrics.lines.length - 1;
    let ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      const line = lyrics.lines[mid];
      if (line && line.time_ms <= t) {
        ans = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return ans;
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

  // Always snap to top (or active line if mid-song) on layout/tab/track switches
  useEffect(() => {
    const idx = activeIndexRef.current;
    if (rightTab === "lyrics") {
      const frame = window.requestAnimationFrame(() => {
        if (idx >= 0) {
          scrollActiveLineIntoView(idx, false);
        } else {
          scrollContainerRef.current?.scrollTo({ top: 0, behavior: "auto" });
        }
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

  const selectTranslationLanguage = (langCode: string | null) => {
    if (!langCode) {
      onConfigChange({
        ...config,
        lyrics: {
          ...config.lyrics,
          translation_enabled: false,
        },
      });
      return;
    }
    onConfigChange({
      ...config,
      lyrics: {
        ...config.lyrics,
        translation_enabled: true,
        target_language: langCode,
      },
    });
  };

  const progressRatio =
    playback.duration_ms > 0
      ? Math.max(0, Math.min(1, liveMs / playback.duration_ms))
      : 0;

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
      ref={overlayRef}
      tabIndex={isFull ? -1 : undefined}
      role={isFull ? "dialog" : "region"}
      aria-modal={isFull ? true : undefined}
      aria-label="Synced Lyrics and Now Playing"
      className={
        isFull
          ? "pointer-events-auto fixed inset-0 z-40 flex flex-col overflow-hidden text-white select-none"
          : "k2-glass-surface pointer-events-auto fixed top-0 right-0 bottom-0 z-40 w-[440px] max-w-[92vw] flex flex-col overflow-hidden text-white border-l border-white/14 shadow-2xl select-none"
      }
      style={{
        backgroundColor: "#0a0b10",
        backgroundImage: `linear-gradient(145deg, ${palette.bg_primary}, rgba(10, 11, 16, 0.98))`,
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
          <div className="absolute inset-0 bg-gradient-to-b from-black/40 via-black/44 to-black/78" />
        </div>
      ) : playback.cover_url ? (
        <div className="pointer-events-none absolute inset-0 overflow-hidden bg-[#09090d]">
          <img
            src={playback.cover_url}
            alt=""
            className={`pulse-ambient-bg h-full w-full object-cover blur-[88px] saturate-[1.55] ${
              isFull ? "opacity-60" : "opacity-42"
            }`}
          />
          <div className="absolute inset-0 bg-gradient-to-b from-black/40 via-black/46 to-black/82" />
        </div>
      ) : (
        <div
          className="pointer-events-none absolute inset-0 bg-[#09090d]"
          style={{
            backgroundImage: `radial-gradient(circle at 24% 30%, ${palette.accent_glow}, transparent 58%)`,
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

      {/* Whisper-Quiet Floating Top Controls (panel-width aware so Split View never overlaps) */}
      <header
        className={
          isFull
            ? "relative z-20 shrink-0 px-4 sm:px-6 pt-3 pb-1"
            : "k2-glass-surface relative z-20 shrink-0 border-b border-white/10 bg-black/28 px-3.5 py-2.5 backdrop-blur-md"
        }
      >
        <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-2">
          {/* Left segmented view switcher */}
          <div className="flex items-center gap-2 min-w-0 max-w-full">
            {!isFull ? (
              <div className="flex items-center gap-1.5 shrink-0 text-xs font-semibold text-white/95">
                <Music2
                  aria-hidden="true"
                  className="h-3.5 w-3.5 shrink-0"
                  style={{ color: palette.accent_color }}
                />
                <span>{rightTab === "queue" ? "Up Next" : "Lyrics"}</span>
              </div>
            ) : (
              <div
                role="tablist"
                aria-label="Lyrics and Queue views"
                className="k2-glass-surface flex items-center gap-1 shrink-0 rounded-full bg-white/[0.08] p-0.5 backdrop-blur-md opacity-88 hover:opacity-100 transition-opacity"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={rightTab === "lyrics"}
                  onClick={() => setRightTab("lyrics")}
                  className={`rounded-full px-3 py-1 text-xs font-medium active:scale-95 transition-all cursor-pointer ${
                    rightTab === "lyrics"
                      ? "bg-white/20 text-white"
                      : "text-white/75 hover:text-white"
                  }`}
                >
                  Lyrics
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={rightTab === "queue"}
                  onClick={() => setRightTab("queue")}
                  className={`rounded-full px-3 py-1 text-xs font-medium active:scale-95 transition-all cursor-pointer ${
                    rightTab === "queue"
                      ? "bg-white/20 text-white"
                      : "text-white/75 hover:text-white"
                  }`}
                >
                  Up Next
                </button>
              </div>
            )}
            {translating ? (
              <span
                role="status"
                aria-live="polite"
                className="truncate rounded-full bg-white/12 px-2.5 py-0.5 text-xs text-white/90"
              >
                {isFull
                  ? `Translating (${config.lyrics.target_language.toUpperCase()})…`
                  : `${config.lyrics.target_language.toUpperCase()}…`}
              </span>
            ) : null}
          </div>

          {/* Right quiet floating action cluster (wraps gracefully instead of overlapping Left) */}
          <div
            className={`flex flex-wrap items-center justify-end ml-auto max-w-full transition-opacity duration-200 ${
              isFull ? "gap-1.5" : "gap-1"
            } ${
              isFull && !visualsOpen && !searchOpen
                ? "opacity-85 hover:opacity-100 focus-within:opacity-100"
                : "opacity-100"
            }`}
          >
            {rightTab === "lyrics" && lyrics?.synced && !lyrics.instrumental ? (
              <div
                title="Adjust Lyrics Sync Timing"
                role="group"
                aria-label="Lyrics Sync Timing Offset"
                className={`k2-glass-surface ${
                  isFull ? "hidden sm:flex" : "flex"
                } items-center rounded-full bg-white/[0.1] border border-white/12 overflow-hidden backdrop-blur-md`}
              >
                <button
                  type="button"
                  onClick={() => setOffsetMs((v) => v - 500)}
                  aria-label="Delay lyrics by 0.5 seconds"
                  className="flex h-7 w-7 items-center justify-center text-white/85 hover:bg-white/15 hover:text-white active:scale-95 transition-all cursor-pointer"
                >
                  <Minus aria-hidden="true" className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  onClick={() => setOffsetMs(0)}
                  title="Reset Sync Offset"
                  aria-label={`Sync offset ${offsetMs === 0 ? "0.0s" : `${(offsetMs / 1000).toFixed(1)}s`}. Click to reset`}
                  className="px-1.5 text-xs tabular-nums text-white/90 hover:text-white cursor-pointer"
                >
                  {offsetMs === 0
                    ? "0.0s"
                    : `${offsetMs > 0 ? "+" : ""}${(offsetMs / 1000).toFixed(1)}s`}
                </button>
                <button
                  type="button"
                  onClick={() => setOffsetMs((v) => v + 500)}
                  aria-label="Advance lyrics by 0.5 seconds"
                  className="flex h-7 w-7 items-center justify-center text-white/85 hover:bg-white/15 hover:text-white active:scale-95 transition-all cursor-pointer"
                >
                  <Plus aria-hidden="true" className="h-3 w-3" />
                </button>
              </div>
            ) : null}

            <button
              type="button"
              onClick={() => {
                setVisualsOpen((v) => !v);
                setTranslateOpen(false);
                setSearchOpen(false);
              }}
              aria-expanded={visualsOpen}
              aria-label="Music Visual Styles"
              title="Music Visual Styles (Visualizer & Artwork)"
              className={`k2-glass-surface flex items-center justify-center gap-1.5 rounded-full ${
                isFull ? "h-8 px-2.5" : "h-8 w-8"
              } text-xs font-medium backdrop-blur-md active:scale-95 transition-all cursor-pointer ${
                visualsOpen
                  ? "bg-white/24 text-white border border-white/30"
                  : "bg-white/[0.1] text-white/90 hover:bg-white/18 hover:text-white"
              }`}
            >
              <Sparkles aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
              {isFull ? <span className="hidden md:inline">Visuals</span> : null}
            </button>

            <button
              type="button"
              onClick={() => {
                setTranslateOpen((v) => !v);
                setVisualsOpen(false);
                setSearchOpen(false);
              }}
              aria-expanded={translateOpen}
              aria-pressed={config.lyrics.translation_enabled}
              aria-label={`Translate lyrics (${
                config.lyrics.translation_enabled
                  ? config.lyrics.target_language.toUpperCase()
                  : "Off — choose Khmer or English"
              })`}
              title="Translate Lyrics (Khmer / English)"
              className={`k2-glass-surface flex items-center justify-center gap-1.5 rounded-full ${
                isFull || config.lyrics.translation_enabled
                  ? "h-8 px-2.5"
                  : "h-8 w-8"
              } text-xs font-medium backdrop-blur-md active:scale-95 transition-all cursor-pointer ${
                config.lyrics.translation_enabled || translateOpen
                  ? "bg-white/24 text-white border border-white/30"
                  : "bg-white/[0.1] text-white/90 hover:bg-white/18 hover:text-white"
              }`}
            >
              <Languages aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
              {config.lyrics.translation_enabled ? (
                <span>
                  {TRANSLATE_LANGUAGES.find(
                    (l) => l.code === config.lyrics.target_language,
                  )?.badge ?? config.lyrics.target_language.toUpperCase()}
                </span>
              ) : isFull ? (
                <span>Translate</span>
              ) : null}
            </button>

            <button
              type="button"
              onClick={() => {
                setSearchOpen((v) => !v);
                setTranslateOpen(false);
                setVisualsOpen(false);
              }}
              aria-expanded={searchOpen}
              aria-label="Search or Fix Track Lyrics"
              title="Search or Fix Track Lyrics"
              className={`k2-glass-surface flex h-8 w-8 items-center justify-center rounded-full backdrop-blur-md active:scale-95 transition-all cursor-pointer ${
                searchOpen
                  ? "bg-white/24 text-white border border-white/30"
                  : "bg-white/[0.1] text-white/90 hover:bg-white/18 hover:text-white"
              }`}
            >
              <Search aria-hidden="true" className="h-3.5 w-3.5" />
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
              aria-label="Refresh Lyrics"
              title="Refresh Lyrics"
              className="k2-glass-surface flex h-8 w-8 items-center justify-center rounded-full bg-white/[0.1] text-white/90 backdrop-blur-md hover:bg-white/18 hover:text-white active:scale-95 transition-all cursor-pointer"
            >
              <RefreshCw
                aria-hidden="true"
                className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`}
              />
            </button>

            <button
              type="button"
              onClick={() =>
                onModeChange(isFull ? "lyrics_split" : "lyrics_full")
              }
              aria-label={isFull ? "Switch to Split View" : "Expand Full Screen"}
              title={isFull ? "Switch to Split View" : "Expand Full Screen"}
              className="k2-glass-surface flex h-8 w-8 items-center justify-center rounded-full bg-white/[0.1] text-white/90 backdrop-blur-md hover:bg-white/18 hover:text-white active:scale-95 transition-all cursor-pointer"
            >
              {isFull ? (
                <Minimize2 aria-hidden="true" className="h-3.5 w-3.5" />
              ) : (
                <Maximize2 aria-hidden="true" className="h-3.5 w-3.5" />
              )}
            </button>

            <button
              type="button"
              onClick={() => onModeChange("none")}
              aria-label="Close Lyrics"
              title="Close (Esc)"
              className="k2-glass-surface flex h-8 w-8 items-center justify-center rounded-full bg-white/[0.1] text-white/90 backdrop-blur-md hover:bg-white/20 hover:text-white active:scale-95 transition-all cursor-pointer"
            >
              <X aria-hidden="true" className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {/* Collapsible Translate & Artist Subtitles (CC) Drawer */}
        {translateOpen ? (
          <div className="k2-glass-surface mt-2.5 flex flex-col gap-2.5 rounded-2xl border border-white/16 bg-zinc-950/92 px-4 py-3 backdrop-blur-2xl shadow-xl">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div
                role="group"
                aria-label="Translation Language"
                className="flex flex-wrap items-center gap-1.5"
              >
                <span className="text-xs font-semibold uppercase tracking-wider text-white/75 mr-1">
                  Translate
                </span>
                <button
                  type="button"
                  aria-pressed={!config.lyrics.translation_enabled}
                  onClick={() => selectTranslationLanguage(null)}
                  className={`rounded-full px-3 py-1 text-xs font-medium active:scale-95 transition-all cursor-pointer ${
                    !config.lyrics.translation_enabled
                      ? "bg-white text-zinc-950 font-semibold"
                      : "bg-white/12 text-white/90 hover:bg-white/22"
                  }`}
                >
                  Off
                </button>
                {QUICK_TRANSLATE_PRIMARY.map((lang) => {
                  const active =
                    config.lyrics.translation_enabled &&
                    config.lyrics.target_language === lang.code;
                  return (
                    <button
                      key={lang.code}
                      type="button"
                      aria-pressed={active}
                      onClick={() => selectTranslationLanguage(lang.code)}
                      className={`rounded-full px-3 py-1 text-xs font-medium active:scale-95 transition-all cursor-pointer ${
                        active
                          ? "bg-white text-zinc-950 font-semibold"
                          : "bg-white/12 text-white/90 hover:bg-white/22"
                      }`}
                    >
                      {lang.label}
                    </button>
                  );
                })}
                <label htmlFor="k2-quick-translate-other" className="sr-only">
                  Other translation language
                </label>
                <select
                  id="k2-quick-translate-other"
                  value={
                    OTHER_TRANSLATE_LANGUAGES.some(
                      (l) => l.code === config.lyrics.target_language,
                    )
                      ? config.lyrics.target_language
                      : ""
                  }
                  onChange={(e) => {
                    if (e.target.value) {
                      selectTranslationLanguage(e.target.value);
                    }
                  }}
                  className="rounded-full border border-white/18 bg-zinc-900 px-3 py-1 text-xs text-white focus:border-white/50 focus:outline-none cursor-pointer"
                >
                  <option value="">More languages…</option>
                  {OTHER_TRANSLATE_LANGUAGES.map((l) => (
                    <option key={l.code} value={l.code}>
                      {l.label}
                    </option>
                  ))}
                </select>
              </div>
              {translateError ? (
                <span role="alert" className="text-xs text-rose-300">
                  {translateError}
                </span>
              ) : null}
            </div>

            <div className="border-t border-white/10 pt-2.5 flex flex-wrap items-center justify-between gap-2">
              <div
                role="group"
                aria-label="Artist Subtitles"
                className="flex flex-wrap items-center gap-1.5"
              >
                <span className="text-xs font-semibold uppercase tracking-wider text-white/75 mr-1">
                  Artist Subtitles
                </span>
                <button
                  type="button"
                  aria-pressed={activeCaptionKey === null}
                  onClick={() => {
                    setYtmCaptionTrack(null);
                    setActiveCaptionKey(null);
                  }}
                  className={`rounded-full px-3 py-1 text-xs font-medium active:scale-95 transition-all cursor-pointer ${
                    activeCaptionKey === null
                      ? "bg-white text-zinc-950 font-semibold"
                      : "bg-white/12 text-white/90 hover:bg-white/22"
                  }`}
                >
                  Off
                </button>
                {captionTracks.length > 0 ? (
                  captionTracks.map((track) => {
                    const active = activeCaptionKey === track.key;
                    return (
                      <button
                        key={track.key}
                        type="button"
                        aria-pressed={active}
                        onClick={() => {
                          setYtmCaptionTrack(track);
                          setActiveCaptionKey(track.key);
                        }}
                        className={`rounded-full px-3 py-1 text-xs font-medium active:scale-95 transition-all cursor-pointer ${
                          active
                            ? "bg-white text-zinc-950 font-semibold"
                            : "bg-white/12 text-white/90 hover:bg-white/22"
                        }`}
                      >
                        {track.label}
                      </button>
                    );
                  })
                ) : (
                  <span className="text-xs text-white/65 px-1">
                    No subtitles by artist for this track
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={refreshCaptionTracks}
                aria-label="Re-check artist subtitles"
                className="text-xs font-medium text-white/75 hover:text-white cursor-pointer"
              >
                Re-check
              </button>
            </div>
          </div>
        ) : null}

        {/* Collapsible Live Music Visuals Bar */}
        {visualsOpen ? (
          <div className="k2-glass-surface mt-2.5 flex flex-wrap items-center gap-x-5 gap-y-2 rounded-2xl border border-white/14 bg-black/58 px-4 py-2.5 backdrop-blur-2xl">
            <div
              role="group"
              aria-label="Visualizer Style"
              className="flex flex-wrap items-center gap-1.5"
            >
              <span className="text-xs font-semibold uppercase tracking-wider text-white/70 mr-1">
                Visualizer
              </span>
              {QUICK_VISUALIZERS.map((v) => {
                const active = config.appearance.visualizer_style === v.id;
                return (
                  <button
                    key={v.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() =>
                      onConfigChange({
                        ...config,
                        appearance: {
                          ...config.appearance,
                          visualizer_style: v.id,
                        },
                      })
                    }
                    className={`rounded-full px-2.5 py-1 text-xs font-medium active:scale-95 transition-all cursor-pointer ${
                      active
                        ? "bg-white text-zinc-950 font-semibold"
                        : "bg-white/12 text-white/85 hover:bg-white/22"
                    }`}
                  >
                    {v.label}
                  </button>
                );
              })}
            </div>

            {isFull ? (
              <div
                role="group"
                aria-label="Artwork Showcase Style"
                className="flex flex-wrap items-center gap-1.5"
              >
                <span className="text-xs font-semibold uppercase tracking-wider text-white/70 mr-1">
                  Artwork
                </span>
                {ARTWORK_STYLE_OPTIONS.map((a) => {
                  const active = config.appearance.artwork_style === a.id;
                  return (
                    <button
                      key={a.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() =>
                        onConfigChange({
                          ...config,
                          appearance: {
                            ...config.appearance,
                            artwork_style: a.id,
                          },
                        })
                      }
                      className={`rounded-full px-2.5 py-1 text-xs font-medium active:scale-95 transition-all cursor-pointer ${
                        active
                          ? "bg-white text-zinc-950 font-semibold"
                          : "bg-white/12 text-white/85 hover:bg-white/22"
                      }`}
                    >
                      {a.shortLabel}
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
            className="k2-glass-surface mt-2.5 flex flex-wrap items-center gap-2 rounded-2xl border border-white/14 bg-black/58 p-2.5 backdrop-blur-2xl"
          >
            <label htmlFor="k2-lyrics-search-title" className="sr-only">
              Song title
            </label>
            <input
              id="k2-lyrics-search-title"
              type="text"
              value={customTitle}
              onChange={(e) => setCustomTitle(e.target.value)}
              placeholder="Song title..."
              className="flex-1 min-w-[140px] rounded-xl border border-white/18 bg-white/[0.08] px-3 py-1.5 text-xs text-white placeholder:text-white/60 focus:border-white/45"
            />
            <label htmlFor="k2-lyrics-search-artist" className="sr-only">
              Artist name
            </label>
            <input
              id="k2-lyrics-search-artist"
              type="text"
              value={customArtist}
              onChange={(e) => setCustomArtist(e.target.value)}
              placeholder="Artist name..."
              className="flex-1 min-w-[120px] rounded-xl border border-white/18 bg-white/[0.08] px-3 py-1.5 text-xs text-white placeholder:text-white/60 focus:border-white/45"
            />
            <button
              type="submit"
              className="rounded-xl bg-white px-4 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-white/90 active:scale-95 transition-all cursor-pointer"
            >
              Search
            </button>
          </form>
        ) : null}
      </header>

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
            queueItems={queueItems}
            onSelectQueueItem={handleSelectQueueItem}
            getLivePositionMs={getLivePositionMs}
          />
        ) : isCinema ? (
          <div
            {...compactSwipe.handlers}
            style={compactSwipe.containerStyle}
            tabIndex={0}
            aria-label="Current track — drag or scroll left and right to switch songs"
            title="Drag or scroll left/right to switch songs"
            className="shrink-0 mt-1 mb-2 flex items-center gap-3 rounded-full border border-white/12 bg-black/28 px-4 py-2 backdrop-blur-md max-w-full select-none cursor-grab active:cursor-grabbing focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50"
          >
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
          <div
            {...compactSwipe.handlers}
            style={compactSwipe.containerStyle}
            tabIndex={0}
            aria-label="Current track — drag or scroll left and right to switch songs"
            title="Drag or scroll left/right to switch songs"
            className="shrink-0 flex items-center gap-3.5 pb-3.5 border-b border-white/10 select-none cursor-grab active:cursor-grabbing focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50 rounded-lg"
          >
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
              <span className="text-xs font-semibold uppercase tracking-wider text-white/75">
                Up Next ({queueItems.length})
              </span>
              <button
                type="button"
                onClick={() => setQueueItems(readYtmQueueItems())}
                className="text-xs font-medium text-white/75 hover:text-white cursor-pointer"
              >
                Refresh
              </button>
            </div>
            {queueItems.length === 0 ? (
              <div className="flex h-48 flex-col items-center justify-center text-center text-white/70">
                <ListMusic aria-hidden="true" className="h-9 w-9 mb-2 opacity-50" />
                <p className="text-sm font-medium text-white/90">
                  No queue items loaded yet
                </p>
                <p className="mt-1 text-xs text-white/65 max-w-xs">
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
                    aria-current={item.selected ? "true" : undefined}
                    onClick={() => handleSelectQueueItem(item.index)}
                    className={`flex items-center gap-3 rounded-xl px-3 py-2 text-left active:scale-[0.99] transition-all cursor-pointer ${
                      item.selected
                        ? "bg-white/16 ring-1 ring-white/25"
                        : "hover:bg-white/[0.09]"
                    }`}
                  >
                    <div className="relative h-10 w-10 shrink-0 overflow-hidden rounded-lg bg-white/10 ring-1 ring-white/12">
                      <div className="flex h-full w-full items-center justify-center">
                        <Music2
                          aria-hidden="true"
                          className="h-4 w-4 text-white/55"
                        />
                      </div>
                      {item.coverUrl ? (
                        <img
                          src={item.coverUrl}
                          alt=""
                          loading="lazy"
                          onError={(e) => {
                            e.currentTarget.style.display = "none";
                          }}
                          className="absolute inset-0 h-full w-full object-cover"
                        />
                      ) : null}
                    </div>
                    <div className="flex-1 min-w-0">
                      <div
                        className={`truncate text-sm font-medium ${
                          item.selected ? "text-white" : "text-white/92"
                        }`}
                      >
                        {item.title}
                      </div>
                      <div className="truncate text-xs text-white/70">
                        {item.artist}
                      </div>
                    </div>
                    {item.duration ? (
                      <span className="shrink-0 text-xs tabular-nums text-white/68">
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
              <div className="flex h-full flex-col items-center justify-center text-center px-4">
                <Music2 aria-hidden="true" className="h-12 w-12 text-white/35 mb-3" />
                <p className="text-lg font-semibold text-white/92">
                  Start Playing Music
                </p>
                <p className="mt-1.5 max-w-sm text-sm text-white/70">
                  Synced lyrics and real-time translations will appear here
                  automatically.
                </p>
                <p className="mt-4 text-xs tracking-wide text-white/65">
                  K2YouTube Music • Developed by Kun
                </p>
              </div>
            ) : loading ? (
              <div
                role="status"
                aria-live="polite"
                className="flex h-full flex-col items-center justify-center text-center"
              >
                <div
                  className="h-8 w-8 animate-spin rounded-full border-2 border-white/20"
                  style={{ borderTopColor: palette.accent_color }}
                />
                <p className="mt-3 text-sm text-white/85">
                  Fetching synced lyrics for “{playback.title}”...
                </p>
              </div>
            ) : errorMsg ? (
              <div
                role="alert"
                className="flex h-full flex-col items-center justify-center text-center px-4"
              >
                <p className="text-base font-medium text-white/95">
                  Unable to Load Lyrics
                </p>
                <p className="mt-1 text-xs text-white/72 max-w-md">{errorMsg}</p>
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
                  className="mt-4 inline-flex items-center gap-1.5 rounded-full bg-white/16 px-4 py-2 text-xs font-semibold text-white hover:bg-white/24 active:scale-95 transition-all cursor-pointer"
                >
                  <RefreshCw aria-hidden="true" className="h-3.5 w-3.5" />
                  <span>Retry</span>
                </button>
              </div>
            ) : lyrics?.instrumental ? (
              <div className="flex h-full flex-col items-center justify-center text-center">
                <span className="pulse-note-breathe text-5xl text-white/85">
                  ♪
                </span>
                <p className="mt-3 text-lg font-semibold text-white/92">
                  Instrumental Track
                </p>
              </div>
            ) : !lyrics || lyrics.lines.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center text-center px-4">
                <Music2 aria-hidden="true" className="h-10 w-10 text-white/35 mb-3" />
                <p className="text-lg font-semibold text-white/92">
                  No Lyrics Found for This Track
                </p>
                <p className="mt-1 text-xs text-white/72 max-w-sm">
                  Searched: “{playback.title}”
                  {playback.artist ? ` — ${playback.artist}` : ""}
                </p>
                <button
                  type="button"
                  onClick={() => setSearchOpen(true)}
                  className="mt-4 inline-flex items-center gap-1.5 rounded-full bg-white/16 px-4 py-2 text-xs font-semibold text-white hover:bg-white/24 active:scale-95 transition-all cursor-pointer"
                >
                  <Search aria-hidden="true" className="h-3.5 w-3.5" />
                  <span>Edit Title &amp; Search Manually</span>
                </button>
              </div>
            ) : (
              <div className="flex flex-col gap-5 pb-40">
                {showInstrumentalPulse ? (
                  <div
                    aria-hidden="true"
                    className={`pulse-note-breathe text-2xl text-white/85 ${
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
                      : Math.min(2.6, 0.75 + distance * 0.48);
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
                      aria-current={isActive ? "true" : undefined}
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
                      className={`pulse-lyric-line group block w-full rounded-xl px-3.5 py-1.5 transition-all duration-300 hover:bg-white/[0.07] ${
                        isCinema ? "text-center" : "text-left"
                      } ${
                        isSpotlight && !isCinema
                          ? "border-l-4 bg-white/[0.07]"
                          : ""
                      } ${lyrics.synced ? "cursor-pointer" : "cursor-default"} ${
                        isActive
                          ? "opacity-100"
                          : isPast
                            ? "opacity-56 hover:opacity-90"
                            : "opacity-66 hover:opacity-92"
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
                          <span className="text-white/95">{line.text}</span>
                        )}
                      </div>

                      {config.lyrics.translation_enabled && translatedText ? (
                        <div
                          style={{
                            fontSize: `${isFull ? subFontSizePx : Math.max(13, subFontSizePx - 2)}px`,
                            lineHeight: 1.46,
                          }}
                          className={`mt-1.5 font-normal break-words transition-opacity ${
                            isActive ? "text-white/90" : "text-white/78"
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
            ? "relative z-20 shrink-0 bg-gradient-to-t from-black/68 via-black/34 to-transparent"
            : "k2-glass-surface relative z-20 shrink-0 border-t border-white/10 bg-black/48 backdrop-blur-xl"
        }
      >
        {/* Accessible 24px hit-height seek slider (pointer + keyboard Left/Right/Home/End) */}
        <div
          role="slider"
          tabIndex={playback.duration_ms > 0 ? 0 : -1}
          aria-label="Seek track position"
          aria-valuemin={0}
          aria-valuemax={Math.max(0, playback.duration_ms)}
          aria-valuenow={Math.min(liveMs, Math.max(0, playback.duration_ms))}
          aria-valuetext={`${formatTime(liveMs)} of ${formatTime(playback.duration_ms)}`}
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
          onKeyDown={(e) => {
            if (playback.duration_ms <= 0) return;
            let nextMs: number | null = null;
            if (e.key === "ArrowRight") nextMs = liveMs + 5000;
            else if (e.key === "ArrowLeft") nextMs = liveMs - 5000;
            else if (e.key === "PageUp") nextMs = liveMs + 15000;
            else if (e.key === "PageDown") nextMs = liveMs - 15000;
            else if (e.key === "Home") nextMs = 0;
            else if (e.key === "End") nextMs = playback.duration_ms;
            if (nextMs !== null) {
              e.preventDefault();
              e.stopPropagation();
              sendPlayback({
                action: "seek_ms",
                value: Math.max(0, Math.min(playback.duration_ms, nextMs)),
              });
            }
          }}
          className="group relative h-6 -mt-3 pt-2.5 w-full cursor-pointer flex items-center"
        >
          <div className="h-[3px] group-hover:h-[5px] group-focus-visible:h-[5px] w-full bg-white/22 transition-all overflow-hidden">
            <div
              className="h-full bg-white/95 transition-all duration-100"
              style={{
                width: `${(progressRatio * 100).toFixed(2)}%`,
              }}
            />
          </div>
        </div>

        <div
          className={`flex items-center justify-between pb-3 pt-0.5 ${
            isFull ? "gap-4 px-5" : "gap-2 px-4"
          }`}
        >
          {/* Left Zone: Mini Track Card (Full-Screen) / Time (Split) */}
          {isFull ? (
            <div className="flex flex-1 items-center gap-3 min-w-0">
              <div className="h-10 w-10 shrink-0 overflow-hidden rounded-lg bg-white/10 ring-1 ring-white/15">
                {playback.cover_url ? (
                  <img
                    src={playback.cover_url}
                    alt=""
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <div className="flex h-full w-full items-center justify-center">
                    <Disc3 aria-hidden="true" className="h-5 w-5 text-white/50" />
                  </div>
                )}
              </div>
              <div className="min-w-0">
                <div className="truncate text-xs font-semibold text-white">
                  {playback.title || "No Track Playing"}
                </div>
                <div className="truncate text-xs text-white/70">
                  {playback.artist || "YouTube Music"}
                </div>
              </div>
            </div>
          ) : (
            <div className="text-xs tabular-nums text-white/78 shrink-0">
              {formatTime(liveMs)} / {formatTime(playback.duration_ms)}
            </div>
          )}

          {/* Center Zone: Clean Transport Controls */}
          <div
            className={`flex items-center shrink-0 ${
              isFull ? "gap-3" : "gap-1.5"
            }`}
          >
            <button
              type="button"
              onClick={() => {
                if (
                  isFull &&
                  (config.appearance.artwork_style === "cover_flow" ||
                    config.appearance.artwork_style === "orbit_carousel")
                ) {
                  const prevSlot = buildCoverFlowSlots(queueItems, {
                    title: playback.title,
                    artist: playback.artist,
                    coverUrl: playback.cover_url,
                  }).find((s) => s.offset === -1);
                  if (prevSlot?.queueIndex != null) {
                    handleSelectQueueItem(prevSlot.queueIndex);
                    return;
                  }
                }
                sendPlayback({ action: "previous" });
              }}
              aria-label="Previous Track"
              title="Previous Track"
              className="flex h-9 w-9 items-center justify-center rounded-full text-white/85 hover:bg-white/14 hover:text-white active:scale-95 transition-all cursor-pointer"
            >
              <SkipBack aria-hidden="true" className="h-4 w-4 fill-current" />
            </button>

            <button
              type="button"
              onClick={() => sendPlayback({ action: "play_pause" })}
              aria-label={playback.is_playing ? "Pause" : "Play"}
              title={playback.is_playing ? "Pause (Space)" : "Play (Space)"}
              className="flex h-10 w-10 items-center justify-center rounded-full bg-white text-zinc-950 shadow-lg hover:scale-105 active:scale-95 transition-transform cursor-pointer"
            >
              {playback.is_playing ? (
                <Pause aria-hidden="true" className="h-4 w-4 fill-current" />
              ) : (
                <Play aria-hidden="true" className="h-4 w-4 fill-current ml-0.5" />
              )}
            </button>

            <button
              type="button"
              onClick={() => {
                if (
                  isFull &&
                  (config.appearance.artwork_style === "cover_flow" ||
                    config.appearance.artwork_style === "orbit_carousel")
                ) {
                  const nextSlot = buildCoverFlowSlots(queueItems, {
                    title: playback.title,
                    artist: playback.artist,
                    coverUrl: playback.cover_url,
                  }).find((s) => s.offset === 1);
                  if (nextSlot?.queueIndex != null) {
                    handleSelectQueueItem(nextSlot.queueIndex);
                    return;
                  }
                }
                sendPlayback({ action: "next" });
              }}
              aria-label="Next Track"
              title="Next Track"
              className="flex h-9 w-9 items-center justify-center rounded-full text-white/85 hover:bg-white/14 hover:text-white active:scale-95 transition-all cursor-pointer"
            >
              <SkipForward aria-hidden="true" className="h-4 w-4 fill-current" />
            </button>
          </div>

          {/* Right Zone: Time, Volume & Queue Toggle */}
          <div
            className={
              isFull
                ? "flex flex-1 min-w-0 items-center justify-end gap-2.5"
                : "flex items-center justify-end gap-1.5 shrink-0"
            }
          >
            {isFull ? (
              <span className="hidden md:inline text-xs tabular-nums text-white/75">
                {formatTime(liveMs)} / {formatTime(playback.duration_ms)}
              </span>
            ) : null}

            <div className="hidden sm:flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => sendPlayback({ action: "toggle_mute" })}
                aria-label={playback.volume <= 0.01 ? "Unmute" : "Mute"}
                aria-pressed={playback.volume <= 0.01}
                title={playback.volume <= 0.01 ? "Unmute (M)" : "Mute (M)"}
                className="flex h-7 w-7 items-center justify-center rounded-full text-white/78 hover:bg-white/12 hover:text-white active:scale-95 transition-all cursor-pointer"
              >
                {playback.volume <= 0.01 ? (
                  <VolumeX aria-hidden="true" className="h-4 w-4 shrink-0" />
                ) : (
                  <Volume2 aria-hidden="true" className="h-4 w-4 shrink-0" />
                )}
              </button>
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
                style={{ accentColor: palette.accent_color }}
                className={isFull ? "w-16 cursor-pointer" : "w-12 cursor-pointer"}
              />
            </div>

            <button
              type="button"
              onClick={() =>
                setRightTab((t) => (t === "queue" ? "lyrics" : "queue"))
              }
              aria-label={
                rightTab === "queue" ? "Back to Synced Lyrics" : "Up Next Queue"
              }
              aria-pressed={rightTab === "queue"}
              title={
                rightTab === "queue" ? "Back to Synced Lyrics" : "Up Next Queue"
              }
              className={`flex h-8 w-8 items-center justify-center rounded-full active:scale-95 transition-all cursor-pointer ${
                rightTab === "queue"
                  ? "bg-white/24 text-white"
                  : "text-white/80 hover:bg-white/14 hover:text-white"
              }`}
            >
              <ListMusic aria-hidden="true" className="h-4 w-4" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

export type TrackSwitchDirection = "previous" | "next";

export const SWIPE_COMMIT_PX = 48;
export const WHEEL_COMMIT_PX = 40;
export const GESTURE_COOLDOWN_MS = 520;
export const WHEEL_RESET_GAP_MS = 180;

/**
 * Applies smooth rubber-band resistance beyond `maxSoft` px during an active drag
 * so over-pulling feels responsive without pushing the cover off-screen.
 */
export function clampRubberBandDrag(dx: number, maxSoft = 100): number {
  const sign = dx < 0 ? -1 : 1;
  const abs = Math.abs(dx);
  if (abs <= maxSoft) return dx;
  return sign * (maxSoft + (abs - maxSoft) * 0.28);
}

/**
 * Resolves a completed horizontal swipe on the artwork showcase:
 * - Dragging left (`dx < 0`) switches to `"next"`.
 * - Dragging right (`dx > 0`) switches to `"previous"`.
 */
export function resolvePointerSwipeTrackSwitch(
  dx: number,
  dy: number,
  velocityPxPerMs = 0,
): TrackSwitchDirection | null {
  if (Math.abs(dx) < Math.abs(dy) * 1.1) {
    return null;
  }
  const fastFlick = Math.abs(dx) >= 24 && Math.abs(velocityPxPerMs) >= 0.45;
  if (dx <= -SWIPE_COMMIT_PX || (fastFlick && dx < 0)) {
    return "next";
  }
  if (dx >= SWIPE_COMMIT_PX || (fastFlick && dx > 0)) {
    return "previous";
  }
  return null;
}

export interface WheelGestureState {
  accumX: number;
  lastEventAtMs: number;
  cooldownUntilMs: number;
}

export function createWheelGestureState(): WheelGestureState {
  return { accumX: 0, lastEventAtMs: 0, cooldownUntilMs: 0 };
}

/**
 * Evaluates a `wheel` event on the artwork surface with inertia cooldown gating
 * so a single horizontal trackpad flick or `Shift + Wheel` switches only one song.
 */
export function resolveWheelTrackSwitch(
  state: WheelGestureState,
  deltaX: number,
  deltaY: number,
  shiftKey: boolean,
  nowMs: number,
): TrackSwitchDirection | null {
  if (nowMs < state.cooldownUntilMs) {
    return null;
  }

  const horizontalDelta =
    shiftKey && Math.abs(deltaY) > Math.abs(deltaX)
      ? deltaY
      : Math.abs(deltaX) >= Math.abs(deltaY) * 0.85
        ? deltaX
        : 0;

  if (Math.abs(horizontalDelta) < 1) {
    return null;
  }

  if (nowMs - state.lastEventAtMs > WHEEL_RESET_GAP_MS) {
    state.accumX = 0;
  }
  state.lastEventAtMs = nowMs;
  state.accumX += horizontalDelta;

  if (state.accumX >= WHEEL_COMMIT_PX) {
    state.accumX = 0;
    state.cooldownUntilMs = nowMs + GESTURE_COOLDOWN_MS;
    return "next";
  }
  if (state.accumX <= -WHEEL_COMMIT_PX) {
    state.accumX = 0;
    state.cooldownUntilMs = nowMs + GESTURE_COOLDOWN_MS;
    return "previous";
  }
  return null;
}

export interface CoverFlowQueueEntry {
  index: number;
  title: string;
  artist: string;
  coverUrl: string | null;
  selected: boolean;
}

export interface CoverFlowPlaybackInfo {
  title: string;
  artist: string;
  coverUrl: string | null;
}

export interface CoverFlowSlot {
  offset: -2 | -1 | 0 | 1 | 2;
  queueIndex: number | null;
  title: string;
  artist: string;
  coverUrl: string | null;
}

const COVER_FLOW_OFFSETS: readonly (-2 | -1 | 0 | 1 | 2)[] = [-2, -1, 0, 1, 2];

function normalizeTrackTitle(raw: string): string {
  return raw.normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase();
}

/**
 * Locates the currently playing track inside the queue. Prefers an item that is both
 * marked selected AND matches the playing title, then any exact title match, then a lone
 * selected item, and finally a unique substring/prefix title match when metadata suffixes differ.
 * Returns `-1` when uncertain so the carousel never shows a guessed neighbor.
 */
export function findQueueCenter(
  queue: readonly CoverFlowQueueEntry[],
  playbackTitle: string,
): number {
  const needle = normalizeTrackTitle(playbackTitle);
  if (needle) {
    const selectedMatch = queue.findIndex(
      (q) => q.selected && normalizeTrackTitle(q.title) === needle,
    );
    if (selectedMatch >= 0) return selectedMatch;
    const titleMatch = queue.findIndex(
      (q) => normalizeTrackTitle(q.title) === needle,
    );
    if (titleMatch >= 0) return titleMatch;
  }
  const selected = queue.filter((q) => q.selected);
  if (selected.length === 1) {
    return queue.findIndex((q) => q.selected);
  }
  if (needle.length >= 3) {
    const fuzzyMatches: number[] = [];
    queue.forEach((q, idx) => {
      const candidate = normalizeTrackTitle(q.title);
      if (
        candidate.length >= 3 &&
        (candidate.includes(needle) || needle.includes(candidate))
      ) {
        fuzzyMatches.push(idx);
      }
    });
    if (fuzzyMatches.length === 1) {
      return fuzzyMatches[0] ?? -1;
    }
    const selectedFuzzy = fuzzyMatches.filter((idx) => queue[idx]?.selected);
    if (selectedFuzzy.length === 1) {
      return selectedFuzzy[0] ?? -1;
    }
  }
  return -1;
}

/**
 * Resolves a circular queue neighbor around `centerPos` so even at startup (track index 0)
 * left wings (`-1`, `-2`) wrap cleanly to the end of the Up Next queue and moving left works
 * immediately without ever duplicating the active center card or an inner neighbor on small queues.
 */
function resolveCarouselNeighbor(
  queue: readonly CoverFlowQueueEntry[],
  centerPos: number,
  offset: number,
): CoverFlowQueueEntry | undefined {
  const len = queue.length;
  if (centerPos < 0 || len <= 1 || offset === 0) {
    return undefined;
  }
  const absOff = Math.abs(offset);
  if (absOff >= 2) {
    if (len < 4) return undefined;
    if (len === 4 && offset < 0) return undefined;
  }
  const idx = (((centerPos + offset) % len) + len) % len;
  if (idx === centerPos) return undefined;
  return queue[idx];
}

/**
 * Resolves the 5-card 3D Cover Flow window (`-2, -1, 0, +1, +2`) centered on the
 * currently playing track in YouTube Music's queue, wrapping circularly when at the start/end.
 */
export function buildCoverFlowSlots(
  queue: readonly CoverFlowQueueEntry[],
  playback: CoverFlowPlaybackInfo,
): CoverFlowSlot[] {
  const centerPos = findQueueCenter(queue, playback.title);

  return COVER_FLOW_OFFSETS.map((offset) => {
    if (offset === 0) {
      const centerItem = centerPos >= 0 ? queue[centerPos] : undefined;
      return {
        offset,
        queueIndex: centerItem ? centerItem.index : null,
        title: playback.title || centerItem?.title || "No Track Playing",
        artist: playback.artist || centerItem?.artist || "",
        coverUrl: playback.coverUrl ?? centerItem?.coverUrl ?? null,
      };
    }

    const neighbor = resolveCarouselNeighbor(queue, centerPos, offset);

    if (!neighbor) {
      return {
        offset,
        queueIndex: null,
        title: "",
        artist: "",
        coverUrl: null,
      };
    }

    return {
      offset,
      queueIndex: neighbor.index,
      title: neighbor.title,
      artist: neighbor.artist,
      coverUrl: neighbor.coverUrl,
    };
  });
}

export interface CoverFlowPose {
  xPercent: number;
  zPx: number;
  rotateYDeg: number;
  scale: number;
  opacity: number;
  brightness: number;
  blurPx: number;
  zIndex: number;
}

/**
 * Computes continuous 3D Cover Flow card pose for any fractional slot offset `p`
 * (`0` = center spotlight, `±1` = flanks, `±2` = outer shelf wings), enabling real-time
 * swivel transitions while dragging left/right.
 */
export function computeCoverFlowPose(p: number): CoverFlowPose {
  const absP = Math.abs(p);
  const sign = p === 0 ? 0 : p > 0 ? 1 : -1;
  const xPercent =
    absP <= 1 ? sign * absP * 66 : sign * (66 + (absP - 1) * 34);
  const rotateYDeg = -Math.tanh(p * 1.15) * 46;
  const zPx = -Math.min(220, absP * 85);
  const scale = Math.max(
    0.58,
    1 - Math.min(absP, 1) * 0.19 - Math.max(0, absP - 1) * 0.15,
  );
  const opacity = Math.max(
    0.34,
    1 - Math.min(absP, 1) * 0.06 - Math.max(0, absP - 1) * 0.16,
  );
  const brightness = Math.max(0.62, 1 - absP * 0.14);
  const blurPx = absP > 1.3 ? Math.min(1.1, (absP - 1.3) * 1.05) : 0;

  return {
    xPercent: Math.round(xPercent * 100) / 100 + 0,
    zPx: Math.round(zPx * 100) / 100 + 0,
    rotateYDeg: Math.round(rotateYDeg * 100) / 100 + 0,
    scale: Math.round(scale * 1000) / 1000 + 0,
    opacity: Math.round(opacity * 1000) / 1000 + 0,
    brightness: Math.round(brightness * 100) / 100 + 0,
    blurPx: Math.round(blurPx * 100) / 100 + 0,
    zIndex: Math.max(5, Math.round(50 - absP * 16)),
  };
}

export interface OrbitCarouselNode {
  slotKey: number;
  ringOffset: number;
  queueIndex: number | null;
  title: string;
  artist: string;
  coverUrl: string | null;
  xPercent: number;
  yPx: number;
  zPx: number;
  rotateYDeg: number;
  scale: number;
  opacity: number;
  brightness: number;
  blurPx: number;
  zIndex: number;
  isFront: boolean;
}

// 5-node pentagonal orbit (0°, 72°, 144°, 216°, 288°) ensures front, flank (±72°), and
// elevated rear-arc (±144°) cards have distinct X/Y coordinates so all 5 albums stay visible.
const ORBIT_RING_OFFSETS: readonly number[] = [0, 1, 2, -2, -1];

/**
 * Computes elevated 3D elliptical orbital ring coordinates for 5 tracks centered on the active song.
 * Passing `orbitBiasDeg` (from live pointer drag) revolves every card continuously around the ring.
 */
export function buildOrbitCarouselNodes(
  queue: readonly CoverFlowQueueEntry[],
  playback: CoverFlowPlaybackInfo,
  orbitBiasDeg = 0,
): OrbitCarouselNode[] {
  const centerPos = findQueueCenter(queue, playback.title);

  return ORBIT_RING_OFFSETS.map((ringOffset, i) => {
    let queueIndex: number | null = null;
    let title = "";
    let artist = "";
    let coverUrl: string | null = null;

    if (ringOffset === 0) {
      const centerItem = centerPos >= 0 ? queue[centerPos] : undefined;
      queueIndex = centerItem ? centerItem.index : null;
      title = playback.title || centerItem?.title || "No Track Playing";
      artist = playback.artist || centerItem?.artist || "";
      coverUrl = playback.coverUrl ?? centerItem?.coverUrl ?? null;
    } else {
      const neighbor = resolveCarouselNeighbor(queue, centerPos, ringOffset);
      if (neighbor) {
        queueIndex = neighbor.index;
        title = neighbor.title;
        artist = neighbor.artist;
        coverUrl = neighbor.coverUrl;
      }
    }

    const baseDeg = i * (360 / ORBIT_RING_OFFSETS.length);
    const angleDeg = baseDeg + orbitBiasDeg;
    const rad = (angleDeg * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const frontWeight = (cos + 1) / 2;

    return {
      slotKey: ringOffset,
      ringOffset,
      queueIndex,
      title,
      artist,
      coverUrl,
      xPercent: Math.round(sin * 86 * 100) / 100 + 0,
      yPx: Math.round((frontWeight - 0.62) * 48 * 100) / 100 + 0,
      zPx: Math.round((cos - 1) * 135 * 100) / 100 + 0,
      rotateYDeg: Math.round(-sin * 38 * 100) / 100 + 0,
      scale: Math.round((0.52 + frontWeight * 0.48) * 1000) / 1000,
      opacity: Math.round((0.42 + frontWeight * 0.58) * 1000) / 1000,
      brightness: Math.round((0.56 + frontWeight * 0.44) * 100) / 100,
      blurPx:
        frontWeight < 0.32
          ? Math.round((0.32 - frontWeight) * 3.2 * 100) / 100
          : 0,
      zIndex: Math.round(12 + frontWeight * 38),
      isFront: ringOffset === 0,
    };
  });
}


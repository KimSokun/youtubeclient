/**
 * Shared math, color parsing, seeded hashing, and cached OS reduced-motion state
 * used across both React canvas visualizers and the YouTube Music player-bar ribbon.
 */

let cachedReducedMotion = false;
let reducedMotionInitialized = false;

function initReducedMotionObserver(): void {
  if (reducedMotionInitialized || typeof window === "undefined") return;
  reducedMotionInitialized = true;
  const mq = window.matchMedia?.("(prefers-reduced-motion: reduce)");
  if (!mq) return;
  cachedReducedMotion = mq.matches;
  mq.addEventListener?.("change", (ev) => {
    cachedReducedMotion = ev.matches;
  });
}

/**
 * Returns whether the user prefers reduced motion without re-parsing media queries every frame.
 */
export function prefersReducedMotion(): boolean {
  initReducedMotionObserver();
  return cachedReducedMotion;
}

/**
 * Computes a deterministic non-negative integer seed from a track identifier.
 */
export function hashSeed(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) % 10000;
}

/**
 * Parses a `#RRGGBB` hex string into `[r, g, b]`, falling back to crisp rose (`#f43f5e`).
 */
export function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace("#", "").trim();
  if (clean.length === 6) {
    const r = Number.parseInt(clean.slice(0, 2), 16);
    const g = Number.parseInt(clean.slice(2, 4), 16);
    const b = Number.parseInt(clean.slice(4, 6), 16);
    if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) {
      return [r, g, b];
    }
  }
  return [244, 63, 94];
}

/**
 * Computes organic musical spectrum magnitudes synced cleanly to the live playback clock
 * without hijacking YouTube Music's cross-origin `<video>` audio graph (zero audio muting).
 */
export function sampleSpectrumBand(
  index: number,
  total: number,
  timeSec: number,
  seed: number,
  gain: number,
): number {
  const norm = index / Math.max(1, total - 1);
  const bpm = 94 + (seed % 38);
  const beatPhase = (timeSec * bpm) / 60;
  const bassPulse = Math.pow(Math.max(0, Math.sin(beatPhase * Math.PI)), 2.8);
  const subBeat = Math.pow(
    Math.max(0, Math.sin(beatPhase * Math.PI * 2 + 0.65)),
    2.2,
  );

  // Bell-like spectral tilt: warm bass on left/center, shimmering highs across spectrum
  const bassWeight = Math.exp(-Math.pow((norm - 0.16) * 3.1, 2));
  const midWeight = Math.exp(-Math.pow((norm - 0.48) * 2.6, 2));
  const highWeight = Math.exp(-Math.pow((norm - 0.8) * 3.2, 2));

  const wave1 =
    0.5 + 0.5 * Math.sin(timeSec * (2.6 + norm * 3.4) + index * 0.48 + seed * 0.01);
  const wave2 =
    0.5 +
    0.5 * Math.cos(timeSec * (4.1 - norm * 1.9) - index * 0.82 + seed * 0.03);
  const shimmer =
    0.5 + 0.5 * Math.sin(timeSec * 7.2 + index * 1.37 + seed * 0.07);

  const raw =
    bassWeight * (0.28 + bassPulse * 0.72) +
    midWeight * (0.22 + wave1 * 0.44 + subBeat * 0.34) +
    highWeight * (0.14 + wave2 * 0.38 + shimmer * 0.28) +
    0.12 * wave1 * wave2;

  return Math.max(0.03, Math.min(1, raw * gain));
}

import { useEffect, useRef } from "react";
import type { VisualizerStyleMode } from "../types/ipc";

interface MusicVisualizerProps {
  styleMode: VisualizerStyleMode;
  accentColor: string;
  isPlaying: boolean;
  volume: number;
  trackSeed: string;
  getLivePositionMs: () => number;
  variant?: "stage" | "halo";
  className?: string;
}

function hashSeed(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) % 10000;
}

function hexToRgb(hex: string): [number, number, number] {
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

interface OrbParticle {
  x: number;
  y: number;
  r: number;
  vy: number;
  vx: number;
  alpha: number;
  phase: number;
}

export function MusicVisualizer({
  styleMode,
  accentColor,
  isPlaying,
  volume,
  trackSeed,
  getLivePositionMs,
  variant = "stage",
  className = "",
}: MusicVisualizerProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const isPlayingRef = useRef(isPlaying);
  const volumeRef = useRef(volume);
  const seedRef = useRef(hashSeed(trackSeed || "pulse-ytm"));

  isPlayingRef.current = isPlaying;
  volumeRef.current = volume;
  seedRef.current = hashSeed(trackSeed || "pulse-ytm");

  useEffect(() => {
    if (styleMode === "none") return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const [ar, ag, ab] = hexToRgb(accentColor);
    const barCount = styleMode === "retro_led" ? 36 : 56;
    const levels = new Float32Array(barCount);
    const peaks = new Float32Array(barCount);
    const haloCount = 72;
    const haloLevels = new Float32Array(haloCount);

    const orbs: OrbParticle[] = Array.from({ length: 42 }, (_, i) => ({
      x: ((i * 97 + 13) % 100) / 100,
      y: ((i * 53 + 29) % 100) / 100,
      r: 2 + (i % 6) * 2.2,
      vy: 0.00028 + (i % 5) * 0.00014,
      vx: ((i % 7) - 3) * 0.00009,
      alpha: 0.16 + (i % 5) * 0.08,
      phase: i * 0.7,
    }));

    // Pre-render a single reusable bokeh sprite for starfield_particles (avoids 2,520 gradient allocs/sec)
    let orbSprite: HTMLCanvasElement | null = null;
    if (styleMode === "starfield_particles") {
      orbSprite = document.createElement("canvas");
      orbSprite.width = 64;
      orbSprite.height = 64;
      const octx = orbSprite.getContext("2d");
      if (octx) {
        const g = octx.createRadialGradient(32, 32, 0, 32, 32, 32);
        g.addColorStop(0, "rgba(255, 255, 255, 1)");
        g.addColorStop(0.45, `rgba(${ar}, ${ag}, ${ab}, 0.75)`);
        g.addColorStop(1, `rgba(${ar}, ${ag}, ${ab}, 0)`);
        octx.fillStyle = g;
        octx.fillRect(0, 0, 64, 64);
      }
    }

    const waveLayers = [
      {
        amp: 0.32,
        speed: 1.5,
        freq: 2.1,
        fill: `rgba(${ar}, ${ag}, ${ab}, 0.26)`,
        stroke: `rgba(${ar}, ${ag}, ${ab}, 0.75)`,
      },
      {
        amp: 0.24,
        speed: -1.9,
        freq: 3.0,
        fill: "rgba(255, 255, 255, 0.10)",
        stroke: "rgba(255, 255, 255, 0.52)",
      },
      {
        amp: 0.18,
        speed: 2.6,
        freq: 4.2,
        fill: `rgba(${ar}, ${ag}, ${ab}, 0.14)`,
        stroke: "rgba(255, 255, 255, 0.36)",
      },
    ];

    let width = 0;
    let height = 0;
    let auroraGrad: CanvasGradient | null = null;
    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      width = Math.max(1, Math.round(rect.width));
      height = Math.max(1, Math.round(rect.height));
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      const baseY = height - 2;
      const maxH = height * 0.78;
      const grad = ctx.createLinearGradient(0, baseY - maxH, 0, baseY);
      grad.addColorStop(0, "rgba(255, 255, 255, 0.92)");
      grad.addColorStop(0.35, `rgba(${ar}, ${ag}, ${ab}, 0.85)`);
      grad.addColorStop(1, `rgba(${ar}, ${ag}, ${ab}, 0.16)`);
      auroraGrad = grad;
    };

    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(canvas);

    let rafId = 0;
    let idleFrames = 0;

    const draw = () => {
      rafId = 0;
      // Pause canvas painting completely when minimized or hidden (zero background GPU/CPU burn)
      if (document.hidden) {
        return;
      }

      const playing = isPlayingRef.current;
      const volGain =
        playing && volumeRef.current > 0
          ? 0.42 + Math.max(0.1, volumeRef.current) * 0.58
          : 0;
      const tSec = getLivePositionMs() / 1000;
      const seed = seedRef.current;

      ctx.clearRect(0, 0, width, height);

      if (variant === "halo" || styleMode === "radial_halo") {
        const cx = width * 0.5;
        const cy = height * 0.5;
        const baseRadius = Math.min(width, height) * (variant === "halo" ? 0.37 : 0.24);
        const maxBar = Math.min(width, height) * (variant === "halo" ? 0.11 : 0.12);
        ctx.lineWidth = Math.max(2, (Math.PI * 2 * baseRadius) / (haloCount * 2.4));
        ctx.lineCap = "round";

        for (let i = 0; i < haloCount; i++) {
          const mirrorIdx = i < haloCount / 2 ? i : haloCount - 1 - i;
          const target =
            playing && volGain > 0
              ? sampleSpectrumBand(mirrorIdx, haloCount / 2, tSec, seed, volGain)
              : 0.03;
          const prev = haloLevels[i] ?? 0;
          const level = prev + (target - prev) * (playing ? 0.2 : 0.08);
          haloLevels[i] = level;
          const angle = (i / haloCount) * Math.PI * 2 - Math.PI / 2;
          const len = 3 + level * maxBar;
          const x1 = cx + Math.cos(angle) * baseRadius;
          const y1 = cy + Math.sin(angle) * baseRadius;
          const x2 = cx + Math.cos(angle) * (baseRadius + len);
          const y2 = cy + Math.sin(angle) * (baseRadius + len);

          ctx.strokeStyle = `rgba(${ar}, ${ag}, ${ab}, ${(0.28 + level * 0.65).toFixed(2)})`;
          ctx.beginPath();
          ctx.moveTo(x1, y1);
          ctx.lineTo(x2, y2);
          ctx.stroke();
        }
      } else if (styleMode === "aurora_bars") {
        const gap = Math.max(2, Math.floor(width / (barCount * 3.8)));
        const barW = Math.max(2, (width - gap * (barCount + 1)) / barCount);
        const maxH = height * 0.78;
        const baseY = height - 2;
        const barFill = auroraGrad ?? `rgba(${ar}, ${ag}, ${ab}, 0.8)`;

        for (let i = 0; i < barCount; i++) {
          const target =
            playing && volGain > 0
              ? sampleSpectrumBand(i, barCount, tSec, seed, volGain)
              : 0.015;
          const prev = levels[i] ?? 0;
          const level = prev + (target - prev) * (playing ? 0.22 : 0.09);
          levels[i] = level;
          const peak = Math.max(level, (peaks[i] ?? 0) - 0.008);
          peaks[i] = peak;

          const h = Math.max(2, level * maxH);
          const x = gap + i * (barW + gap);
          const y = baseY - h;
          const radius = Math.min(barW * 0.5, 4);

          ctx.fillStyle = barFill;
          ctx.beginPath();
          ctx.roundRect(x, y, barW, h, [radius, radius, 0, 0]);
          ctx.fill();

          // Luminous peak-hold cap
          const peakY = baseY - Math.max(4, peak * maxH) - 3;
          ctx.fillStyle = "rgba(255, 255, 255, 0.72)";
          ctx.fillRect(x, peakY, barW, 2);
        }
      } else if (styleMode === "liquid_wave") {
        const energyTarget =
          playing && volGain > 0
            ? sampleSpectrumBand(8, 32, tSec, seed, volGain)
            : 0.06;
        const prevEnergy = levels[0] ?? 0;
        const energy = prevEnergy + (energyTarget - prevEnergy) * (playing ? 0.16 : 0.06);
        levels[0] = energy;

        for (let l = 0; l < waveLayers.length; l++) {
          const layer = waveLayers[l];
          if (!layer) continue;
          ctx.beginPath();
          const steps = 64;
          const baseY = height * (0.62 + l * 0.08);
          ctx.moveTo(0, height);
          for (let s = 0; s <= steps; s++) {
            const ratio = s / steps;
            const x = ratio * width;
            const envelope = Math.sin(ratio * Math.PI);
            const y =
              baseY -
              envelope *
                height *
                layer.amp *
                energy *
                (0.6 +
                  0.4 *
                    Math.sin(
                      ratio * Math.PI * layer.freq + tSec * layer.speed + l * 1.4,
                    ));
            ctx.lineTo(x, y);
          }
          ctx.lineTo(width, height);
          ctx.closePath();
          ctx.fillStyle = layer.fill;
          ctx.fill();
          ctx.strokeStyle = layer.stroke;
          ctx.lineWidth = 1.6;
          ctx.stroke();
        }
      } else if (styleMode === "starfield_particles") {
        const beat =
          playing && volGain > 0
            ? sampleSpectrumBand(4, 32, tSec, seed, volGain)
            : 0.15;
        const prevBeat = levels[0] ?? 0;
        const smoothBeat = prevBeat + (beat - prevBeat) * 0.15;
        levels[0] = smoothBeat;
        const speedMult = playing ? 0.8 + smoothBeat * 1.8 : 0.12;

        for (const orb of orbs) {
          orb.y -= orb.vy * speedMult * 2.2;
          orb.x += orb.vx * speedMult;
          if (orb.y < -0.05) {
            orb.y = 1.05;
            orb.x = (orb.x + 0.37) % 1;
          }
          if (orb.x < -0.05) orb.x = 1.05;
          if (orb.x > 1.05) orb.x = -0.05;

          const px = orb.x * width;
          const py = orb.y * height;
          const pulse = 1 + 0.45 * Math.sin(tSec * 2.4 + orb.phase) * smoothBeat;
          const drawR = orb.r * pulse * 3.2;

          if (orbSprite) {
            ctx.globalAlpha = Math.min(1, orb.alpha * (0.7 + smoothBeat * 0.6));
            ctx.drawImage(orbSprite, px - drawR, py - drawR, drawR * 2, drawR * 2);
          }
        }
        ctx.globalAlpha = 1;
      } else if (styleMode === "retro_led") {
        const cols = barCount;
        const rows = 14;
        const colGap = 4;
        const rowGap = 3;
        const colW = Math.max(4, (width - colGap * (cols + 1)) / cols);
        const segH = Math.max(3, (height * 0.82 - rowGap * rows) / rows);

        for (let c = 0; c < cols; c++) {
          const target =
            playing && volGain > 0
              ? sampleSpectrumBand(c, cols, tSec, seed, volGain)
              : 0;
          const prev = levels[c] ?? 0;
          const level = prev + (target - prev) * (playing ? 0.24 : 0.1);
          levels[c] = level;
          const peak = Math.max(level, (peaks[c] ?? 0) - 0.01);
          peaks[c] = peak;

          const litRows = Math.round(level * rows);
          const peakRow = Math.min(rows - 1, Math.floor(peak * rows));
          const x = colGap + c * (colW + colGap);

          for (let r = 0; r < rows; r++) {
            const y = height - 4 - (r + 1) * (segH + rowGap);
            const isLit = r < litRows;
            const isPeak = r === peakRow && peak > 0.06;

            if (!isLit && !isPeak) continue;

            if (r >= rows - 3) {
              ctx.fillStyle = `rgba(${ar}, ${ag}, ${ab}, ${isPeak ? "0.95" : "0.85"})`;
            } else if (r >= rows - 7) {
              ctx.fillStyle = "rgba(251, 191, 36, 0.78)";
            } else {
              ctx.fillStyle = "rgba(52, 211, 153, 0.72)";
            }
            ctx.beginPath();
            ctx.roundRect(x, y, colW, segH, 1.5);
            ctx.fill();
          }
        }
      }

      const reducedMotion = window.matchMedia?.(
        "(prefers-reduced-motion: reduce)",
      ).matches;

      if (reducedMotion) {
        return;
      }

      if (playing) {
        idleFrames = 0;
        rafId = window.requestAnimationFrame(draw);
      } else if (idleFrames < 32) {
        idleFrames += 1;
        rafId = window.requestAnimationFrame(draw);
      }
    };

    const handleVisibility = () => {
      if (document.hidden) {
        if (rafId) {
          window.cancelAnimationFrame(rafId);
          rafId = 0;
        }
      } else if (!rafId) {
        idleFrames = 0;
        rafId = window.requestAnimationFrame(draw);
      }
    };

    document.addEventListener("visibilitychange", handleVisibility);
    if (!document.hidden) {
      rafId = window.requestAnimationFrame(draw);
    }

    return () => {
      document.removeEventListener("visibilitychange", handleVisibility);
      ro.disconnect();
      if (rafId) {
        window.cancelAnimationFrame(rafId);
      }
    };
  }, [styleMode, accentColor, isPlaying, variant, getLivePositionMs]);

  if (styleMode === "none") {
    return null;
  }

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className={`pointer-events-none block ${className}`}
    />
  );
}

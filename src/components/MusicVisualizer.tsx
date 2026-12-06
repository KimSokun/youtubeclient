import { useEffect, useRef } from "react";
import type { VisualizerStyleMode } from "../types/ipc";
import {
  hashSeed,
  hexToRgb,
  prefersReducedMotion,
  sampleSpectrumBand,
} from "../utils/visualizer-helpers";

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
  const wakeLoopRef = useRef<(() => void) | null>(null);

  isPlayingRef.current = isPlaying;
  volumeRef.current = volume;
  seedRef.current = hashSeed(trackSeed || "pulse-ytm");

  const hasAudio = isPlaying && volume > 0;
  useEffect(() => {
    if (hasAudio) {
      wakeLoopRef.current?.();
    }
  }, [hasAudio]);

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
    const haloCos = new Float32Array(haloCount);
    const haloSin = new Float32Array(haloCount);
    for (let i = 0; i < haloCount; i++) {
      const angle = (i / haloCount) * Math.PI * 2 - Math.PI / 2;
      haloCos[i] = Math.cos(angle);
      haloSin[i] = Math.sin(angle);
    }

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
          const c = haloCos[i] ?? 1;
          const s = haloSin[i] ?? 0;
          const len = 3 + level * maxBar;
          const x1 = cx + c * baseRadius;
          const y1 = cy + s * baseRadius;
          const x2 = cx + c * (baseRadius + len);
          const y2 = cy + s * (baseRadius + len);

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
        const radius = Math.min(barW * 0.5, 4);

        // Pass 1: Update levels and batch all rounded bars into a single GPU draw call
        ctx.fillStyle = auroraGrad ?? `rgba(${ar}, ${ag}, ${ab}, 0.8)`;
        ctx.beginPath();
        for (let i = 0; i < barCount; i++) {
          const target =
            playing && volGain > 0
              ? sampleSpectrumBand(i, barCount, tSec, seed, volGain)
              : 0.015;
          const prev = levels[i] ?? 0;
          const level = prev + (target - prev) * (playing ? 0.22 : 0.09);
          levels[i] = level;
          peaks[i] = Math.max(level, (peaks[i] ?? 0) - 0.008);

          const h = Math.max(2, level * maxH);
          const x = gap + i * (barW + gap);
          ctx.roundRect(x, baseY - h, barW, h, [radius, radius, 0, 0]);
        }
        ctx.fill();

        // Pass 2: Batch all luminous peak-hold caps under one fillStyle
        ctx.fillStyle = "rgba(255, 255, 255, 0.72)";
        for (let i = 0; i < barCount; i++) {
          const x = gap + i * (barW + gap);
          const peakY = baseY - Math.max(4, (peaks[i] ?? 0) * maxH) - 3;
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
          peaks[c] = Math.max(level, (peaks[c] ?? 0) - 0.01);
        }

        // Batch LED segments by color tier (3 draw calls total instead of up to 504)
        const tiers: Array<{ minRow: number; maxRow: number; color: string }> = [
          { minRow: 0, maxRow: rows - 8, color: "rgba(52, 211, 153, 0.72)" },
          { minRow: rows - 7, maxRow: rows - 4, color: "rgba(251, 191, 36, 0.78)" },
          { minRow: rows - 3, maxRow: rows - 1, color: `rgba(${ar}, ${ag}, ${ab}, 0.90)` },
        ];

        for (const tier of tiers) {
          ctx.fillStyle = tier.color;
          ctx.beginPath();
          for (let c = 0; c < cols; c++) {
            const litRows = Math.round((levels[c] ?? 0) * rows);
            const peakVal = peaks[c] ?? 0;
            const peakRow = Math.min(rows - 1, Math.floor(peakVal * rows));
            const x = colGap + c * (colW + colGap);
            for (let r = tier.minRow; r <= tier.maxRow; r++) {
              if (r < litRows || (r === peakRow && peakVal > 0.06)) {
                const y = height - 4 - (r + 1) * (segH + rowGap);
                ctx.roundRect(x, y, colW, segH, 1.5);
              }
            }
          }
          ctx.fill();
        }
      }

      if (prefersReducedMotion()) {
        return;
      }

      if (playing && volGain > 0) {
        idleFrames = 0;
        rafId = window.requestAnimationFrame(draw);
      } else if (idleFrames < 32) {
        idleFrames += 1;
        rafId = window.requestAnimationFrame(draw);
      }
    };

    const scheduleWake = () => {
      if (!document.hidden && !rafId) {
        idleFrames = 0;
        rafId = window.requestAnimationFrame(draw);
      }
    };
    wakeLoopRef.current = scheduleWake;

    const handleVisibility = () => {
      if (document.hidden) {
        if (rafId) {
          window.cancelAnimationFrame(rafId);
          rafId = 0;
        }
      } else {
        scheduleWake();
      }
    };

    document.addEventListener("visibilitychange", handleVisibility);
    if (!document.hidden) {
      rafId = window.requestAnimationFrame(draw);
    }

    return () => {
      wakeLoopRef.current = null;
      document.removeEventListener("visibilitychange", handleVisibility);
      ro.disconnect();
      if (rafId) {
        window.cancelAnimationFrame(rafId);
      }
    };
  }, [styleMode, accentColor, variant, getLivePositionMs]);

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

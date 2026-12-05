import type { AppearanceSettings, OverlayPanel, PlaybackSnapshot, ThemePalette } from "./types/ipc";
import { sampleSpectrumBand } from "./components/MusicVisualizer";

const PLAYER_VIS_ID = "pulse-ytm-playerbar-vis";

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

function hashSeed(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) % 10000;
}

/**
 * Lightweight ambient 60 FPS visualizer ribbon sitting right along the top edge of YouTube Music's
 * bottom player bar (strictly `pointer-events: none`, auto-pauses when paused/hidden/overlay open).
 */
export class PlayerBarVisualizer {
  private canvas: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private rafId = 0;
  private levels = new Float32Array(72);
  private appearance: AppearanceSettings | null = null;
  private palette: ThemePalette | null = null;
  private playback: PlaybackSnapshot | null = null;
  private activePanel: OverlayPanel = "none";
  private getLivePositionMs: () => number;

  // Cached layout/paint state to avoid 60 FPS forced reflows & allocations
  private listenersAttached = false;
  private cachedBarHeight = 72;
  private cachedWidth = 1;
  private cachedDpr = 1;
  private cachedAccentHex = "";
  private cachedAccentRgb: [number, number, number] = [244, 63, 94];
  private cachedBarGrad: CanvasGradient | null = null;
  private cachedSeedKey = "";
  private cachedSeed = 0;

  constructor(getLivePositionMs: () => number) {
    this.getLivePositionMs = getLivePositionMs;
  }

  public update(
    appearance: AppearanceSettings,
    palette: ThemePalette,
    playback: PlaybackSnapshot,
    activePanel: OverlayPanel,
  ): void {
    if (window.location.hostname !== "music.youtube.com") return;
    this.appearance = appearance;
    this.palette = palette;
    this.playback = playback;
    this.activePanel = activePanel;

    if (palette.accent_color !== this.cachedAccentHex) {
      this.cachedAccentHex = palette.accent_color;
      this.cachedAccentRgb = hexToRgb(palette.accent_color);
      this.cachedBarGrad = null;
    }

    const seedKey = `${playback.title}::${playback.artist}`;
    if (seedKey !== this.cachedSeedKey) {
      this.cachedSeedKey = seedKey;
      this.cachedSeed = hashSeed(seedKey);
    }

    const shouldShow =
      appearance.player_bar_visualizer &&
      appearance.visualizer_style !== "none" &&
      activePanel === "none" &&
      Boolean(playback.title);

    if (!shouldShow) {
      this.stopAndRemove();
      return;
    }

    this.ensureCanvas();
    this.scheduleIfVisible();
  }

  private scheduleIfVisible(): void {
    if (!this.rafId && !document.hidden && this.activePanel === "none") {
      this.rafId = window.requestAnimationFrame(this.renderLoop);
    }
  }

  private measureLayout = (): void => {
    if (!this.canvas) return;
    const barEl = document.querySelector<HTMLElement>("ytmusic-player-bar");
    const measured = barEl ? Math.round(barEl.getBoundingClientRect().height) : 72;
    if (measured > 0 && measured !== this.cachedBarHeight) {
      this.cachedBarHeight = measured;
      this.canvas.style.bottom = `${measured}px`;
    }

    const w = Math.max(1, window.innerWidth);
    const h = 26;
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    const targetW = Math.round(w * dpr);
    const targetH = Math.round(h * dpr);

    this.cachedWidth = w;
    this.cachedDpr = dpr;
    if (this.canvas.width !== targetW || this.canvas.height !== targetH) {
      this.canvas.width = targetW;
      this.canvas.height = targetH;
      this.cachedBarGrad = null;
    }
  };

  private handleVisibilityChange = (): void => {
    if (document.hidden) {
      if (this.rafId) {
        window.cancelAnimationFrame(this.rafId);
        this.rafId = 0;
      }
    } else if (this.canvas && this.activePanel === "none") {
      this.measureLayout();
      this.scheduleIfVisible();
    }
  };

  private ensureCanvas(): void {
    if (!this.listenersAttached) {
      document.addEventListener("visibilitychange", this.handleVisibilityChange);
      window.addEventListener("resize", this.measureLayout, { passive: true });
      this.listenersAttached = true;
    }
    if (this.canvas && this.canvas.isConnected) return;

    let el = document.getElementById(PLAYER_VIS_ID) as HTMLCanvasElement | null;
    if (!el) {
      el = document.createElement("canvas");
      el.id = PLAYER_VIS_ID;
      el.style.position = "fixed";
      el.style.left = "0";
      el.style.right = "0";
      el.style.bottom = `${this.cachedBarHeight}px`;
      el.style.width = "100vw";
      el.style.height = "26px";
      el.style.pointerEvents = "none";
      el.style.zIndex = "3";
      document.documentElement.appendChild(el);
    }
    this.canvas = el;
    this.ctx = el.getContext("2d");
    this.cachedBarGrad = null;
    this.measureLayout();
  }

  private stopAndRemove(): void {
    if (this.rafId) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
    if (this.listenersAttached) {
      document.removeEventListener(
        "visibilitychange",
        this.handleVisibilityChange,
      );
      window.removeEventListener("resize", this.measureLayout);
      this.listenersAttached = false;
    }
    if (this.canvas) {
      this.canvas.remove();
      this.canvas = null;
      this.ctx = null;
      this.cachedBarGrad = null;
    }
  }

  private renderLoop = (): void => {
    this.rafId = 0;
    if (
      !this.canvas ||
      !this.ctx ||
      !this.appearance ||
      !this.palette ||
      !this.playback
    ) {
      return;
    }
    if (document.hidden || this.activePanel !== "none") {
      return;
    }

    const ctx = this.ctx;
    const w = this.cachedWidth;
    const h = 26;
    ctx.setTransform(this.cachedDpr, 0, 0, this.cachedDpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const playing = this.playback.is_playing;
    const volGain =
      playing && this.playback.volume > 0
        ? 0.4 + Math.max(0.1, this.playback.volume) * 0.6
        : 0;
    const tSec = this.getLivePositionMs() / 1000;
    const seed = this.cachedSeed;
    const [ar, ag, ab] = this.cachedAccentRgb;
    const mode = this.appearance.visualizer_style;

    let maxLevel = 0;

    if (mode === "liquid_wave") {
      const target =
        playing && volGain > 0
          ? sampleSpectrumBand(6, 32, tSec, seed, volGain)
          : 0;
      const prev = this.levels[0] ?? 0;
      const energy = prev + (target - prev) * (playing ? 0.16 : 0.08);
      this.levels[0] = energy;
      maxLevel = energy;

      ctx.beginPath();
      ctx.moveTo(0, h);
      const steps = 64;
      for (let i = 0; i <= steps; i++) {
        const ratio = i / steps;
        const env = Math.sin(ratio * Math.PI);
        const y =
          h -
          env *
            h *
            0.85 *
            energy *
            (0.55 + 0.45 * Math.sin(ratio * Math.PI * 5 + tSec * 3.1));
        ctx.lineTo(ratio * w, y);
      }
      ctx.lineTo(w, h);
      ctx.closePath();
      ctx.fillStyle = `rgba(${ar}, ${ag}, ${ab}, 0.24)`;
      ctx.fill();
      ctx.strokeStyle = `rgba(${ar}, ${ag}, ${ab}, 0.72)`;
      ctx.lineWidth = 1.4;
      ctx.stroke();
    } else {
      const count = 72;
      const gap = 3;
      const barW = Math.max(2, (w - gap * (count + 1)) / count);
      if (!this.cachedBarGrad) {
        const grad = ctx.createLinearGradient(0, 0, 0, h);
        grad.addColorStop(0, "rgba(255, 255, 255, 0.78)");
        grad.addColorStop(0.45, `rgba(${ar}, ${ag}, ${ab}, 0.68)`);
        grad.addColorStop(1, `rgba(${ar}, ${ag}, ${ab}, 0.05)`);
        this.cachedBarGrad = grad;
      }
      ctx.fillStyle = this.cachedBarGrad;

      for (let i = 0; i < count; i++) {
        const target =
          playing && volGain > 0
            ? sampleSpectrumBand(i, count, tSec, seed, volGain)
            : 0;
        const prev = this.levels[i] ?? 0;
        const level = prev + (target - prev) * (playing ? 0.22 : 0.1);
        this.levels[i] = level;
        if (level > maxLevel) maxLevel = level;

        const bh = level * (h - 2);
        if (bh < 0.6) continue;
        const x = gap + i * (barW + gap);
        ctx.beginPath();
        ctx.roundRect(x, h - bh, barW, bh, [2, 2, 0, 0]);
        ctx.fill();
      }
    }

    const reducedMotion = window.matchMedia?.(
      "(prefers-reduced-motion: reduce)",
    ).matches;

    if (!reducedMotion && ((playing && volGain > 0) || maxLevel > 0.015)) {
      this.rafId = window.requestAnimationFrame(this.renderLoop);
    }
  };
}

import { invoke } from "@tauri-apps/api/core";
import type { AudioOutputDevice, PlaybackSnapshot } from "./types/ipc";

type SnapshotListener = (snapshot: PlaybackSnapshot) => void;

/**
 * Upgrades small YouTube Music thumbnail URLs (`=w60-h60` / `=w120-h120`) to crisp high-res artwork.
 */
function upgradeArtworkUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  if (raw.includes("googleusercontent.com")) {
    return raw.replace(/=w\d+-h\d+[^&]*/i, "=w544-h544-l90-rj");
  }
  return raw;
}

function isViewsOrMetric(text: string): boolean {
  return /\b(views?|likes?|plays?|subscribers?)\b/i.test(text);
}

function readDomMetadata(): {
  title: string;
  artist: string;
  album: string;
  coverUrl: string | null;
} {
  const bar = document.querySelector("ytmusic-player-bar");
  const titleEl = bar?.querySelector(
    ".title.ytmusic-player-bar, yt-formatted-string.title",
  );
  const subtitleEl = bar?.querySelector(
    ".byline.ytmusic-player-bar, .subtitle.ytmusic-player-bar",
  );
  const imgEl = bar?.querySelector<HTMLImageElement>(
    "img.image.ytmusic-player-bar, .thumbnail-image-wrapper img",
  );

  const rawByline = (subtitleEl?.textContent ?? "").trim();
  const bylineParts = rawByline
    .split(/[•·]/)
    .map((p) => p.trim())
    .filter(Boolean);

  const domTitle = (titleEl?.textContent ?? "").trim();
  const domArtist = bylineParts[0] ?? "";
  const domAlbumCandidate = bylineParts[1] ?? "";
  const domAlbum =
    domAlbumCandidate &&
    !/^\d{4}$/.test(domAlbumCandidate) &&
    !isViewsOrMetric(domAlbumCandidate)
      ? domAlbumCandidate
      : "";
  const domCover = upgradeArtworkUrl(imgEl?.src);

  const ms = navigator.mediaSession?.metadata;
  const msTitle = (ms?.title ?? "").trim();
  const msArtist = (ms?.artist ?? "").trim();
  const msAlbum = (ms?.album ?? "").trim();
  const msCover =
    ms?.artwork && ms.artwork.length > 0
      ? upgradeArtworkUrl(ms.artwork[ms.artwork.length - 1]?.src)
      : null;

  // Prefer live player-bar DOM title when available so track switches never lag behind mediaSession,
  // while borrowing higher-res artwork & album metadata from mediaSession whenever they match.
  const useMsAsPrimary = Boolean(msTitle && (!domTitle || msTitle === domTitle));

  return {
    title: useMsAsPrimary ? msTitle : domTitle || msTitle,
    artist: (useMsAsPrimary ? msArtist || domArtist : domArtist || msArtist).trim(),
    album: (useMsAsPrimary ? msAlbum || domAlbum : domAlbum || msAlbum).trim(),
    coverUrl: useMsAsPrimary ? msCover ?? domCover : domCover ?? msCover,
  };
}

export interface YtmQueueItem {
  index: number;
  title: string;
  artist: string;
  duration: string;
  coverUrl: string | null;
  selected: boolean;
}

/**
 * Reads YouTube Music's live Up Next queue from the DOM (`ytmusic-player-queue-item`)
 * so the full-screen ambient player can toggle seamlessly between Lyrics and Queue like `ytm-rs`.
 */
export function readYtmQueueItems(): YtmQueueItem[] {
  const nodes = document.querySelectorAll<HTMLElement>(
    "ytmusic-player-queue-item",
  );
  const items: YtmQueueItem[] = [];
  nodes.forEach((node, index) => {
    const title = (
      node.querySelector(".song-title, yt-formatted-string.song-title")
        ?.textContent ?? ""
    ).trim();
    if (!title) return;
    const artist = (
      node.querySelector(".byline, yt-formatted-string.byline")?.textContent ??
      ""
    ).trim();
    const duration = (
      node.querySelector(".duration, yt-formatted-string.duration")
        ?.textContent ?? ""
    ).trim();
    const img = node.querySelector<HTMLImageElement>("img");
    const selected =
      node.hasAttribute("selected") ||
      node.getAttribute("play-button-state") === "playing" ||
      node.getAttribute("play-button-state") === "paused";
    items.push({
      index,
      title,
      artist,
      duration,
      coverUrl: upgradeArtworkUrl(img?.src),
      selected,
    });
  });
  return items;
}

/**
 * Plays a specific track from YouTube Music's Up Next queue directly.
 */
export function playYtmQueueItem(index: number): boolean {
  const nodes = document.querySelectorAll<HTMLElement>(
    "ytmusic-player-queue-item",
  );
  const target = nodes[index];
  if (!target) return false;
  const playBtn = target.querySelector<HTMLElement>(
    "ytmusic-play-button-renderer, .play-button, #play-button",
  );
  if (playBtn) {
    playBtn.click();
    return true;
  }
  target.click();
  return true;
}

/**
 * Reads plain lyrics directly from YouTube Music's built-in Lyrics tab DOM if already loaded,
 * serving as a graceful fallback for local/niche songs not indexed in LRCLIB yet.
 */
export function readYtmNativeLyrics(): string[] | null {
  const candidates = document.querySelectorAll<HTMLElement>(
    "ytmusic-description-shelf-renderer .non-expandable.description, ytmusic-description-shelf-renderer yt-formatted-string.description",
  );
  for (const el of candidates) {
    const raw = (el.textContent ?? "").trim();
    if (!raw || raw.length < 30) continue;
    const lines = raw
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && !/^source:/i.test(l));
    if (lines.length >= 4) {
      return lines;
    }
  }
  return null;
}

export async function listAudioOutputDevices(): Promise<AudioOutputDevice[]> {
  if (!navigator.mediaDevices?.enumerateDevices) {
    return [{ deviceId: "default", label: "System Default Output" }];
  }
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const outputs = devices
      .filter((d) => d.kind === "audiooutput")
      .map((d, idx) => ({
        deviceId: d.deviceId,
        label:
          d.label.trim() ||
          (d.deviceId === "default"
            ? "System Default Output"
            : `Audio Output Device ${idx + 1}`),
      }));
    return outputs.length > 0
      ? outputs
      : [{ deviceId: "default", label: "System Default Output" }];
  } catch {
    return [{ deviceId: "default", label: "System Default Output" }];
  }
}

export async function applyAudioOutputDevice(deviceId: string): Promise<boolean> {
  const normalizedTarget = !deviceId || deviceId === "default" ? "" : deviceId;
  const mediaElements = document.querySelectorAll<HTMLMediaElement>(
    "video, audio",
  );
  let applied = false;
  for (const el of mediaElements) {
    if (typeof el.setSinkId === "function") {
      const currentSink =
        (el as HTMLMediaElement & { sinkId?: string }).sinkId ?? "";
      const normalizedCurrent = currentSink === "default" ? "" : currentSink;
      // Never redundantly call setSinkId when already bound to the target sink
      // (avoids WASAPI audio dropouts/glitches on active playback).
      if (normalizedCurrent === normalizedTarget) {
        applied = true;
        continue;
      }
      try {
        await el.setSinkId(normalizedTarget);
        applied = true;
      } catch {
        // Ignore unavailable sink IDs (e.g. disconnected Bluetooth headset)
      }
    }
  }
  return applied;
}

/**
 * Automatically confirms YouTube Music's "Video paused. Continue watching?" idle dialog
 * so background/system-tray music playback never drops or pauses by itself.
 */
function dismissYouTherePrompt(): void {
  const prompt = document.querySelector<HTMLElement>(
    "ytmusic-you-there-renderer",
  );
  if (!prompt) return;
  const style = window.getComputedStyle(prompt);
  if (style.display === "none" || style.visibility === "hidden") return;
  const confirmBtn = prompt.querySelector<HTMLElement>(
    "yt-button-renderer button, tp-yt-paper-button, #confirm-button button, button",
  );
  if (confirmBtn) {
    confirmBtn.click();
  }
}

export class YtmPlaybackBridge {
  private listeners = new Set<SnapshotListener>();
  private lastSnapshot: PlaybackSnapshot = {
    title: "",
    artist: "",
    album: "",
    cover_url: null,
    is_playing: false,
    position_ms: 0,
    duration_ms: 0,
    volume: 1,
  };
  private lastSentAt = 0;
  private lastTrackSignature = "";
  private lastPlaying = false;
  private lastVolume = 1;
  private lastPromptCheckAt = 0;
  private attachedVideo: HTMLVideoElement | null = null;
  private syncTimer: number | null = null;
  private mutationTimer: number | null = null;
  private observer: MutationObserver | null = null;
  private desiredAudioOutputId = "default";
  private onCastFallback: (() => void) | null = null;

  public start(onCastFallback?: () => void): void {
    if (window.location.hostname !== "music.youtube.com") {
      return;
    }

    this.onCastFallback = onCastFallback ?? null;
    this.attachVideoIfPresent();
    this.pollAndReport(true);

    // Intercept clicks on YouTube Music's "Connect to a device" (Cast) button:
    // if WebView2 does not open a native Chromecast dialog within 220ms, open our Device Connect panel.
    document.addEventListener("click", this.handleDocumentClick, true);

    // Coalesce high-frequency YouTube Polymer DOM mutations (50-300/s) into a single 250ms check
    this.observer = new MutationObserver(() => {
      if (this.mutationTimer !== null) return;
      this.mutationTimer = window.setTimeout(() => {
        this.mutationTimer = null;
        this.attachVideoIfPresent();
        this.pollAndReport(false);
      }, 250);
    });

    if (document.body) {
      this.observer.observe(document.body, {
        childList: true,
        subtree: true,
        characterData: false,
      });
    }

    this.syncTimer = window.setInterval(() => {
      this.attachVideoIfPresent();
      const now = performance.now();
      if (now - this.lastPromptCheckAt >= 2000) {
        this.lastPromptCheckAt = now;
        dismissYouTherePrompt();
      }
      this.pollAndReport(false);
    }, 400);
  }

  public stop(): void {
    document.removeEventListener("click", this.handleDocumentClick, true);
    if (this.syncTimer !== null) {
      window.clearInterval(this.syncTimer);
      this.syncTimer = null;
    }
    if (this.mutationTimer !== null) {
      window.clearTimeout(this.mutationTimer);
      this.mutationTimer = null;
    }
    if (this.observer) {
      this.observer.disconnect();
      this.observer = null;
    }
    if (this.attachedVideo) {
      for (const evt of [
        "play",
        "pause",
        "seeked",
        "loadedmetadata",
        "durationchange",
        "volumechange",
      ]) {
        this.attachedVideo.removeEventListener(evt, this.handleVideoEvent);
      }
      this.attachedVideo = null;
    }
  }

  public setPreferredAudioOutput(deviceId: string): void {
    const nextId = deviceId || "default";
    if (nextId === this.desiredAudioOutputId) {
      return;
    }
    this.desiredAudioOutputId = nextId;
    void applyAudioOutputDevice(this.desiredAudioOutputId);
  }

  public subscribe(listener: SnapshotListener): () => void {
    this.listeners.add(listener);
    listener(this.lastSnapshot);
    return () => {
      this.listeners.delete(listener);
    };
  }

  public getSnapshot(): PlaybackSnapshot {
    return this.lastSnapshot;
  }

  public refreshNow(): PlaybackSnapshot {
    this.attachVideoIfPresent();
    this.pollAndReport(true);
    return this.lastSnapshot;
  }

  public getLivePositionMs(): number {
    let video = this.attachedVideo;
    if (!video || !video.isConnected) {
      video = document.querySelector("video");
      if (video) {
        this.attachVideoIfPresent();
      }
    }
    if (video && Number.isFinite(video.currentTime)) {
      return Math.max(0, Math.round(video.currentTime * 1000));
    }
    return this.lastSnapshot.position_ms;
  }

  private handleDocumentClick = (e: MouseEvent): void => {
    const path = e.composedPath();
    const isCastButton = path.some((node) => {
      if (!(node instanceof Element)) return false;
      const tag = node.tagName.toLowerCase();
      if (tag === "ytmusic-cast-button") return true;
      const aria = (node.getAttribute("aria-label") ?? "").toLowerCase();
      return (
        aria.includes("connect to a device") ||
        aria.includes("cast") ||
        aria.includes("kết nối với thiết bị")
      );
    });

    if (!isCastButton || !this.onCastFallback) {
      return;
    }

    const fallback = this.onCastFallback;
    window.setTimeout(() => {
      const popupOpen = Boolean(
        document.querySelector(
          "tp-yt-iron-dropdown:not([aria-hidden='true']), tp-yt-paper-dialog[aria-hidden='false'], ytmusic-popup-container tp-yt-paper-dialog:not([style*='display: none'])",
        ),
      );
      if (!popupOpen) {
        fallback();
      }
    }, 240);
  };

  private handleVideoEvent = (): void => {
    this.pollAndReport(true);
  };

  private attachVideoIfPresent(): void {
    const video = document.querySelector("video");
    if (!video || video === this.attachedVideo) {
      return;
    }

    if (this.attachedVideo) {
      for (const evt of [
        "play",
        "pause",
        "seeked",
        "loadedmetadata",
        "durationchange",
        "volumechange",
      ]) {
        this.attachedVideo.removeEventListener(evt, this.handleVideoEvent);
      }
    }

    this.attachedVideo = video;
    for (const evt of [
      "play",
      "pause",
      "seeked",
      "loadedmetadata",
      "durationchange",
      "volumechange",
    ]) {
      video.addEventListener(evt, this.handleVideoEvent, { passive: true });
    }

    if (this.desiredAudioOutputId && this.desiredAudioOutputId !== "default") {
      void applyAudioOutputDevice(this.desiredAudioOutputId);
    }
  }

  private pollAndReport(force: boolean): void {
    const meta = readDomMetadata();
    const video = this.attachedVideo ?? document.querySelector("video");
    const isPlaying = video ? !video.paused && !video.ended : false;
    const positionMs =
      video && Number.isFinite(video.currentTime)
        ? Math.max(0, Math.round(video.currentTime * 1000))
        : 0;
    const durationMs =
      video && Number.isFinite(video.duration)
        ? Math.max(0, Math.round(video.duration * 1000))
        : 0;
    const volume = video ? (video.muted ? 0 : video.volume) : 1;

    const snapshot: PlaybackSnapshot = {
      title: meta.title,
      artist: meta.artist,
      album: meta.album,
      cover_url: meta.coverUrl,
      is_playing: isPlaying,
      position_ms: positionMs,
      duration_ms: durationMs,
      volume,
    };

    const sig = `${snapshot.title}|${snapshot.artist}|${snapshot.album}|${snapshot.cover_url ?? ""}|${snapshot.duration_ms}`;
    const now = performance.now();
    const trackChanged = sig !== this.lastTrackSignature;
    const playStateChanged = isPlaying !== this.lastPlaying;
    const volumeChanged = Math.abs(volume - this.lastVolume) >= 0.02;
    const timeTickDue = isPlaying && now - this.lastSentAt >= 900;

    this.lastSnapshot = snapshot;

    if (
      !force &&
      !trackChanged &&
      !playStateChanged &&
      !volumeChanged &&
      !timeTickDue
    ) {
      return;
    }

    this.lastTrackSignature = sig;
    this.lastPlaying = isPlaying;
    this.lastVolume = volume;
    this.lastSentAt = now;

    for (const listener of this.listeners) {
      listener(snapshot);
    }

    if (
      typeof (window as unknown as { __TAURI_INTERNALS__?: unknown })
        .__TAURI_INTERNALS__ !== "undefined"
    ) {
      void invoke("report_playback_snapshot", { snapshot }).catch(() => {});
    }
  }
}

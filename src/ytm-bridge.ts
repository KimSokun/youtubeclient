import { invoke } from "@tauri-apps/api/core";
import type { AudioOutputDevice, PlaybackSnapshot } from "./types/ipc";

type SnapshotListener = (snapshot: PlaybackSnapshot) => void;

/**
 * Upgrades YouTube Music thumbnail URLs (`=w60-h60` / `=w120-h120`) to crisp target size,
 * while filtering out 1x1 `data:image/gif` lazy-load placeholders.
 */
function upgradeArtworkUrl(
  raw: string | null | undefined,
  size = 544,
): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (
    !trimmed ||
    trimmed.startsWith("data:") ||
    trimmed.startsWith("about:") ||
    trimmed.startsWith("blob:")
  ) {
    return null;
  }
  if (trimmed.includes("googleusercontent.com")) {
    return trimmed.replace(/=w\d+-h\d+[^&]*/i, `=w${size}-h${size}-l90-rj`);
  }
  return trimmed;
}

type PolymerThumbnailEntry = { url?: string };
type PolymerQueueItemData = {
  videoId?: string;
  thumbnail?: { thumbnails?: PolymerThumbnailEntry[] };
  playlistPanelVideoRenderer?: {
    videoId?: string;
    thumbnail?: { thumbnails?: PolymerThumbnailEntry[] };
  };
};
type PolymerQueueElement = HTMLElement & {
  data?: PolymerQueueItemData;
  __data?: { data?: PolymerQueueItemData };
};

function readQueueItemCoverUrl(node: PolymerQueueElement): string | null {
  const img = node.querySelector<HTMLImageElement>("img");
  const fromDom = upgradeArtworkUrl(img?.currentSrc || img?.src, 320);
  if (fromDom) return fromDom;

  const data = node.data ?? node.__data?.data;
  const thumbs =
    data?.thumbnail?.thumbnails ??
    data?.playlistPanelVideoRenderer?.thumbnail?.thumbnails;
  if (Array.isArray(thumbs) && thumbs.length > 0) {
    const rawThumb = thumbs[thumbs.length - 1]?.url;
    const upgraded = upgradeArtworkUrl(rawThumb, 320);
    if (upgraded) return upgraded;
  }

  const videoId = data?.videoId ?? data?.playlistPanelVideoRenderer?.videoId;
  if (videoId && /^[a-zA-Z0-9_-]{6,20}$/.test(videoId)) {
    return `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
  }
  return null;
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

function queryActiveQueueNodes(): HTMLElement[] {
  const scoped = document.querySelectorAll<HTMLElement>(
    "ytmusic-player-queue #contents > ytmusic-player-queue-item, ytmusic-player-queue #automix-contents > ytmusic-player-queue-item",
  );
  const rawList =
    scoped.length > 0
      ? scoped
      : document.querySelectorAll<HTMLElement>("ytmusic-player-queue-item");

  const visible: HTMLElement[] = [];
  rawList.forEach((node) => {
    if (
      node.hidden ||
      node.style.display === "none" ||
      node.closest("[hidden]")
    ) {
      return;
    }
    visible.push(node);
  });
  return visible;
}

/**
 * Reads YouTube Music's live Up Next queue from the DOM (`ytmusic-player-queue-item`)
 * so the full-screen ambient player can toggle seamlessly between Lyrics and Queue like `ytm-rs`.
 */
export function readYtmQueueItems(): YtmQueueItem[] {
  const nodes = queryActiveQueueNodes();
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
    const coverUrl = readQueueItemCoverUrl(node as PolymerQueueElement);
    const btnState = node
      .querySelector("ytmusic-play-button-renderer")
      ?.getAttribute("state");
    const selected =
      node.hasAttribute("selected") ||
      node.getAttribute("play-button-state") === "playing" ||
      node.getAttribute("play-button-state") === "paused" ||
      btnState === "playing" ||
      btnState === "paused";
    items.push({
      index,
      title,
      artist,
      duration,
      coverUrl,
      selected,
    });
  });
  return items;
}

/**
 * Plays a specific track from YouTube Music's Up Next queue directly using the exact same
 * visible-node index ordering produced by `readYtmQueueItems()`.
 */
export function playYtmQueueItem(index: number): boolean {
  const nodes = queryActiveQueueNodes();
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

export interface YtmCaptionTrack {
  key: string;
  languageCode: string;
  label: string;
  kind: string;
  vssId: string;
  isAuto: boolean;
}

export interface YtmCaptionState {
  tracks: YtmCaptionTrack[];
  activeKey: string | null;
}

interface RawYtmCaptionEntry {
  languageCode?: string;
  languageName?: string;
  displayName?: string;
  name?: { simpleText?: string; runs?: Array<{ text?: string }> };
  kind?: string;
  vssId?: string;
  vss_id?: string;
}

interface YtmMoviePlayerElement extends HTMLElement {
  getOption?: (module: string, option: string) => unknown;
  setOption?: (module: string, option: string, value: unknown) => void;
  loadModule?: (module: string) => void;
  unloadModule?: (module: string) => void;
  getPlayerResponse?: () => {
    captions?: {
      playerCaptionsTracklistRenderer?: {
        captionTracks?: RawYtmCaptionEntry[];
      };
    };
  };
}

function resolveRawCaptionLabel(entry: RawYtmCaptionEntry, fallbackCode: string): string {
  if (typeof entry.displayName === "string" && entry.displayName.trim()) {
    return entry.displayName.trim();
  }
  if (typeof entry.languageName === "string" && entry.languageName.trim()) {
    return entry.languageName.trim();
  }
  if (typeof entry.name?.simpleText === "string" && entry.name.simpleText.trim()) {
    return entry.name.simpleText.trim();
  }
  if (Array.isArray(entry.name?.runs)) {
    const joined = entry.name.runs.map((r) => r.text ?? "").join("").trim();
    if (joined) return joined;
  }
  return fallbackCode.toUpperCase();
}

function getMoviePlayer(): YtmMoviePlayerElement | null {
  return document.querySelector<YtmMoviePlayerElement>(
    "#movie_player, .html5-video-player",
  );
}

/**
 * Reads available artist/video subtitle tracks from YouTube Music's `#movie_player`
 * (including tracks uploaded by the artist when captions module isn't loaded yet) and `<video>.textTracks`.
 */
export function readYtmCaptionTracks(): YtmCaptionState {
  const byKey = new Map<string, YtmCaptionTrack>();
  let activeKey: string | null = null;

  try {
    const player = getMoviePlayer();
    const rawTracks: RawYtmCaptionEntry[] = [];

    const fromOption = player?.getOption?.("captions", "tracklist");
    if (Array.isArray(fromOption)) {
      for (const item of fromOption) {
        if (item && typeof item === "object") {
          rawTracks.push(item as RawYtmCaptionEntry);
        }
      }
    }

    const fromResponse =
      player?.getPlayerResponse?.()?.captions?.playerCaptionsTracklistRenderer
        ?.captionTracks;
    if (Array.isArray(fromResponse)) {
      for (const item of fromResponse) {
        if (item && typeof item === "object") {
          rawTracks.push(item);
        }
      }
    }

    for (const raw of rawTracks) {
      const code = (raw.languageCode ?? "").trim();
      if (!code) continue;
      const kind = (raw.kind ?? "").trim();
      const isAuto = kind === "asr";
      const vssId = (raw.vssId ?? raw.vss_id ?? (isAuto ? `a.${code}` : `.${code}`)).trim();
      const key = `${code}::${kind || "manual"}`;
      if (byKey.has(key)) continue;
      const baseLabel = resolveRawCaptionLabel(raw, code);
      byKey.set(key, {
        key,
        languageCode: code,
        label: isAuto && !/auto/i.test(baseLabel) ? `${baseLabel} (Auto)` : baseLabel,
        kind,
        vssId,
        isAuto,
      });
    }

    const activeOpt = player?.getOption?.("captions", "track");
    if (activeOpt && typeof activeOpt === "object") {
      const activeRaw = activeOpt as RawYtmCaptionEntry;
      const activeCode = (activeRaw.languageCode ?? "").trim();
      if (activeCode) {
        const activeKind = (activeRaw.kind ?? "").trim();
        const candidateKey = `${activeCode}::${activeKind || "manual"}`;
        if (byKey.has(candidateKey)) {
          activeKey = candidateKey;
        } else {
          for (const t of byKey.values()) {
            if (t.languageCode === activeCode) {
              activeKey = t.key;
              break;
            }
          }
        }
      }
    }
  } catch {
    // Ignore player access errors outside music.youtube.com
  }

  // Fallback / supplement from HTML5 <video>.textTracks if needed
  try {
    const video = document.querySelector<HTMLVideoElement>("video");
    if (video?.textTracks) {
      for (let i = 0; i < video.textTracks.length; i++) {
        const tt = video.textTracks[i];
        if (!tt || (tt.kind !== "subtitles" && tt.kind !== "captions")) continue;
        const code = (tt.language || "").trim();
        if (!code) continue;
        const key = `${code}::html5`;
        const existingSameCode = Array.from(byKey.values()).find(
          (t) => t.languageCode === code,
        );
        if (!existingSameCode) {
          byKey.set(key, {
            key,
            languageCode: code,
            label: tt.label?.trim() || code.toUpperCase(),
            kind: "",
            vssId: `.${code}`,
            isAuto: false,
          });
        }
        if (tt.mode === "showing" && !activeKey) {
          activeKey = existingSameCode?.key ?? key;
        }
      }
    }
  } catch {
    // Ignore
  }

  // Sort manual artist subtitles first (prioritizing Khmer & English), then auto-generated
  const rank = (t: YtmCaptionTrack): number => {
    if (!t.isAuto && t.languageCode === "km") return 0;
    if (!t.isAuto && t.languageCode === "en") return 1;
    if (!t.isAuto) return 2;
    return 3;
  };
  const tracks = Array.from(byKey.values()).sort(
    (a, b) => rank(a) - rank(b) || a.label.localeCompare(b.label),
  );

  return { tracks, activeKey };
}

let captionResyncTimer: number | null = null;

/**
 * Selects an artist subtitle/caption language on YouTube Music (`track`), or turns subtitles Off (`null`).
 */
export function setYtmCaptionTrack(track: YtmCaptionTrack | null): boolean {
  if (captionResyncTimer !== null) {
    window.clearTimeout(captionResyncTimer);
    captionResyncTimer = null;
  }

  let updated = false;
  try {
    const player = getMoviePlayer();
    if (player) {
      if (!track) {
        player.setOption?.("captions", "track", {});
        player.unloadModule?.("captions");
        updated = true;
      } else {
        player.loadModule?.("captions");
        const payload: Record<string, string> = {
          languageCode: track.languageCode,
        };
        if (track.vssId) {
          payload.vss_id = track.vssId;
        }
        player.setOption?.("captions", "track", payload);
        captionResyncTimer = window.setTimeout(() => {
          captionResyncTimer = null;
          try {
            player.setOption?.("captions", "track", payload);
          } catch {
            // Ignore async re-sync failure
          }
        }, 65);
        updated = true;
      }
    }
  } catch {
    // Ignore
  }

  try {
    const video = document.querySelector<HTMLVideoElement>("video");
    if (video?.textTracks) {
      for (let i = 0; i < video.textTracks.length; i++) {
        const tt = video.textTracks[i];
        if (!tt || (tt.kind !== "subtitles" && tt.kind !== "captions")) continue;
        tt.mode =
          track && tt.language === track.languageCode ? "showing" : "disabled";
        updated = true;
      }
    }
  } catch {
    // Ignore
  }

  return updated;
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

export function buildTrackIdentity(title: string, artist: string): string {
  const t = title.trim().toLowerCase();
  if (!t) return "";
  return `${t}::${artist.trim().toLowerCase()}`;
}

export function didTrackIdentityChange(
  prevIdentity: string,
  nextIdentity: string,
): boolean {
  return Boolean(prevIdentity && nextIdentity && prevIdentity !== nextIdentity);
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
  private lastTrackIdentity = "";
  private pendingTrackResetUntil = 0;
  private awaitingResetSeek = false;
  private preSwitchVideoSrc = "";
  private preSwitchDuration = 0;
  private switchDetectedAt = 0;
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
    if (this.awaitingResetSeek && performance.now() < this.pendingTrackResetUntil) {
      return 0;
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

  private maybeRewindSwitchedTrack(
    video: HTMLVideoElement,
    now: number,
    evtType = "",
  ): void {
    if (!this.awaitingResetSeek) return;
    if (now >= this.pendingTrackResetUntil) {
      this.awaitingResetSeek = false;
      return;
    }

    const srcChanged = video.currentSrc !== this.preSwitchVideoSrc;
    const durChanged =
      Number.isFinite(video.duration) &&
      Math.abs(video.duration - this.preSwitchDuration) > 0.5;
    const settled =
      evtType === "loadedmetadata" ||
      evtType === "durationchange" ||
      srcChanged ||
      durChanged ||
      now - this.switchDetectedAt >= 450;

    if (!settled) return;

    if (video.currentTime <= 1.5) {
      this.awaitingResetSeek = false;
    } else if (video.readyState >= 1) {
      // Clear YouTube Music cached mid-song resume position so Next Track starts from 0:00
      try {
        video.currentTime = 0;
      } catch {
        // Ignore unseekable stream state
      }
      this.awaitingResetSeek = false;
    }
  }

  private handleVideoEvent = (event?: Event): void => {
    if (this.attachedVideo) {
      this.maybeRewindSwitchedTrack(
        this.attachedVideo,
        performance.now(),
        event?.type ?? "",
      );
    }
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
    const now = performance.now();
    const nextIdentity = buildTrackIdentity(meta.title, meta.artist);

    if (didTrackIdentityChange(this.lastTrackIdentity, nextIdentity)) {
      this.pendingTrackResetUntil = now + 2200;
      this.awaitingResetSeek = true;
      this.switchDetectedAt = now;
      this.preSwitchVideoSrc = video?.currentSrc ?? "";
      this.preSwitchDuration =
        video && Number.isFinite(video.duration) ? video.duration : 0;
    }
    if (nextIdentity) {
      this.lastTrackIdentity = nextIdentity;
    }

    if (video) {
      this.maybeRewindSwitchedTrack(video, now);
    }

    const positionMs =
      this.awaitingResetSeek && now < this.pendingTrackResetUntil
        ? 0
        : video && Number.isFinite(video.currentTime)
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

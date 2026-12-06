export interface YtmQueueItem {
  index: number;
  title: string;
  artist: string;
  duration: string;
  coverUrl: string | null;
  selected: boolean;
}

export interface QueueElementLike {
  hidden?: boolean | string;
  tagName?: string;
  style?: { display?: string };
  parentElement?: QueueElementLike | null;
  hasAttribute?: (name: string) => boolean;
}

export interface PolymerThumbnailEntry {
  url?: string;
}

export interface PolymerTextRun {
  text?: string;
}

export interface PolymerTextValue {
  simpleText?: string;
  runs?: PolymerTextRun[];
}

export interface PolymerPanelVideoRenderer {
  videoId?: string;
  selected?: boolean;
  title?: PolymerTextValue | string;
  shortBylineText?: PolymerTextValue | string;
  longBylineText?: PolymerTextValue | string;
  lengthText?: PolymerTextValue | string;
  thumbnail?: { thumbnails?: PolymerThumbnailEntry[] };
  navigationEndpoint?: {
    watchEndpoint?: { videoId?: string };
  };
}

export interface PolymerQueueItemData extends PolymerPanelVideoRenderer {
  playlistPanelVideoRenderer?: PolymerPanelVideoRenderer;
  playlistPanelVideoWrapperRenderer?: {
    primaryRenderer?: {
      playlistPanelVideoRenderer?: PolymerPanelVideoRenderer;
    };
    counterpart?: Array<{
      counterpartRenderer?: {
        playlistPanelVideoRenderer?: PolymerPanelVideoRenderer;
      };
    }>;
  };
  primaryRenderer?: {
    playlistPanelVideoRenderer?: PolymerPanelVideoRenderer;
  };
}

/**
 * Upgrades YouTube Music thumbnail URLs (`=w60-h60` / `=w120-h120`) to crisp target size,
 * while filtering out 1x1 `data:image/gif` lazy-load placeholders.
 */
export function upgradeArtworkUrl(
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

export function extractVideoIdFromHref(
  href: string | null | undefined,
): string | null {
  if (!href) return null;
  const match = /[?&]v=([a-zA-Z0-9_-]{6,20})/.exec(href);
  return match?.[1] ?? null;
}

export function readPolymerText(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (!value || typeof value !== "object") return "";
  const v = value as PolymerTextValue;
  if (typeof v.simpleText === "string" && v.simpleText.trim()) {
    return v.simpleText.trim();
  }
  if (Array.isArray(v.runs)) {
    return v.runs
      .map((r) => (typeof r?.text === "string" ? r.text : ""))
      .join("")
      .trim();
  }
  return "";
}

/**
 * Unwraps YouTube Music's queue item Polymer objects, including Song/Video switchable
 * `playlistPanelVideoWrapperRenderer` containers.
 */
export function unwrapPolymerQueueRenderer(
  raw: unknown,
): PolymerPanelVideoRenderer | null {
  if (!raw || typeof raw !== "object") return null;
  const data = raw as PolymerQueueItemData;
  const unwrapped =
    data.playlistPanelVideoRenderer ??
    data.playlistPanelVideoWrapperRenderer?.primaryRenderer
      ?.playlistPanelVideoRenderer ??
    data.primaryRenderer?.playlistPanelVideoRenderer ??
    data.playlistPanelVideoWrapperRenderer?.counterpart?.[0]
      ?.counterpartRenderer?.playlistPanelVideoRenderer;
  if (unwrapped && typeof unwrapped === "object") {
    return unwrapped;
  }
  if (
    data.thumbnail ||
    data.videoId ||
    data.title ||
    data.navigationEndpoint ||
    typeof data.selected === "boolean"
  ) {
    return data;
  }
  return null;
}

/**
 * Extracts a crisp cover URL from a YouTube Music Polymer queue item (or thumbnail container),
 * falling back to `i.ytimg.com/vi/<videoId>/hqdefault.jpg` when thumbnails are lazy-unloaded.
 */
export function extractQueueCoverUrlFromPolymer(
  raw: unknown,
  size = 320,
): string | null {
  const renderer = unwrapPolymerQueueRenderer(raw);
  if (!renderer) return null;

  const thumbs = renderer.thumbnail?.thumbnails;
  if (Array.isArray(thumbs) && thumbs.length > 0) {
    for (let i = thumbs.length - 1; i >= 0; i--) {
      const upgraded = upgradeArtworkUrl(thumbs[i]?.url, size);
      if (upgraded) return upgraded;
    }
  }

  const videoId =
    renderer.videoId ?? renderer.navigationEndpoint?.watchEndpoint?.videoId;
  if (videoId && /^[a-zA-Z0-9_-]{6,20}$/.test(videoId)) {
    return `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
  }
  return null;
}

/**
 * Returns true only when `node` itself or an ancestor strictly *inside* `ytmusic-player-queue`
 * (such as `#automix-contents[hidden]` or a hidden video/audio counterpart) is hidden.
 * Outer containers (`ytmusic-player-queue`, `ytmusic-tab-renderer`, `ytmusic-player-page`)
 * are intentionally ignored so the active live queue remains readable while browsing Home or
 * viewing Lyrics.
 */
export function isHiddenWithinQueue(
  node: QueueElementLike,
  queueRoot: QueueElementLike | null,
): boolean {
  let cur: QueueElementLike | null = node;
  while (cur && cur !== queueRoot) {
    if (cur !== node) {
      const tag = (cur.tagName ?? "").toLowerCase();
      if (
        tag === "ytmusic-player-queue" ||
        tag === "ytmusic-tab-renderer" ||
        tag === "ytmusic-player-page" ||
        tag === "tp-yt-iron-pages"
      ) {
        return false;
      }
    }
    if (
      cur.hidden ||
      cur.hasAttribute?.("hidden") ||
      cur.style?.display === "none"
    ) {
      return true;
    }
    cur = cur.parentElement ?? null;
  }
  return false;
}

/**
 * Converts YouTube Music Polymer/Redux queue store entries into `YtmQueueItem[]` when DOM
 * queue elements have not yet mounted (e.g., cold start before opening the player page).
 */
export function extractPolymerQueueEntries(
  rawItems: readonly unknown[],
  size = 320,
): YtmQueueItem[] {
  const items: YtmQueueItem[] = [];
  rawItems.forEach((raw, index) => {
    const renderer = unwrapPolymerQueueRenderer(raw);
    if (!renderer) return;
    const title = readPolymerText(renderer.title);
    if (!title) return;
    const rawArtist =
      readPolymerText(renderer.shortBylineText) ||
      readPolymerText(renderer.longBylineText);
    const artist = rawArtist.split(/[•·]/)[0]?.trim() ?? rawArtist;
    const duration = readPolymerText(renderer.lengthText);
    const coverUrl = extractQueueCoverUrlFromPolymer(renderer, size);
    items.push({
      index,
      title,
      artist,
      duration,
      coverUrl,
      selected: Boolean(renderer.selected),
    });
  });
  return items;
}

export function areQueueItemsEqual(
  a: readonly YtmQueueItem[],
  b: readonly YtmQueueItem[],
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (
      !x ||
      !y ||
      x.index !== y.index ||
      x.title !== y.title ||
      x.artist !== y.artist ||
      x.duration !== y.duration ||
      x.coverUrl !== y.coverUrl ||
      x.selected !== y.selected
    ) {
      return false;
    }
  }
  return true;
}

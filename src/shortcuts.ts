import type { PlaybackAction, ShortcutSettings } from "./types/ipc";

export type InAppShortcutAction =
  | "app_play_pause"
  | "app_next_track"
  | "app_previous_track"
  | "app_seek_forward"
  | "app_seek_backward"
  | "app_volume_up"
  | "app_volume_down"
  | "app_toggle_mute"
  | "app_toggle_lyrics"
  | "app_open_settings";

declare global {
  interface Window {
    __K2YTM_RECORDING_SHORTCUT__?: boolean;
  }
}

const CODE_KEY_MAP: Record<string, string> = {
  Space: "Space",
  Comma: ",",
  Period: ".",
  Slash: "/",
  Minus: "-",
  Equal: "=",
  BracketLeft: "[",
  BracketRight: "]",
  Semicolon: ";",
  Quote: "'",
  Backquote: "`",
  Backslash: "\\",
};

/**
 * Converts a browser KeyboardEvent into a canonical accelerator string (e.g. `Space`, `M`,
 * `Ctrl+ArrowRight`, `Ctrl+,`). Uses physical `e.code` for Space, letters, digits, and punctuation
 * so shortcuts work reliably even when Khmer or other non-Latin keyboard layouts are active.
 */
export function formatKeyEventToAccelerator(e: KeyboardEvent): string | null {
  const key = e.key;
  if (
    key === "Control" ||
    key === "Shift" ||
    key === "Alt" ||
    key === "Meta" ||
    key === "Dead" ||
    key === "Process"
  ) {
    return null;
  }

  let normalized = "";
  const code = e.code || "";

  if (code === "Space" || key === " " || key === "\u200B") {
    normalized = "Space";
  } else if (/^Key[A-Z]$/.test(code)) {
    normalized = code.slice(3);
  } else if (/^Digit[0-9]$/.test(code)) {
    normalized = code.slice(5);
  } else if (code in CODE_KEY_MAP) {
    normalized = CODE_KEY_MAP[code] ?? key;
  } else if (key.length === 1) {
    normalized = key.toUpperCase();
  } else {
    normalized = key;
  }

  if (!normalized) return null;

  const parts: string[] = [];
  if (e.ctrlKey) parts.push("Ctrl");
  if (e.altKey) parts.push("Alt");
  if (e.shiftKey) parts.push("Shift");
  if (e.metaKey) parts.push("Super");
  parts.push(normalized);

  return parts.join("+");
}

export function normalizeAccelerator(raw: string | null | undefined): string {
  if (!raw) return "";
  return raw
    .trim()
    .split("+")
    .map((part) => {
      const p = part.trim().toLowerCase();
      if (p === "control" || p === "ctrl") return "ctrl";
      if (p === "cmd" || p === "meta" || p === "super") return "super";
      if (p === "spacebar" || p === " ") return "space";
      return p;
    })
    .filter(Boolean)
    .join("+");
}

const GLOBAL_MODIFIER_TOKENS = new Set([
  "ctrl",
  "control",
  "alt",
  "shift",
  "super",
  "cmd",
  "meta",
]);

/**
 * Matches Rust's `is_safe_global_accelerator`: global Windows hotkeys must include a modifier
 * (`Ctrl`/`Alt`/`Shift`/`Super`) plus a non-empty trigger key, or be a dedicated Media / Function
 * key (`Media*`, `F1`-`F24`) so bare keys like `Space` or `M` never hijack typing in other Windows apps.
 */
export function isSafeGlobalAccelerator(accelerator: string): boolean {
  const trimmed = accelerator.trim();
  if (!trimmed) return false;
  const lower = trimmed.toLowerCase();
  if (lower.includes("+")) {
    let hasModifier = false;
    let hasKey = false;
    for (const rawPart of lower.split("+")) {
      const part = rawPart.trim();
      if (!part) return false;
      if (GLOBAL_MODIFIER_TOKENS.has(part)) {
        hasModifier = true;
      } else {
        hasKey = true;
      }
    }
    return hasModifier && hasKey;
  }
  if (lower.startsWith("media") || lower.startsWith("audiovolume")) {
    return true;
  }
  if (/^f([1-9]|1[0-9]|2[0-4])$/.test(lower)) {
    return true;
  }
  return false;
}

/**
 * Inspects the full Shadow-DOM-aware `composedPath()` so typing inside YouTube Music's
 * Polymer search bar, Settings inputs, or Custom CSS textarea never triggers shortcuts.
 */
export function isTypingInInput(e: KeyboardEvent): boolean {
  const path =
    typeof e.composedPath === "function" ? e.composedPath() : [e.target];
  for (const node of path) {
    if (!(node instanceof Element)) continue;
    const tag = node.tagName.toLowerCase();
    if (tag === "textarea" || tag === "select") {
      return true;
    }
    if (tag === "input") {
      const inputType = ((node as HTMLInputElement).type || "text").toLowerCase();
      if (inputType === "range" || inputType === "button" || inputType === "checkbox") {
        continue;
      }
      return true;
    }
    if (
      node instanceof HTMLElement &&
      (node.isContentEditable || node.getAttribute("role") === "textbox")
    ) {
      return true;
    }
  }
  return false;
}

export function isRangeInputFocused(e: KeyboardEvent): boolean {
  const path =
    typeof e.composedPath === "function" ? e.composedPath() : [e.target];
  for (const node of path) {
    if (
      node instanceof HTMLInputElement &&
      node.type.toLowerCase() === "range"
    ) {
      return true;
    }
  }
  return false;
}

const IN_APP_ORDER: readonly InAppShortcutAction[] = [
  "app_play_pause",
  "app_next_track",
  "app_previous_track",
  "app_seek_forward",
  "app_seek_backward",
  "app_volume_up",
  "app_volume_down",
  "app_toggle_mute",
  "app_toggle_lyrics",
  "app_open_settings",
];

const REPEATABLE_ACTIONS = new Set<InAppShortcutAction>([
  "app_seek_forward",
  "app_seek_backward",
  "app_volume_up",
  "app_volume_down",
]);

/**
 * Matches a browser KeyboardEvent against configured in-app shortcuts.
 * Returns `null` when typing in a text field, recording a shortcut, or no binding matches.
 */
export function matchInAppShortcut(
  e: KeyboardEvent,
  shortcuts: ShortcutSettings,
): InAppShortcutAction | null {
  if (window.__K2YTM_RECORDING_SHORTCUT__) {
    return null;
  }

  const combo = formatKeyEventToAccelerator(e);
  if (!combo) return null;
  const normalizedCombo = normalizeAccelerator(combo);

  // Allow Ctrl+, (Open Settings) even if focused inside a search bar,
  // but ignore all other shortcuts while typing text.
  const typing = isTypingInInput(e);
  const rangeFocused = isRangeInputFocused(e);
  const isArrow = e.key.startsWith("Arrow");

  for (const action of IN_APP_ORDER) {
    const binding = normalizeAccelerator(shortcuts[action]);
    if (!binding || binding !== normalizedCombo) continue;

    if (typing && action !== "app_open_settings") {
      return null;
    }
    if (rangeFocused && isArrow && !e.ctrlKey && !e.altKey) {
      return null;
    }
    if (e.repeat && !REPEATABLE_ACTIONS.has(action)) {
      // Signal caller to still swallow key repeat? Return null only for non-matching;
      // handled cleanly by checking `e.repeat` in caller so `Space` repeat doesn't scroll page!
      return action;
    }
    return action;
  }

  return null;
}

export function isRepeatableShortcut(action: InAppShortcutAction): boolean {
  return REPEATABLE_ACTIONS.has(action);
}

/**
 * Maps pure playback shortcuts directly to Tauri IPC commands so `titlebar-entry.ts` and `main.tsx`
 * stay in sync without duplicating command structures.
 */
export function playbackCommandForShortcut(
  action: InAppShortcutAction,
): PlaybackAction | null {
  switch (action) {
    case "app_play_pause":
      return { action: "play_pause" };
    case "app_next_track":
      return { action: "next" };
    case "app_previous_track":
      return { action: "previous" };
    case "app_seek_forward":
      return { action: "seek_relative_ms", value: 5000 };
    case "app_seek_backward":
      return { action: "seek_relative_ms", value: -5000 };
    case "app_volume_up":
      return { action: "adjust_volume", value: 0.05 };
    case "app_volume_down":
      return { action: "adjust_volume", value: -0.05 };
    case "app_toggle_mute":
      return { action: "toggle_mute" };
    default:
      return null;
  }
}

/**
 * Formats an accelerator for sleek visual display (e.g. `Ctrl+ArrowRight` -> `Ctrl + →`).
 */
export function formatAcceleratorLabel(acc: string): string {
  if (!acc || !acc.trim()) return "Unbound";
  return acc
    .split("+")
    .map((part) => {
      switch (part.trim()) {
        case "ArrowRight":
          return "→";
        case "ArrowLeft":
          return "←";
        case "ArrowUp":
          return "↑";
        case "ArrowDown":
          return "↓";
        case "MediaPlayPause":
          return "Media Play/Pause";
        case "MediaTrackNext":
          return "Media Next";
        case "MediaTrackPrevious":
          return "Media Prev";
        default:
          return part.trim();
      }
    })
    .join(" + ");
}

const HUD_ID = "k2ytm-shortcut-hud";
let hudHideTimer: number | null = null;

/**
 * Displays a crisp, non-interactive 850ms glass pill feedback toast when an in-app shortcut fires.
 */
export function showShortcutHud(text: string): void {
  if (!document.documentElement) return;
  let el = document.getElementById(HUD_ID) as HTMLDivElement | null;
  if (!el) {
    el = document.createElement("div");
    el.id = HUD_ID;
    el.setAttribute("role", "status");
    el.setAttribute("aria-live", "polite");
    el.setAttribute("aria-atomic", "true");
    el.style.position = "fixed";
    el.style.left = "50%";
    el.style.bottom = "96px";
    el.style.transform = "translateX(-50%) translateY(8px)";
    el.style.zIndex = "2147483647";
    el.style.pointerEvents = "none";
    el.style.padding = "8px 16px";
    el.style.borderRadius = "9999px";
    el.style.background = "rgba(15, 16, 24, 0.84)";
    el.style.border = "1px solid rgba(255, 255, 255, 0.16)";
    el.style.backdropFilter = "blur(18px)";
    el.style.color = "#ffffff";
    el.style.fontFamily = "'Segoe UI Variable', 'Segoe UI', system-ui, sans-serif";
    el.style.fontSize = "13px";
    el.style.fontWeight = "600";
    el.style.letterSpacing = "0.01em";
    el.style.boxShadow = "0 14px 36px rgba(0, 0, 0, 0.45)";
    el.style.opacity = "0";
    el.style.transition = "opacity 160ms ease, transform 160ms ease";
    document.documentElement.appendChild(el);
  }

  el.textContent = text;
  el.style.opacity = "1";
  el.style.transform = "translateX(-50%) translateY(0px)";

  if (hudHideTimer !== null) {
    window.clearTimeout(hudHideTimer);
  }
  hudHideTimer = window.setTimeout(() => {
    hudHideTimer = null;
    if (el) {
      el.style.opacity = "0";
      el.style.transform = "translateX(-50%) translateY(6px)";
    }
  }, 850);
}

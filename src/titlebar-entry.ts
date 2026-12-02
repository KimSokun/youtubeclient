import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { isRepeatableShortcut, matchInAppShortcut } from "./shortcuts";
import {
  TITLEBAR_CSS,
  createNativeTitlebar,
  nextThemeMode,
} from "./titlebar-dom";
import {
  DEFAULT_CONFIG,
  type AppConfig,
  type OverlayPanel,
  type PlaybackSnapshot,
  type ThemePalette,
} from "./types/ipc";

const style = document.createElement("style");
style.textContent = TITLEBAR_CSS;
document.head.appendChild(style);

let activePanel: OverlayPanel = "none";
let currentConfig: AppConfig | null = null;
let pendingThemeConfig: AppConfig | null = null;
let themeSaveInFlight = false;
let themeSaveTimer: number | null = null;

function flushThemeSave(): void {
  if (themeSaveTimer !== null) {
    window.clearTimeout(themeSaveTimer);
    themeSaveTimer = null;
  }
  if (themeSaveInFlight || !pendingThemeConfig) {
    return;
  }
  const payload = pendingThemeConfig;
  pendingThemeConfig = null;
  themeSaveInFlight = true;
  void invoke<AppConfig>("save_config", { config: payload })
    .then((saved) => {
      themeSaveInFlight = false;
      if (pendingThemeConfig) {
        flushThemeSave();
        return;
      }
      currentConfig = saved;
      titlebar.setThemeMode(saved.appearance.theme);
    })
    .catch(() => {
      themeSaveInFlight = false;
      if (pendingThemeConfig) {
        flushThemeSave();
      }
    });
}

const titlebar = createNativeTitlebar(
  document.body,
  (target) => {
    const isSameLyrics =
      target === "lyrics_full" &&
      (activePanel === "lyrics_full" || activePanel === "lyrics_split");
    const next: OverlayPanel =
      isSameLyrics || activePanel === target ? "none" : target;
    activePanel = next;
    titlebar.setActivePanel(next);
    void invoke("set_overlay_panel", { panel: next }).catch(() => {});
  },
  () => {
    if (!currentConfig) return;
    const nextTheme = nextThemeMode(currentConfig.appearance.theme);
    const updated: AppConfig = {
      ...currentConfig,
      appearance: {
        ...currentConfig.appearance,
        theme: nextTheme,
      },
    };
    currentConfig = updated;
    pendingThemeConfig = updated;
    titlebar.setThemeMode(nextTheme);
    if (themeSaveTimer !== null) {
      window.clearTimeout(themeSaveTimer);
    }
    themeSaveTimer = window.setTimeout(() => {
      themeSaveTimer = null;
      flushThemeSave();
    }, 120);
  },
);

window.addEventListener("pagehide", flushThemeSave);
window.addEventListener("beforeunload", flushThemeSave);

// Forward in-app keyboard shortcuts (Space, M, L, arrows, Ctrl+,) even when Titlebar has focus
window.addEventListener(
  "keydown",
  (e: KeyboardEvent) => {
    if (e.key === "Escape" && activePanel !== "none") {
      e.preventDefault();
      activePanel = "none";
      titlebar.setActivePanel("none");
      void invoke("set_overlay_panel", { panel: "none" }).catch(() => {});
      return;
    }

    const shortcuts = (currentConfig ?? DEFAULT_CONFIG).shortcuts;
    const action = matchInAppShortcut(e, shortcuts);
    if (!action) return;

    e.preventDefault();
    e.stopImmediatePropagation();

    if (e.repeat && !isRepeatableShortcut(action)) {
      return;
    }

    switch (action) {
      case "app_play_pause":
        void invoke("control_playback", {
          command: { action: "play_pause" },
        }).catch(() => {});
        break;
      case "app_next_track":
        void invoke("control_playback", {
          command: { action: "next" },
        }).catch(() => {});
        break;
      case "app_previous_track":
        void invoke("control_playback", {
          command: { action: "previous" },
        }).catch(() => {});
        break;
      case "app_seek_forward":
        void invoke("control_playback", {
          command: { action: "seek_relative_ms", value: 5000 },
        }).catch(() => {});
        break;
      case "app_seek_backward":
        void invoke("control_playback", {
          command: { action: "seek_relative_ms", value: -5000 },
        }).catch(() => {});
        break;
      case "app_volume_up":
        void invoke("control_playback", {
          command: { action: "adjust_volume", value: 0.05 },
        }).catch(() => {});
        break;
      case "app_volume_down":
        void invoke("control_playback", {
          command: { action: "adjust_volume", value: -0.05 },
        }).catch(() => {});
        break;
      case "app_toggle_mute":
        void invoke("control_playback", {
          command: { action: "toggle_mute" },
        }).catch(() => {});
        break;
      case "app_toggle_lyrics": {
        const next: OverlayPanel =
          activePanel === "lyrics_full" || activePanel === "lyrics_split"
            ? "none"
            : "lyrics_full";
        activePanel = next;
        titlebar.setActivePanel(next);
        void invoke("set_overlay_panel", { panel: next }).catch(() => {});
        break;
      }
      case "app_open_settings": {
        const next: OverlayPanel =
          activePanel === "settings" ? "none" : "settings";
        activePanel = next;
        titlebar.setActivePanel(next);
        void invoke("set_overlay_panel", { panel: next }).catch(() => {});
        break;
      }
    }
  },
  true,
);

void invoke<AppConfig>("get_config")
  .then((cfg) => {
    currentConfig = cfg;
    titlebar.setThemeMode(cfg.appearance.theme);
  })
  .catch(() => {});

void invoke<ThemePalette>("get_theme_palette")
  .then((palette) => titlebar.setPalette(palette))
  .catch(() => {});

void invoke<PlaybackSnapshot>("get_playback_snapshot")
  .then((snap) => titlebar.setPlayback(snap))
  .catch(() => {});

void listen<OverlayPanel>("shell:panel", (event) => {
  activePanel = event.payload;
  titlebar.setActivePanel(event.payload);
}).catch(() => {});

void listen<PlaybackSnapshot>("playback:state", (event) => {
  titlebar.setPlayback(event.payload);
}).catch(() => {});

void listen<boolean>("shell:auth_mode", (event) => {
  titlebar.setAuthMode(event.payload);
}).catch(() => {});

void listen<AppConfig>("config:updated", (event) => {
  if (pendingThemeConfig || themeSaveInFlight) {
    return;
  }
  currentConfig = event.payload;
  titlebar.setThemeMode(event.payload.appearance.theme);
}).catch(() => {});

void listen<ThemePalette>("theme:palette", (event) => {
  titlebar.setPalette(event.payload);
}).catch(() => {});

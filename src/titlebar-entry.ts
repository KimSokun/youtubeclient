import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  TITLEBAR_CSS,
  createNativeTitlebar,
  nextThemeMode,
} from "./titlebar-dom";
import type {
  AppConfig,
  OverlayPanel,
  PlaybackSnapshot,
  ThemePalette,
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

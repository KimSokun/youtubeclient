import { StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import PanelHost from "./App";
import overlayCss from "./index.css?inline";
import { PlayerBarVisualizer } from "./player-bar-visualizer";
import {
  isRepeatableShortcut,
  matchInAppShortcut,
  showShortcutHud,
} from "./shortcuts";
import { ThemeEngine } from "./theme-engine";
import {
  DEFAULT_CONFIG,
  DEFAULT_PALETTE,
  type AppConfig,
  type OverlayPanel,
  type PlaybackSnapshot,
  type ThemePalette,
} from "./types/ipc";
import { YtmPlaybackBridge } from "./ytm-bridge";

declare global {
  interface Window {
    __PULSE_YTM_MOUNTED__?: boolean;
  }
}

/**
 * YouTube Music sets `html { font-size: 10px }`, shrinking Shadow DOM `rem` units to 62.5%.
 * Converting `rem` -> `px` (1rem = 16px) ensures crisp normal desktop typography in overlays.
 */
function normalizeShadowCss(rawCss: string): string {
  return rawCss
    .replace(/:root\b/g, ":host")
    .replace(/(\d*\.?\d+)rem\b/g, (_match, value: string) => {
      const px = Number.parseFloat(value) * 16;
      return `${Number.isInteger(px) ? px : px.toFixed(2)}px`;
    });
}

function hasTauriIpc(): boolean {
  return (
    typeof (window as unknown as { __TAURI_INTERNALS__?: unknown })
      .__TAURI_INTERNALS__ !== "undefined"
  );
}

function bootstrapYtmLayer(): void {
  if (
    window.__PULSE_YTM_MOUNTED__ ||
    !document.documentElement ||
    window.location.hostname !== "music.youtube.com"
  ) {
    return;
  }
  window.__PULSE_YTM_MOUNTED__ = true;

  const bridge = new YtmPlaybackBridge();
  const themeEngine = new ThemeEngine();
  const getLivePositionMs = () => bridge.getLivePositionMs();
  const playerBarVis = new PlayerBarVisualizer(getLivePositionMs);

  let currentConfig: AppConfig = DEFAULT_CONFIG;
  let currentPalette: ThemePalette = DEFAULT_PALETTE;
  let currentCustomBg: string | null = null;
  let currentPlayback: PlaybackSnapshot = bridge.getSnapshot();
  let activePanel: OverlayPanel = "none";
  let saveStatus: "idle" | "saving" | "saved" | "error" = "idle";
  let saveError: string | null = null;

  // Serialized single-flight persistence queue (prevents slider races and stale overwrite snap-backs)
  let pendingConfigToSave: AppConfig | null = null;
  let saveInFlight = false;
  let saveDebounceTimer: number | null = null;
  let savedBadgeTimer: number | null = null;
  let hasLocalUnsavedEdits = false;
  let retryCount = 0;

  const sanitizeConfigForIpc = (cfg: AppConfig): AppConfig => ({
    general: {
      launch_on_startup: Boolean(cfg.general.launch_on_startup),
      start_minimized_to_tray: Boolean(cfg.general.start_minimized_to_tray),
      close_to_tray: Boolean(cfg.general.close_to_tray),
      audio_output_device_id: String(cfg.general.audio_output_device_id || "default"),
    },
    appearance: {
      ...cfg.appearance,
      player_bar_visualizer: Boolean(cfg.appearance.player_bar_visualizer),
      beat_pulse: Boolean(cfg.appearance.beat_pulse),
      blur_intensity: Math.max(0, Math.min(100, Math.round(Number(cfg.appearance.blur_intensity) || 0))),
      bg_brightness: Math.max(20, Math.min(100, Math.round(Number(cfg.appearance.bg_brightness) || 85))),
      custom_bg_enabled: Boolean(cfg.appearance.custom_bg_enabled),
      custom_bg_blur: Math.max(0, Math.min(80, Math.round(Number(cfg.appearance.custom_bg_blur) || 0))),
      custom_bg_opacity: Math.max(15, Math.min(100, Math.round(Number(cfg.appearance.custom_bg_opacity) || 85))),
      custom_bg_on_lyrics: Boolean(cfg.appearance.custom_bg_on_lyrics),
      custom_css: String(cfg.appearance.custom_css ?? ""),
    },
    lyrics: {
      ...cfg.lyrics,
      font_size: Math.max(16, Math.min(60, Math.round(Number(cfg.lyrics.font_size) || 28))),
      blur_inactive_lines: Boolean(cfg.lyrics.blur_inactive_lines),
      translation_enabled: Boolean(cfg.lyrics.translation_enabled),
      target_language: String(cfg.lyrics.target_language || "en"),
    },
    shortcuts: {
      ...DEFAULT_CONFIG.shortcuts,
      ...cfg.shortcuts,
    },
  });

  let shadowRoot: ShadowRoot | null = null;
  let panelMount: HTMLDivElement | null = null;
  let reactRoot: Root | null = null;

  const ensureShadowMount = (): HTMLDivElement => {
    if (!shadowRoot) {
      const propertyRules = overlayCss.match(/@property\s+[^{]+\{[^}]*\}/g);
      if (propertyRules && propertyRules.length > 0) {
        const propStyle = document.createElement("style");
        propStyle.id = "pulse-ytm-tw-properties";
        propStyle.textContent = propertyRules.join("\n");
        (document.head ?? document.documentElement).appendChild(propStyle);
      }

      const host = document.createElement("div");
      host.id = "pulse-ytm-overlay-host";
      host.style.position = "fixed";
      host.style.inset = "0";
      host.style.zIndex = "2147483640";
      host.style.pointerEvents = "none";
      host.style.fontSize = "16px";
      document.documentElement.appendChild(host);

      shadowRoot = host.attachShadow({ mode: "open" });
      const twStyle = document.createElement("style");
      twStyle.textContent = normalizeShadowCss(overlayCss);
      shadowRoot.appendChild(twStyle);
    }

    if (!panelMount) {
      panelMount = document.createElement("div");
      panelMount.style.pointerEvents = "none";
      shadowRoot.appendChild(panelMount);
    }
    return panelMount;
  };

  const syncVisualLayers = () => {
    themeEngine.apply(
      currentConfig.appearance,
      currentPalette,
      currentCustomBg,
      currentPlayback.cover_url,
    );
    playerBarVis.update(
      currentConfig.appearance,
      currentPalette,
      currentPlayback,
      activePanel,
    );
  };

  const applyThemeNow = syncVisualLayers;

  const flushConfigSave = () => {
    if (saveDebounceTimer !== null) {
      window.clearTimeout(saveDebounceTimer);
      saveDebounceTimer = null;
    }
    if (!hasTauriIpc() || saveInFlight || !pendingConfigToSave) {
      return;
    }

    const payload = sanitizeConfigForIpc(pendingConfigToSave);
    pendingConfigToSave = null;
    saveInFlight = true;
    saveStatus = "saving";
    saveError = null;
    if (activePanel !== "none") renderOverlay();

    void invoke<AppConfig>("save_config", { config: payload })
      .then((saved) => {
        saveInFlight = false;
        retryCount = 0;
        if (pendingConfigToSave) {
          // A newer edit arrived while saving; flush it immediately without reverting UI
          flushConfigSave();
          return;
        }
        hasLocalUnsavedEdits = false;
        currentConfig = saved;
        saveStatus = "saved";
        saveError = null;
        if (savedBadgeTimer !== null) {
          window.clearTimeout(savedBadgeTimer);
        }
        savedBadgeTimer = window.setTimeout(() => {
          if (saveStatus === "saved") {
            saveStatus = "idle";
            if (activePanel !== "none") renderOverlay();
          }
        }, 2200);
        applyThemeNow();
        if (activePanel !== "none") renderOverlay();
      })
      .catch((err) => {
        saveInFlight = false;
        const detail =
          typeof err === "string"
            ? err
            : err instanceof Error
              ? err.message
              : String(err);
        console.error("[K2YouTube Music] Failed to save config:", detail);

        // Auto-retry once on transient IPC / filesystem hiccups before surfacing error
        if (!pendingConfigToSave && retryCount < 1) {
          retryCount += 1;
          pendingConfigToSave = payload;
          window.setTimeout(() => {
            flushConfigSave();
          }, 350);
          return;
        }

        retryCount = 0;
        saveStatus = "error";
        saveError = detail;
        if (activePanel !== "none") renderOverlay();
        if (pendingConfigToSave) {
          flushConfigSave();
        }
      });
  };

  const handleRetrySave = () => {
    retryCount = 0;
    pendingConfigToSave = currentConfig;
    flushConfigSave();
  };

  const scheduleConfigSave = (next: AppConfig) => {
    pendingConfigToSave = next;
    hasLocalUnsavedEdits = true;
    saveStatus = "saving";
    if (saveDebounceTimer !== null) {
      window.clearTimeout(saveDebounceTimer);
    }
    saveDebounceTimer = window.setTimeout(() => {
      saveDebounceTimer = null;
      flushConfigSave();
    }, 120);
  };

  const handlePanelChange = (next: OverlayPanel) => {
    if (next === "none") {
      flushConfigSave();
    }
    activePanel = next;
    if (next === "lyrics_full" || next === "lyrics_split") {
      currentPlayback = bridge.refreshNow();
    }
    syncVisualLayers();
    renderOverlay();
    if (hasTauriIpc()) {
      void invoke("set_overlay_panel", { panel: next }).catch(() => {});
    }
  };

  const handleConfigChange = (next: AppConfig) => {
    const prevAudioId = currentConfig.general.audio_output_device_id;
    currentConfig = next;
    if (next.general.audio_output_device_id !== prevAudioId) {
      bridge.setPreferredAudioOutput(next.general.audio_output_device_id);
    }
    applyThemeNow();
    scheduleConfigSave(next);
    renderOverlay();
  };

  const handleCustomBgChange = (url: string | null) => {
    currentCustomBg = url;
    applyThemeNow();
    renderOverlay();
  };

  const renderOverlay = () => {
    if (activePanel === "none") {
      if (reactRoot) {
        reactRoot.unmount();
        reactRoot = null;
      }
      if (panelMount) {
        panelMount.remove();
        panelMount = null;
      }
      return;
    }

    const container = ensureShadowMount();
    if (!reactRoot) {
      reactRoot = createRoot(container);
    }

    reactRoot.render(
      <StrictMode>
        <PanelHost
          activePanel={activePanel}
          playback={currentPlayback}
          getLivePositionMs={getLivePositionMs}
          config={currentConfig}
          palette={currentPalette}
          customBgUrl={currentCustomBg}
          saveStatus={saveStatus}
          saveError={saveError}
          onRetrySave={handleRetrySave}
          onConfigChange={handleConfigChange}
          onCustomBgChange={handleCustomBgChange}
          onPanelChange={handlePanelChange}
        />
      </StrictMode>,
    );
  };

  const handleAppShortcut = (e: KeyboardEvent) => {
    const action = matchInAppShortcut(e, currentConfig.shortcuts);
    if (!action) return;

    // Intercept in capture phase so Space never scrolls the page, triggers focused buttons,
    // or double-toggles YouTube Music's own keydown handler.
    e.preventDefault();
    e.stopImmediatePropagation();

    if (e.repeat && !isRepeatableShortcut(action)) {
      return;
    }

    const video = document.querySelector<HTMLVideoElement>("video");

    switch (action) {
      case "app_play_pause": {
        const wasPlaying = video
          ? !video.paused && !video.ended
          : currentPlayback.is_playing;
        if (hasTauriIpc()) {
          void invoke("control_playback", {
            command: { action: "play_pause" },
          }).catch(() => {});
        } else if (video) {
          if (video.paused) void video.play();
          else video.pause();
        }
        showShortcutHud(wasPlaying ? "⏸ Paused" : "▶ Playing");
        break;
      }
      case "app_next_track":
        if (hasTauriIpc()) {
          void invoke("control_playback", {
            command: { action: "next" },
          }).catch(() => {});
        }
        showShortcutHud("⏭ Next Track");
        break;
      case "app_previous_track":
        if (hasTauriIpc()) {
          void invoke("control_playback", {
            command: { action: "previous" },
          }).catch(() => {});
        }
        showShortcutHud("⏮ Previous Track");
        break;
      case "app_seek_forward":
        if (hasTauriIpc()) {
          void invoke("control_playback", {
            command: { action: "seek_relative_ms", value: 5000 },
          }).catch(() => {});
        } else if (video && Number.isFinite(video.duration)) {
          video.currentTime = Math.min(video.duration, video.currentTime + 5);
        }
        showShortcutHud("⏩ +5s");
        break;
      case "app_seek_backward":
        if (hasTauriIpc()) {
          void invoke("control_playback", {
            command: { action: "seek_relative_ms", value: -5000 },
          }).catch(() => {});
        } else if (video) {
          video.currentTime = Math.max(0, video.currentTime - 5);
        }
        showShortcutHud("⏪ -5s");
        break;
      case "app_volume_up": {
        const base = video
          ? video.muted
            ? 0
            : video.volume
          : currentPlayback.volume;
        const nextVol = Math.min(1, Math.round((base + 0.05) * 100) / 100);
        if (hasTauriIpc()) {
          void invoke("control_playback", {
            command: { action: "set_volume", value: nextVol },
          }).catch(() => {});
        } else if (video) {
          video.muted = false;
          video.volume = nextVol;
        }
        showShortcutHud(`🔊 Volume ${Math.round(nextVol * 100)}%`);
        break;
      }
      case "app_volume_down": {
        const base = video
          ? video.muted
            ? 0
            : video.volume
          : currentPlayback.volume;
        const nextVol = Math.max(0, Math.round((base - 0.05) * 100) / 100);
        if (hasTauriIpc()) {
          void invoke("control_playback", {
            command: { action: "set_volume", value: nextVol },
          }).catch(() => {});
        } else if (video) {
          video.muted = nextVol <= 0.001;
          video.volume = nextVol;
        }
        showShortcutHud(
          nextVol <= 0.001
            ? "🔇 Muted"
            : `🔉 Volume ${Math.round(nextVol * 100)}%`,
        );
        break;
      }
      case "app_toggle_mute": {
        const willMute = video
          ? !video.muted && video.volume > 0
          : currentPlayback.volume > 0;
        if (hasTauriIpc()) {
          void invoke("control_playback", {
            command: { action: "toggle_mute" },
          }).catch(() => {});
        } else if (video) {
          video.muted = !video.muted;
        }
        showShortcutHud(willMute ? "🔇 Muted" : "🔊 Unmuted");
        break;
      }
      case "app_toggle_lyrics": {
        const next: OverlayPanel =
          activePanel === "lyrics_full" || activePanel === "lyrics_split"
            ? "none"
            : "lyrics_full";
        handlePanelChange(next);
        break;
      }
      case "app_open_settings": {
        const next: OverlayPanel =
          activePanel === "settings" ? "none" : "settings";
        handlePanelChange(next);
        break;
      }
    }
  };

  window.addEventListener("keydown", handleAppShortcut, true);
  window.addEventListener("pagehide", flushConfigSave);
  window.addEventListener("beforeunload", flushConfigSave);

  applyThemeNow();
  bridge.start(() => {
    handlePanelChange("devices");
  });

  let lastAppliedCover: string | null = null;
  let lastVisPlaying = false;
  let lastVisTitle = "";
  let lastVisVolume = 1;
  bridge.subscribe((snap) => {
    currentPlayback = snap;
    if (snap.cover_url !== lastAppliedCover) {
      lastAppliedCover = snap.cover_url;
      lastVisPlaying = snap.is_playing;
      lastVisTitle = snap.title;
      lastVisVolume = snap.volume;
      applyThemeNow();
    } else if (
      snap.is_playing !== lastVisPlaying ||
      snap.title !== lastVisTitle ||
      Math.abs(snap.volume - lastVisVolume) >= 0.02
    ) {
      lastVisPlaying = snap.is_playing;
      lastVisTitle = snap.title;
      lastVisVolume = snap.volume;
      playerBarVis.update(
        currentConfig.appearance,
        currentPalette,
        currentPlayback,
        activePanel,
      );
    }
    // Only Lyrics panels consume live playback snapshots (skip re-rendering Settings/Devices at 1 Hz)
    if (activePanel === "lyrics_full" || activePanel === "lyrics_split") {
      renderOverlay();
    }
  });

  if (hasTauriIpc()) {
    void invoke<AppConfig>("get_config")
      .then((cfg) => {
        if (!hasLocalUnsavedEdits) {
          currentConfig = cfg;
          bridge.setPreferredAudioOutput(cfg.general.audio_output_device_id);
          applyThemeNow();
          if (activePanel !== "none") renderOverlay();
        }
      })
      .catch(() => {});

    void invoke<ThemePalette>("get_theme_palette")
      .then((pal) => {
        currentPalette = pal;
        applyThemeNow();
        if (activePanel !== "none") renderOverlay();
      })
      .catch(() => {});

    void invoke<string | null>("get_custom_background")
      .then((bg) => {
        currentCustomBg = bg;
        applyThemeNow();
        if (activePanel !== "none") renderOverlay();
      })
      .catch(() => {});

    void listen<OverlayPanel>("shell:panel", (event) => {
      if (event.payload === "none") {
        flushConfigSave();
      }
      activePanel = event.payload;
      if (activePanel === "lyrics_full" || activePanel === "lyrics_split") {
        currentPlayback = bridge.refreshNow();
      }
      syncVisualLayers();
      renderOverlay();
    }).catch(() => {});

    void listen<AppConfig>("config:updated", (event) => {
      // Never let a remote event overwrite active unsaved local slider/setting edits
      if (pendingConfigToSave || saveInFlight) {
        return;
      }
      const prevAudioId = currentConfig.general.audio_output_device_id;
      currentConfig = event.payload;
      if (event.payload.general.audio_output_device_id !== prevAudioId) {
        bridge.setPreferredAudioOutput(
          event.payload.general.audio_output_device_id,
        );
      }
      applyThemeNow();
      if (activePanel !== "none") renderOverlay();
    }).catch(() => {});

    void listen<ThemePalette>("theme:palette", (event) => {
      currentPalette = event.payload;
      applyThemeNow();
      if (activePanel !== "none") renderOverlay();
    }).catch(() => {});

    void listen<string | null>("theme:custom_bg", (event) => {
      currentCustomBg = event.payload;
      applyThemeNow();
      if (activePanel !== "none") renderOverlay();
    }).catch(() => {});
  }
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", bootstrapYtmLayer, {
    once: true,
  });
} else {
  bootstrapYtmLayer();
}

import { StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import PanelHost from "./App";
import overlayCss from "./index.css?inline";
import { PlayerBarVisualizer } from "./player-bar-visualizer";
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

  // Serialized single-flight persistence queue (prevents slider races and stale overwrite snap-backs)
  let pendingConfigToSave: AppConfig | null = null;
  let saveInFlight = false;
  let saveDebounceTimer: number | null = null;
  let savedBadgeTimer: number | null = null;
  let hasLocalUnsavedEdits = false;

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
      host.style.zIndex = "2147483647";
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

    const payload = pendingConfigToSave;
    pendingConfigToSave = null;
    saveInFlight = true;
    saveStatus = "saving";
    if (activePanel !== "none") renderOverlay();

    void invoke<AppConfig>("save_config", { config: payload })
      .then((saved) => {
        saveInFlight = false;
        if (pendingConfigToSave) {
          // A newer edit arrived while saving; flush it immediately without reverting UI
          flushConfigSave();
          return;
        }
        hasLocalUnsavedEdits = false;
        currentConfig = saved;
        saveStatus = "saved";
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
        console.error("[K2YouTube Music] Failed to save config:", err);
        saveStatus = "error";
        if (activePanel !== "none") renderOverlay();
        if (pendingConfigToSave) {
          flushConfigSave();
        }
      });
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
          onConfigChange={handleConfigChange}
          onCustomBgChange={handleCustomBgChange}
          onPanelChange={handlePanelChange}
        />
      </StrictMode>,
    );
  };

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

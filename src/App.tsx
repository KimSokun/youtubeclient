import { DeviceConnectModal } from "./components/DeviceConnectModal";
import { LyricsOverlay } from "./components/LyricsOverlay";
import { SettingsModal } from "./components/SettingsModal";
import type {
  AppConfig,
  OverlayPanel,
  PlaybackSnapshot,
  ThemePalette,
} from "./types/ipc";

interface PanelHostProps {
  activePanel: OverlayPanel;
  playback: PlaybackSnapshot;
  getLivePositionMs: () => number;
  config: AppConfig;
  palette: ThemePalette;
  customBgUrl: string | null;
  saveStatus: "idle" | "saving" | "saved" | "error";
  saveError: string | null;
  onRetrySave: () => void;
  onConfigChange: (next: AppConfig) => void;
  onCustomBgChange: (url: string | null) => void;
  onPanelChange: (next: OverlayPanel) => void;
}

export function PanelHost({
  activePanel,
  playback,
  getLivePositionMs,
  config,
  palette,
  customBgUrl,
  saveStatus,
  saveError,
  onRetrySave,
  onConfigChange,
  onCustomBgChange,
  onPanelChange,
}: PanelHostProps) {
  if (activePanel === "lyrics_full" || activePanel === "lyrics_split") {
    return (
      <LyricsOverlay
        mode={activePanel}
        playback={playback}
        getLivePositionMs={getLivePositionMs}
        config={config}
        palette={palette}
        customBgUrl={customBgUrl}
        onConfigChange={onConfigChange}
        onModeChange={onPanelChange}
      />
    );
  }

  if (activePanel === "settings") {
    return (
      <SettingsModal
        config={config}
        palette={palette}
        customBgUrl={customBgUrl}
        saveStatus={saveStatus}
        saveError={saveError}
        onRetrySave={onRetrySave}
        onConfigChange={onConfigChange}
        onCustomBgChange={onCustomBgChange}
        onOpenDevices={() => onPanelChange("devices")}
        onClose={() => onPanelChange("none")}
      />
    );
  }

  if (activePanel === "devices") {
    return (
      <DeviceConnectModal
        config={config}
        accentColor={palette.accent_color}
        onConfigChange={onConfigChange}
        onClose={() => onPanelChange("none")}
      />
    );
  }

  return null;
}

export default PanelHost;

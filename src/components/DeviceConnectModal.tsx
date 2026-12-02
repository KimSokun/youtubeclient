import { useEffect, useRef, useState } from "react";
import {
  Cast,
  Check,
  ExternalLink,
  Headphones,
  RefreshCw,
  Speaker,
  Tv,
  X,
} from "lucide-react";
import type { AppConfig, AudioOutputDevice } from "../types/ipc";
import { applyAudioOutputDevice, listAudioOutputDevices } from "../ytm-bridge";

interface DeviceConnectModalProps {
  config: AppConfig;
  onConfigChange: (next: AppConfig) => void;
  onClose: () => void;
}

export function DeviceConnectModal({
  config,
  onConfigChange,
  onClose,
}: DeviceConnectModalProps) {
  const [devices, setDevices] = useState<AudioOutputDevice[]>([]);
  const [loading, setLoading] = useState(true);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const loadDevices = async () => {
    setLoading(true);
    const list = await listAudioOutputDevices();
    setDevices(list);
    setLoading(false);
  };

  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    void loadDevices();

    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onCloseRef.current();
    };
    const onDeviceChange = () => {
      void loadDevices();
    };
    window.addEventListener("keydown", onKey);
    navigator.mediaDevices?.addEventListener?.("devicechange", onDeviceChange);
    return () => {
      window.removeEventListener("keydown", onKey);
      navigator.mediaDevices?.removeEventListener?.(
        "devicechange",
        onDeviceChange,
      );
    };
  }, []);

  const handleSelectDevice = async (device: AudioOutputDevice) => {
    const ok = await applyAudioOutputDevice(device.deviceId);
    onConfigChange({
      ...config,
      general: {
        ...config.general,
        audio_output_device_id: device.deviceId,
      },
    });
    setStatusMsg(
      ok
        ? `Switched audio output to ${device.label}`
        : `Saved ${device.label} (will apply when playback starts)`,
    );
  };

  const openTvPairing = () => {
    onClose();
    window.location.href = "https://www.youtube.com/pair";
  };

  return (
    <div
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="pointer-events-auto fixed inset-0 z-50 flex items-center justify-center bg-black/48 backdrop-blur-2xl p-6 select-none"
    >
      <div className="w-[min(520px,92vw)] overflow-hidden rounded-2xl border border-white/15 bg-zinc-950/78 backdrop-blur-2xl text-zinc-100 shadow-[0_32px_90px_rgba(0,0,0,0.65)]">
        <header className="flex items-center justify-between border-b border-white/10 px-5 py-4">
          <div className="flex items-center gap-2.5">
            <Cast className="h-4 w-4 text-rose-400" />
            <h2 className="text-base font-semibold text-white">
              Connect to a Device
            </h2>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => void loadDevices()}
              title="Refresh Audio Devices"
              className="flex h-8 w-8 items-center justify-center rounded-lg bg-white/8 text-zinc-300 hover:bg-white/15 hover:text-white transition-colors cursor-pointer"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`}
              />
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="flex h-8 w-8 items-center justify-center rounded-lg bg-white/8 text-zinc-300 hover:bg-white/15 hover:text-white transition-colors cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </header>

        <div className="p-5 space-y-5 max-h-[75vh] overflow-y-auto pulse-settings-scroll">
          {/* Audio Output Switcher (Bluetooth, Headphones, Speakers, HDMI) */}
          <div>
            <div className="text-xs font-semibold uppercase tracking-wider text-zinc-400 mb-2.5">
              Audio Output Devices (Speakers / Bluetooth / Headphones)
            </div>
            <div className="space-y-2">
              {devices.map((dev) => {
                const selected =
                  (config.general.audio_output_device_id || "default") ===
                  dev.deviceId;
                const isHeadphone = /headphone|airpod|bud|bluetooth|ear/i.test(
                  dev.label,
                );
                return (
                  <button
                    key={dev.deviceId}
                    type="button"
                    onClick={() => void handleSelectDevice(dev)}
                    className={`w-full flex items-center justify-between gap-3 rounded-xl border px-3.5 py-3 text-left transition-colors cursor-pointer ${
                      selected
                        ? "border-rose-400/50 bg-rose-500/15 text-white"
                        : "border-white/8 bg-white/[0.04] text-zinc-200 hover:bg-white/[0.08]"
                    }`}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      {isHeadphone ? (
                        <Headphones className="h-4 w-4 shrink-0 text-rose-300" />
                      ) : (
                        <Speaker className="h-4 w-4 shrink-0 text-zinc-300" />
                      )}
                      <span className="truncate text-sm font-medium">
                        {dev.label}
                      </span>
                    </div>
                    {selected ? (
                      <Check className="h-4 w-4 shrink-0 text-rose-400" />
                    ) : null}
                  </button>
                );
              })}
            </div>
            {statusMsg ? (
              <p className="mt-2.5 text-xs text-emerald-300">{statusMsg}</p>
            ) : null}
          </div>

          {/* TV / Smart Speaker Link with TV Code */}
          <div className="rounded-xl border border-white/10 bg-white/[0.04] p-4">
            <div className="flex items-start gap-3">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-white/10 text-sky-300">
                <Tv className="h-4 w-4" />
              </div>
              <div className="flex-1 min-w-0">
                <div className="text-sm font-semibold text-white">
                  Link with Smart TV / Console Code
                </div>
                <p className="mt-1 text-xs text-zinc-400 leading-relaxed">
                  Open YouTube on your Smart TV, go to{" "}
                  <strong className="text-zinc-200">
                    Settings → Link with TV code
                  </strong>
                  , then pair directly inside K2YouTube Music.
                </p>
                <button
                  type="button"
                  onClick={openTvPairing}
                  className="mt-3 inline-flex items-center gap-1.5 rounded-lg bg-white/12 px-3.5 py-2 text-xs font-semibold text-white hover:bg-white/20 transition-colors cursor-pointer"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  <span>Open TV Code Pairing</span>
                </button>
              </div>
            </div>
          </div>
          <div className="pt-1 text-center text-[11px] text-white/40">
            K2YouTube Music • Developed by Kun
          </div>
        </div>
      </div>
    </div>
  );
}

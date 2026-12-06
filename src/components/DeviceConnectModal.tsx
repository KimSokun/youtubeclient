import { useCallback, useEffect, useRef, useState } from "react";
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
import { useDialogA11y } from "../hooks/useDialogA11y";
import type { AppConfig, AudioOutputDevice } from "../types/ipc";
import { applyAudioOutputDevice, listAudioOutputDevices } from "../ytm-bridge";

interface DeviceConnectModalProps {
  config: AppConfig;
  accentColor: string;
  onConfigChange: (next: AppConfig) => void;
  onClose: () => void;
}

export function DeviceConnectModal({
  config,
  accentColor,
  onConfigChange,
  onClose,
}: DeviceConnectModalProps) {
  const [devices, setDevices] = useState<AudioOutputDevice[]>([]);
  const [loading, setLoading] = useState(true);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);

  const stableOnClose = useCallback(() => onClose(), [onClose]);
  useDialogA11y(dialogRef, stableOnClose);

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadDevices = useCallback(async () => {
    setLoading(true);
    const list = await listAudioOutputDevices();
    if (!mountedRef.current) return;
    setDevices(list);
    setLoading(false);
  }, []);

  useEffect(() => {
    void loadDevices();
    const onDeviceChange = () => {
      void loadDevices();
    };
    navigator.mediaDevices?.addEventListener?.("devicechange", onDeviceChange);
    return () => {
      navigator.mediaDevices?.removeEventListener?.(
        "devicechange",
        onDeviceChange,
      );
    };
  }, [loadDevices]);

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
      className="pointer-events-auto fixed inset-0 z-50 flex items-center justify-center bg-black/52 backdrop-blur-2xl p-4 sm:p-6 select-none k2-glass-surface"
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="k2-devices-title"
        tabIndex={-1}
        className="k2-glass-surface w-[min(520px,94vw)] overflow-hidden rounded-2xl border border-white/15 bg-zinc-950/84 backdrop-blur-2xl text-zinc-100 shadow-[0_32px_90px_rgba(0,0,0,0.65)]"
      >
        <header className="flex items-center justify-between border-b border-white/10 px-5 py-4">
          <div className="flex items-center gap-2.5">
            <Cast
              className="h-4 w-4 shrink-0"
              style={{ color: accentColor }}
              aria-hidden="true"
            />
            <h1
              id="k2-devices-title"
              className="text-base font-semibold text-white"
            >
              Connect to a Device
            </h1>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => void loadDevices()}
              title="Refresh Audio Devices"
              aria-label="Refresh Audio Devices"
              className="flex h-8 w-8 items-center justify-center rounded-lg bg-white/8 text-zinc-200 hover:bg-white/15 hover:text-white active:scale-95 transition-all cursor-pointer"
            >
              <RefreshCw
                aria-hidden="true"
                className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`}
              />
            </button>
            <button
              type="button"
              onClick={onClose}
              title="Close (Esc)"
              aria-label="Close Connect to a Device"
              className="flex h-8 w-8 items-center justify-center rounded-lg bg-white/8 text-zinc-200 hover:bg-white/15 hover:text-white active:scale-95 transition-all cursor-pointer"
            >
              <X aria-hidden="true" className="h-4 w-4" />
            </button>
          </div>
        </header>

        <div className="p-5 space-y-5 max-h-[75vh] overflow-y-auto pulse-settings-scroll">
          {/* Audio Output Switcher (Bluetooth, Headphones, Speakers, HDMI) */}
          <section aria-labelledby="k2-audio-devices-heading">
            <h2
              id="k2-audio-devices-heading"
              className="text-xs font-semibold uppercase tracking-wider text-zinc-300 mb-2.5"
            >
              Audio Output Devices (Speakers / Bluetooth / Headphones)
            </h2>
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
                    aria-pressed={selected}
                    onClick={() => void handleSelectDevice(dev)}
                    style={
                      selected
                        ? {
                            borderColor: accentColor,
                            backgroundColor: "rgba(255, 255, 255, 0.14)",
                          }
                        : undefined
                    }
                    className={`w-full flex items-center justify-between gap-3 rounded-xl border px-3.5 py-3 text-left active:scale-[0.99] transition-all cursor-pointer ${
                      selected
                        ? "text-white shadow-sm"
                        : "border-white/10 bg-white/[0.04] text-zinc-100 hover:bg-white/[0.09]"
                    }`}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      {isHeadphone ? (
                        <Headphones
                          aria-hidden="true"
                          className="h-4 w-4 shrink-0"
                          style={{ color: selected ? accentColor : "#d4d4d8" }}
                        />
                      ) : (
                        <Speaker
                          aria-hidden="true"
                          className="h-4 w-4 shrink-0"
                          style={{ color: selected ? accentColor : "#d4d4d8" }}
                        />
                      )}
                      <span className="truncate text-sm font-medium">
                        {dev.label}
                      </span>
                    </div>
                    {selected ? (
                      <Check
                        aria-hidden="true"
                        className="h-4 w-4 shrink-0"
                        style={{ color: accentColor }}
                      />
                    ) : null}
                  </button>
                );
              })}
            </div>
            {statusMsg ? (
              <p
                role="status"
                aria-live="polite"
                className="mt-2.5 text-xs text-emerald-300"
              >
                {statusMsg}
              </p>
            ) : null}
          </section>

          {/* TV / Smart Speaker Link with TV Code */}
          <section
            aria-labelledby="k2-tv-pairing-heading"
            className="rounded-xl border border-white/10 bg-white/[0.04] p-4"
          >
            <div className="flex items-start gap-3">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-white/10 text-sky-300">
                <Tv aria-hidden="true" className="h-4 w-4" />
              </div>
              <div className="flex-1 min-w-0">
                <h2
                  id="k2-tv-pairing-heading"
                  className="text-sm font-semibold text-white"
                >
                  Link with Smart TV / Console Code
                </h2>
                <p className="mt-1 text-xs text-zinc-300 leading-relaxed max-w-prose">
                  Open YouTube on your Smart TV, go to{" "}
                  <strong className="text-white">
                    Settings → Link with TV code
                  </strong>
                  , then pair directly inside K2YouTube Music.
                </p>
                <button
                  type="button"
                  onClick={openTvPairing}
                  className="mt-3 inline-flex items-center gap-1.5 rounded-lg bg-white/12 px-3.5 py-2 text-xs font-semibold text-white hover:bg-white/20 active:scale-[0.98] transition-all cursor-pointer"
                >
                  <ExternalLink aria-hidden="true" className="h-3.5 w-3.5" />
                  <span>Open TV Code Pairing…</span>
                </button>
              </div>
            </div>
          </section>

          <footer className="pt-1 text-center text-xs text-white/65">
            K2YouTube Music • Developed by Kun
          </footer>
        </div>
      </div>
    </div>
  );
}

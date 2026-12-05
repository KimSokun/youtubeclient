import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type {
  AppConfig,
  OverlayPanel,
  PlaybackSnapshot,
  ThemeMode,
  ThemePalette,
} from "./types/ipc";

const SVG_NS = "http://www.w3.org/2000/svg";

function svgIcon(paths: string[], size = 14, strokeWidth = 1.8): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", String(strokeWidth));
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.style.pointerEvents = "none";
  for (const d of paths) {
    const p = document.createElementNS(SVG_NS, "path");
    p.setAttribute("d", d);
    svg.appendChild(p);
  }
  return svg;
}

const ICONS = {
  disc: [
    "M12 2a10 10 0 1 0 10 10A10 10 0 0 0 12 2Z",
    "M12 9a3 3 0 1 0 3 3 3 3 0 0 0-3-3Z",
  ],
  back: ["M15 18l-6-6 6-6"],
  forward: ["M9 18l6-6-6-6"],
  reload: ["M21 12a9 9 0 1 1-2.64-6.36", "M21 3v6h-6"],
  cast: [
    "M2 8V6a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-6",
    "M2 12a9 9 0 0 1 8 8",
    "M2 16a5 5 0 0 1 4 4",
    "M2 20h.01",
  ],
  theme: [
    "M12 2a10 10 0 0 0 0 20 2 2 0 0 0 2-2v-.5a1.5 1.5 0 0 1 1.5-1.5H18a4 4 0 0 0 4-4c0-6.63-4.48-12-10-12Z",
  ],
  lyrics: [
    "M21 15V6",
    "M18.5 18a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z",
    "M12 12H3",
    "M16 6H3",
    "M12 18H3",
  ],
  settings: [
    "M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2Z",
    "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z",
  ],
  minimize: ["M5 12h14"],
  maximize: ["M4.5 4.5h15v15h-15z"],
  restore: ["M8.5 4.5h11v11", "M4.5 8.5h11v11h-11z"],
  close: ["M18 6 6 18", "M6 6l12 12"],
};

const THEME_META: Record<
  ThemeMode,
  { label: string; bg: string; accent: string; glow: string }
> = {
  dynamic_background: {
    label: "Dynamic",
    bg: "rgba(18, 16, 24, 0.86)",
    accent: "#f43f5e",
    glow: "rgba(244, 63, 94, 0.28)",
  },
  glassy_blur: {
    label: "Glassy",
    bg: "rgba(12, 12, 18, 0.54)",
    accent: "#a78bfa",
    glow: "rgba(167, 139, 250, 0.26)",
  },
  fluent: {
    label: "Fluent",
    bg: "rgba(32, 32, 36, 0.92)",
    accent: "#60a5fa",
    glow: "rgba(96, 165, 250, 0.26)",
  },
  apple_music: {
    label: "Apple",
    bg: "rgba(26, 16, 20, 0.88)",
    accent: "#fa233b",
    glow: "rgba(250, 35, 59, 0.3)",
  },
  oled_dark: {
    label: "OLED",
    bg: "#000000",
    accent: "#e4e4e7",
    glow: "rgba(255, 255, 255, 0.16)",
  },
  nord_frost: {
    label: "Nord",
    bg: "rgba(42, 48, 60, 0.92)",
    accent: "#88c0d0",
    glow: "rgba(136, 192, 208, 0.28)",
  },
  cyber_neon: {
    label: "Cyber",
    bg: "rgba(15, 10, 32, 0.9)",
    accent: "#ec4899",
    glow: "rgba(236, 72, 153, 0.32)",
  },
  sakura_lofi: {
    label: "Sakura",
    bg: "rgba(34, 22, 36, 0.9)",
    accent: "#f9a8d4",
    glow: "rgba(249, 168, 212, 0.28)",
  },
  emerald_studio: {
    label: "Emerald",
    bg: "rgba(11, 25, 21, 0.92)",
    accent: "#10b981",
    glow: "rgba(16, 185, 129, 0.28)",
  },
  sunset_vapor: {
    label: "Sunset",
    bg: "rgba(36, 17, 35, 0.9)",
    accent: "#fb923c",
    glow: "rgba(251, 146, 60, 0.28)",
  },
  midnight_ocean: {
    label: "Ocean",
    bg: "rgba(11, 22, 40, 0.92)",
    accent: "#38bdf8",
    glow: "rgba(56, 189, 248, 0.28)",
  },
  crimson_vinyl: {
    label: "Vinyl",
    bg: "rgba(29, 18, 16, 0.92)",
    accent: "#f59e0b",
    glow: "rgba(245, 158, 11, 0.28)",
  },
};

const THEME_ORDER: ThemeMode[] = [
  "dynamic_background",
  "glassy_blur",
  "fluent",
  "apple_music",
  "oled_dark",
  "nord_frost",
  "cyber_neon",
  "sakura_lofi",
  "emerald_studio",
  "sunset_vapor",
  "midnight_ocean",
  "crimson_vinyl",
];

export const TITLEBAR_CSS = `
  :root {
    --tb-bg: rgba(18, 20, 30, 0.72);
    --tb-bg2: rgba(14, 16, 24, 0.78);
    --tb-accent: #f43f5e;
    --tb-accent-glow: rgba(244, 63, 94, 0.24);
  }
  * {
    box-sizing: border-box;
  }
  @keyframes ptb-eq {
    0%, 100% { transform: scaleY(0.32); }
    50% { transform: scaleY(1); }
  }
  .ptb {
    width: 100vw;
    height: 40px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding-left: 8px;
    overflow: hidden;
    background: linear-gradient(95deg, var(--tb-bg) 0%, var(--tb-bg2) 55%, rgba(12, 13, 20, 0.82) 100%);
    border-bottom: 1px solid rgba(255, 255, 255, 0.055);
    color: #f4f4f5;
    font-size: 13px;
    font-family: "Segoe UI Variable", "Segoe UI", "Leelawadee UI", "Khmer OS System", system-ui, sans-serif;
    user-select: none;
    transition: background 650ms ease;
  }
  .ptb-nav {
    display: flex;
    align-items: center;
    gap: 2px;
    margin-right: 8px;
    flex-shrink: 0;
  }
  .ptb-nav-btn {
    width: 28px;
    height: 28px;
    border: none;
    border-radius: 7px;
    background: transparent;
    color: rgba(255, 255, 255, 0.7);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    transition: background-color 120ms ease, color 120ms ease;
  }
  .ptb-nav-btn:hover {
    background: rgba(255, 255, 255, 0.12);
    color: #fff;
  }
  .ptb-nav-btn:active {
    background: rgba(255, 255, 255, 0.18);
    transform: scale(0.95);
  }
  .ptb-nav-btn:focus-visible,
  .ptb-pill:focus-visible,
  .ptb-btn:focus-visible {
    outline: 2px solid rgba(255, 255, 255, 0.9);
    outline-offset: -2px;
    box-shadow: inset 0 0 0 3px rgba(10, 11, 16, 0.65);
  }
  .ptb-drag {
    display: flex;
    align-items: center;
    gap: 9px;
    min-width: 0;
    overflow: hidden;
    height: 100%;
    flex: 1;
    cursor: default;
  }
  .ptb-logo {
    width: 22px;
    height: 22px;
    border-radius: 6px;
    background: linear-gradient(135deg, var(--tb-accent), #be123c);
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    color: #fff;
    overflow: hidden;
    box-shadow: 0 1px 8px var(--tb-accent-glow);
  }
  .ptb-logo img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }
  .ptb-brand {
    font-size: 13px;
    font-weight: 600;
    letter-spacing: 0.015em;
    color: rgba(255, 255, 255, 0.94);
    flex-shrink: 0;
  }
  .ptb-dev {
    font-size: 11px;
    font-weight: 500;
    color: rgba(255, 255, 255, 0.68);
    letter-spacing: 0.02em;
    flex-shrink: 0;
  }
  @media (max-width: 980px) {
    .ptb-dev {
      display: none;
    }
  }
  .ptb-eq {
    display: none;
    align-items: flex-end;
    gap: 2px;
    height: 11px;
    margin-left: 4px;
    flex-shrink: 0;
  }
  .ptb-eq[data-playing="true"] {
    display: inline-flex;
  }
  .ptb-eq i {
    display: block;
    width: 2px;
    height: 100%;
    border-radius: 2px;
    background: var(--tb-accent);
    transform-origin: bottom;
    animation: ptb-eq 0.9s ease-in-out infinite;
  }
  .ptb-eq i:nth-child(2) {
    animation-delay: 0.22s;
  }
  .ptb-eq i:nth-child(3) {
    animation-delay: 0.44s;
  }
  .ptb-track {
    font-size: 12.5px;
    color: rgba(255, 255, 255, 0.76);
    padding-left: 9px;
    border-left: 1px solid rgba(255, 255, 255, 0.11);
    min-width: 0;
    flex-shrink: 1;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    max-width: 360px;
  }
  .ptb-right {
    display: flex;
    align-items: center;
    height: 100%;
    flex-shrink: 0;
  }
  .ptb-actions {
    display: flex;
    align-items: center;
    gap: 3px;
    margin-right: 6px;
  }
  .ptb-pill {
    height: 28px;
    padding: 0 9px;
    border-radius: 8px;
    border: 1px solid transparent;
    background: transparent;
    color: rgba(255, 255, 255, 0.86);
    font-size: 12px;
    font-weight: 500;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    cursor: pointer;
    transition: background-color 140ms ease, color 140ms ease, border-color 140ms ease, transform 100ms ease;
  }
  .ptb-pill:hover {
    background: rgba(255, 255, 255, 0.12);
    color: #fff;
  }
  .ptb-pill:active {
    background: rgba(255, 255, 255, 0.18);
    transform: scale(0.97);
  }
  @media (prefers-reduced-motion: reduce) {
    .ptb,
    .ptb-nav-btn,
    .ptb-pill,
    .ptb-btn {
      transition: none;
    }
    .ptb-eq i {
      animation: none;
      transform: scaleY(0.7);
    }
  }
  @media (prefers-reduced-transparency: reduce), (prefers-contrast: more) {
    .ptb {
      background: #101116;
      border-bottom-color: rgba(255, 255, 255, 0.28);
    }
    .ptb-pill[data-active="true"] {
      border-color: #ffffff;
    }
  }
  .ptb-pill[data-active="true"] {
    background: rgba(255, 255, 255, 0.15);
    border-color: rgba(255, 255, 255, 0.22);
    color: #fff;
    box-shadow: 0 0 12px var(--tb-accent-glow);
  }
  .ptb-win {
    display: flex;
    align-items: center;
    height: 100%;
  }
  .ptb-btn {
    width: 46px;
    height: 100%;
    border: none;
    background: transparent;
    color: #e4e4e7;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    transition: background-color 100ms ease, color 100ms ease;
  }
  .ptb-btn:hover {
    background: rgba(255, 255, 255, 0.1);
    color: #fff;
  }
  .ptb-btn:active {
    background: rgba(255, 255, 255, 0.16);
  }
  .ptb-btn-close:hover {
    background: #c42b1c;
    color: #fff;
  }
  .ptb-btn-close:active {
    background: #b32619;
    color: #fff;
  }
  @media (max-width: 820px) {
    .ptb-pill {
      padding: 0 8px;
    }
    .ptb-pill span {
      display: none;
    }
    .ptb-track {
      max-width: 180px;
    }
  }
`;

export interface TitlebarHandle {
  setActivePanel(panel: OverlayPanel): void;
  setPlayback(snapshot: PlaybackSnapshot | null): void;
  setAuthMode(isAuth: boolean): void;
  setThemeMode(mode: ThemeMode): void;
  setPalette(palette: ThemePalette): void;
}

function preventDragPropagation(btn: HTMLButtonElement): void {
  btn.setAttribute("data-tauri-drag-region", "false");
  btn.addEventListener("mousedown", (e) => {
    e.stopPropagation();
  });
}

async function runWindowMinimize(): Promise<void> {
  try {
    await invoke("window_minimize");
  } catch {
    try {
      await getCurrentWindow().minimize();
    } catch {
      // Ignore
    }
  }
}

async function runWindowToggleMaximize(): Promise<boolean | null> {
  try {
    return await invoke<boolean>("window_toggle_maximize");
  } catch {
    try {
      const win = getCurrentWindow();
      await win.toggleMaximize();
      return await win.isMaximized();
    } catch {
      return null;
    }
  }
}

async function runWindowClose(): Promise<void> {
  try {
    await invoke("window_close");
  } catch {
    try {
      await getCurrentWindow().close();
    } catch {
      // Ignore
    }
  }
}

export function createNativeTitlebar(
  container: HTMLElement,
  onPanelToggle: (target: "lyrics_full" | "settings" | "devices") => void,
  onCycleTheme: () => void,
): TitlebarHandle {
  const header = document.createElement("header");
  header.className = "ptb";

  const nav = document.createElement("div");
  nav.className = "ptb-nav";
  nav.setAttribute("data-tauri-drag-region", "false");

  const makeNavBtn = (label: string, icon: string[], dir: string) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "ptb-nav-btn";
    btn.title = label;
    btn.setAttribute("aria-label", label);
    btn.appendChild(svgIcon(icon, 15, 1.9));
    preventDragPropagation(btn);
    btn.addEventListener("click", () => {
      void invoke("ytm_navigate", { direction: dir }).catch(() => {});
    });
    return btn;
  };

  nav.append(
    makeNavBtn("Back", ICONS.back, "back"),
    makeNavBtn("Forward", ICONS.forward, "forward"),
    makeNavBtn("Reload", ICONS.reload, "reload"),
  );

  const dragArea = document.createElement("div");
  dragArea.className = "ptb-drag";
  dragArea.setAttribute("data-tauri-drag-region", "deep");

  const logo = document.createElement("div");
  logo.className = "ptb-logo";
  logo.appendChild(svgIcon(ICONS.disc, 14));

  const brand = document.createElement("span");
  brand.className = "ptb-brand";
  brand.textContent = "K2YouTube Music";
  brand.title = "K2YouTube Music — Developed by Kun";

  const devCredit = document.createElement("span");
  devCredit.className = "ptb-dev";
  devCredit.textContent = "by Kun";
  devCredit.title = "Developed by Kun";

  const eqIndicator = document.createElement("span");
  eqIndicator.className = "ptb-eq";
  eqIndicator.dataset.playing = "false";
  eqIndicator.append(
    document.createElement("i"),
    document.createElement("i"),
    document.createElement("i"),
  );

  const trackLabel = document.createElement("span");
  trackLabel.className = "ptb-track";
  trackLabel.textContent = "YouTube Music";

  dragArea.append(logo, brand, devCredit, eqIndicator, trackLabel);

  const right = document.createElement("div");
  right.className = "ptb-right";
  right.setAttribute("data-tauri-drag-region", "false");

  const actions = document.createElement("div");
  actions.className = "ptb-actions";

  const devicesBtn = document.createElement("button");
  devicesBtn.type = "button";
  devicesBtn.className = "ptb-pill";
  devicesBtn.title = "Connect to Device / Audio Output";
  devicesBtn.setAttribute("aria-label", "Connect to Device");
  devicesBtn.setAttribute("aria-pressed", "false");
  devicesBtn.appendChild(svgIcon(ICONS.cast, 15));
  const devicesSpan = document.createElement("span");
  devicesSpan.textContent = "Devices";
  devicesBtn.appendChild(devicesSpan);
  preventDragPropagation(devicesBtn);
  devicesBtn.addEventListener("click", () => onPanelToggle("devices"));

  const themeBtn = document.createElement("button");
  themeBtn.type = "button";
  themeBtn.className = "ptb-pill";
  themeBtn.title = "Cycle Theme";
  themeBtn.setAttribute("aria-label", "Cycle Theme");
  themeBtn.appendChild(svgIcon(ICONS.theme, 15));
  const themeSpan = document.createElement("span");
  themeSpan.textContent = "Dynamic";
  themeBtn.appendChild(themeSpan);
  preventDragPropagation(themeBtn);
  themeBtn.addEventListener("click", onCycleTheme);

  const lyricsBtn = document.createElement("button");
  lyricsBtn.type = "button";
  lyricsBtn.className = "ptb-pill";
  lyricsBtn.title = "Synced Lyrics (Ctrl+Shift+L)";
  lyricsBtn.setAttribute("aria-label", "Toggle Synced Lyrics");
  lyricsBtn.setAttribute("aria-pressed", "false");
  lyricsBtn.appendChild(svgIcon(ICONS.lyrics, 15));
  const lyricsSpan = document.createElement("span");
  lyricsSpan.textContent = "Lyrics";
  lyricsBtn.appendChild(lyricsSpan);
  preventDragPropagation(lyricsBtn);
  lyricsBtn.addEventListener("click", () => onPanelToggle("lyrics_full"));

  const settingsBtn = document.createElement("button");
  settingsBtn.type = "button";
  settingsBtn.className = "ptb-pill";
  settingsBtn.title = "Settings (Ctrl+,)";
  settingsBtn.setAttribute("aria-label", "Open Settings");
  settingsBtn.setAttribute("aria-pressed", "false");
  settingsBtn.appendChild(svgIcon(ICONS.settings, 15));
  const settingsSpan = document.createElement("span");
  settingsSpan.textContent = "Settings";
  settingsBtn.appendChild(settingsSpan);
  preventDragPropagation(settingsBtn);
  settingsBtn.addEventListener("click", () => onPanelToggle("settings"));

  actions.append(devicesBtn, themeBtn, lyricsBtn, settingsBtn);

  const winControls = document.createElement("div");
  winControls.className = "ptb-win";

  const minBtn = document.createElement("button");
  minBtn.type = "button";
  minBtn.className = "ptb-btn";
  minBtn.title = "Minimize";
  minBtn.setAttribute("aria-label", "Minimize");
  minBtn.appendChild(svgIcon(ICONS.minimize, 14, 1.8));
  preventDragPropagation(minBtn);
  minBtn.addEventListener("click", () => void runWindowMinimize());

  const maxBtn = document.createElement("button");
  maxBtn.type = "button";
  maxBtn.className = "ptb-btn";
  const renderMaxIcon = (maximized: boolean) => {
    maxBtn.replaceChildren(
      svgIcon(maximized ? ICONS.restore : ICONS.maximize, 13, 1.75),
    );
    const label = maximized ? "Restore Down" : "Maximize";
    maxBtn.title = label;
    maxBtn.setAttribute("aria-label", label);
  };
  renderMaxIcon(false);
  preventDragPropagation(maxBtn);
  maxBtn.addEventListener("click", () => {
    void runWindowToggleMaximize().then((next) => {
      if (next !== null) renderMaxIcon(next);
    });
  });

  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "ptb-btn ptb-btn-close";
  closeBtn.title = "Close to Tray";
  closeBtn.setAttribute("aria-label", "Close to Tray");
  closeBtn.appendChild(svgIcon(ICONS.close, 16, 1.75));
  preventDragPropagation(closeBtn);
  closeBtn.addEventListener("click", () => void runWindowClose());

  winControls.append(minBtn, maxBtn, closeBtn);
  right.append(actions, winControls);
  header.append(nav, dragArea, right);
  container.appendChild(header);

  void invoke<boolean>("window_is_maximized")
    .then((m) => renderMaxIcon(m))
    .catch(() => {});

  void listen<boolean>("shell:maximized", (event) => {
    renderMaxIcon(event.payload);
  }).catch(() => {});

  let lastCover: string | null = null;
  let currentThemeMode: ThemeMode = "dynamic_background";
  let latestPalette: ThemePalette | undefined;

  const applyThemeVisual = (mode: ThemeMode, palette?: ThemePalette) => {
    currentThemeMode = mode;
    const meta = THEME_META[mode] ?? THEME_META.dynamic_background;
    themeSpan.textContent = meta.label;
    const root = document.documentElement.style;
    if (mode === "dynamic_background" && palette) {
      root.setProperty("--tb-bg", palette.bg_primary);
      root.setProperty("--tb-bg2", palette.bg_secondary);
      root.setProperty("--tb-accent", palette.accent_color);
      root.setProperty("--tb-accent-glow", palette.accent_glow);
    } else {
      root.setProperty("--tb-bg", meta.bg);
      root.setProperty("--tb-bg2", meta.bg);
      root.setProperty("--tb-accent", meta.accent);
      root.setProperty("--tb-accent-glow", meta.glow);
    }
  };

  return {
    setActivePanel(panel: OverlayPanel) {
      const devActive = panel === "devices";
      const lyrActive = panel === "lyrics_split" || panel === "lyrics_full";
      const setActive = panel === "settings";
      devicesBtn.dataset.active = String(devActive);
      devicesBtn.setAttribute("aria-pressed", String(devActive));
      lyricsBtn.dataset.active = String(lyrActive);
      lyricsBtn.setAttribute("aria-pressed", String(lyrActive));
      settingsBtn.dataset.active = String(setActive);
      settingsBtn.setAttribute("aria-pressed", String(setActive));
    },
    setPlayback(snapshot: PlaybackSnapshot | null) {
      eqIndicator.dataset.playing = String(Boolean(snapshot?.is_playing));
      if (snapshot?.title) {
        trackLabel.textContent = snapshot.artist
          ? `${snapshot.title} — ${snapshot.artist}`
          : snapshot.title;
      } else {
        trackLabel.textContent = "YouTube Music";
      }

      const nextCover = snapshot?.cover_url ?? null;
      if (nextCover !== lastCover) {
        lastCover = nextCover;
        if (nextCover) {
          const img = document.createElement("img");
          img.src = nextCover;
          img.alt = "";
          logo.replaceChildren(img);
        } else {
          logo.replaceChildren(svgIcon(ICONS.disc, 14));
        }
      }
    },
    setAuthMode(isAuth: boolean) {
      actions.style.display = isAuth ? "none" : "flex";
      if (isAuth) {
        trackLabel.textContent = "Google Sign-In";
      }
    },
    setThemeMode(mode: ThemeMode) {
      applyThemeVisual(mode, latestPalette);
    },
    setPalette(palette: ThemePalette) {
      latestPalette = palette;
      applyThemeVisual(currentThemeMode, palette);
    },
  };
}

export function nextThemeMode(current: ThemeMode): ThemeMode {
  const idx = THEME_ORDER.indexOf(current);
  return THEME_ORDER[(idx + 1) % THEME_ORDER.length] ?? "dynamic_background";
}

export type TitlebarConfig = AppConfig;

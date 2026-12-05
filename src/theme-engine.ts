import type { AppearanceSettings, ThemePalette } from "./types/ipc";

const THEME_STYLE_ID = "pulse-ytm-theme-engine";
const CUSTOM_CSS_ID = "pulse-ytm-custom-css";
const CUSTOM_BG_LAYER_ID = "pulse-ytm-custom-bg-layer";

function styleRadiusVars(uiStyle: AppearanceSettings["ui_style"]): string {
  if (uiStyle === "sharp") {
    return `
      --pulse-card-radius: 3px;
      --pulse-chip-radius: 3px;
      --pulse-thumb-radius: 2px;
    `;
  }
  if (uiStyle === "pill") {
    return `
      --pulse-card-radius: 20px;
      --pulse-chip-radius: 9999px;
      --pulse-thumb-radius: 16px;
    `;
  }
  return `
    --pulse-card-radius: 12px;
    --pulse-chip-radius: 10px;
    --pulse-thumb-radius: 10px;
  `;
}

/**
 * Generates overlap-free CSS for YouTube Music.
 *
 * CRITICAL LAYOUT INVARIANTS (prevents UI overlap / `ជាន់គ្នា` on YouTube Music):
 * 1. NEVER apply `filter` or `backdrop-filter` to `html`, `body`, `ytmusic-app`, `ytmusic-app-layout`,
 *    `ytmusic-nav-bar`, `ytmusic-player-bar`, `ytmusic-player-page`, or `ytmusic-guide-renderer` —
 *    CSS Filter/Backdrop-Filter creates a new `position: fixed` containing block & stacking context,
 *    breaking YouTube Music's fixed nav bar, search dropdown, sidebar, player page, and popups.
 * 2. Paint base canvas ONLY on `html` and keep `body, ytmusic-app, ytmusic-app-layout` transparent
 *    so the dedicated backdrop layer (`#pulse-ytm-custom-bg-layer`, `z-index: -1`) shines seamlessly
 *    behind the entire app (both sharp custom photos and smooth `ytm-rs`-style ambient blurred art).
 * 3. Paint glass blur ONLY on YouTube Music's dedicated inert backdrop elements
 *    (`#nav-bar-background.ytmusic-app-layout` and `#player-bar-background.ytmusic-app-layout`).
 * 4. Style `#mini-guide-background` ONLY when the full sidebar is collapsed so the 72px rail border
 *    never slices across the 240px expanded guide.
 * 5. Never set `overflow: hidden !important` on `ytmusic-thumbnail-renderer` so hover buttons/badges
 *    never clip.
 */
function buildThemeCss(
  appearance: AppearanceSettings,
  palette: ThemePalette,
  hasBackdropImage: boolean,
  isCustomPhoto: boolean,
): string {
  const blurPx = Math.round((appearance.blur_intensity / 100) * 26);
  const clampedBright = Math.max(20, Math.min(100, appearance.bg_brightness));
  const dimScrimAlpha = (((100 - clampedBright) / 100) * 0.6).toFixed(2);
  const surfaceAlpha = hasBackdropImage
    ? "0.22"
    : Math.max(
        0.24,
        Math.min(0.86, 0.3 + (appearance.blur_intensity / 100) * 0.44),
      ).toFixed(2);

  const sharedBase = `
    :root {
      --bg-primary: ${palette.bg_primary};
      --bg-secondary: ${palette.bg_secondary};
      --accent-color: ${palette.accent_color};
      --accent-glow: ${palette.accent_glow};
      --pulse-blur: ${blurPx}px;
      ${styleRadiusVars(appearance.ui_style)}
    }

    html {
      min-height: 100%;
    }

    body,
    ytmusic-app,
    ytmusic-app-layout,
    #content.ytmusic-app-layout {
      background: transparent !important;
      filter: none !important;
    }

    /* Let YouTube Music's browse-page backdrop fade smoothly into our theme / ambient art / custom photo */
    .background-gradient.ytmusic-browse-response {
      background-image: linear-gradient(
        to bottom,
        rgba(8, 8, 14, 0.16),
        transparent
      ) !important;
    }

    /* Keep interactive nav/player/guide wrappers transparent — only their dedicated backdrop layers paint glass */
    ytmusic-nav-bar,
    ytmusic-player-bar,
    ytmusic-guide-renderer {
      background: transparent !important;
      backdrop-filter: none !important;
      -webkit-backdrop-filter: none !important;
    }

    /* Never let the 72px mini-guide background overlap the 240px expanded guide */
    ytmusic-app-layout[guide-persistent-and-visible] #mini-guide-background.ytmusic-app-layout {
      background: transparent !important;
      border-right: none !important;
      backdrop-filter: none !important;
    }

    /* Ensure YouTube Music popups (Cast, Account, Search, Context Menus) always stack cleanly above bars */
    ytmusic-popup-container,
    tp-yt-iron-dropdown {
      z-index: 2500 !important;
    }

    /* Safe corner rounding & refined ytm-rs hover polish without clipping icons or breaking fixed layers */
    ytmusic-search-box .search-box.ytmusic-search-box {
      border-radius: 9999px !important;
      background: rgba(255, 255, 255, 0.09) !important;
      border: 1px solid rgba(255, 255, 255, 0.1) !important;
      transition: background 180ms ease, border-color 180ms ease !important;
    }
    ytmusic-search-box[opened] .search-box.ytmusic-search-box,
    ytmusic-search-box .search-box.ytmusic-search-box:hover {
      background: rgba(255, 255, 255, 0.14) !important;
      border-color: rgba(255, 255, 255, 0.2) !important;
    }
    ytmusic-guide-entry-renderer tp-yt-paper-item.ytmusic-guide-entry-renderer {
      border-radius: 10px !important;
      transition: background 150ms ease !important;
    }
    ytmusic-guide-entry-renderer:hover tp-yt-paper-item.ytmusic-guide-entry-renderer {
      background: rgba(255, 255, 255, 0.08) !important;
    }
    ytmusic-responsive-list-item-renderer {
      border-radius: var(--pulse-card-radius) !important;
      transition: background 150ms ease !important;
    }
    ytmusic-responsive-list-item-renderer:hover {
      background: rgba(255, 255, 255, 0.06) !important;
    }
    ytmusic-two-row-item-renderer {
      border-radius: var(--pulse-card-radius) !important;
    }
    ytmusic-thumbnail-renderer img,
    ytmusic-thumbnail-renderer #img,
    .image-wrapper.ytmusic-two-row-item-renderer img {
      border-radius: var(--pulse-thumb-radius) !important;
    }
    ytmusic-chip-cloud-chip-renderer a.ytmusic-chip-cloud-chip-renderer {
      border-radius: var(--pulse-chip-radius) !important;
      background: rgba(255, 255, 255, 0.09) !important;
      border: 1px solid rgba(255, 255, 255, 0.08) !important;
      transition: background 150ms ease, border-color 150ms ease !important;
    }
    ytmusic-chip-cloud-chip-renderer a.ytmusic-chip-cloud-chip-renderer:hover {
      background: rgba(255, 255, 255, 0.16) !important;
      border-color: rgba(255, 255, 255, 0.18) !important;
    }

    ::-webkit-scrollbar {
      width: 8px;
      height: 8px;
    }
    ::-webkit-scrollbar-track {
      background: transparent;
    }
    ::-webkit-scrollbar-thumb {
      background: rgba(255, 255, 255, 0.16);
      border-radius: 9999px;
    }
    ::-webkit-scrollbar-thumb:hover {
      background: rgba(255, 255, 255, 0.34);
    }

    @media (prefers-reduced-transparency: reduce), (prefers-contrast: more) {
      #nav-bar-background.ytmusic-app-layout,
      #player-bar-background.ytmusic-app-layout,
      #guide-wrapper.ytmusic-app-layout,
      ytmusic-app-layout:not([guide-persistent-and-visible]) #mini-guide-background.ytmusic-app-layout {
        backdrop-filter: none !important;
        -webkit-backdrop-filter: none !important;
      }
      #nav-bar-background.ytmusic-app-layout {
        background: #101116 !important;
        border-bottom-color: rgba(255, 255, 255, 0.24) !important;
      }
      #guide-wrapper.ytmusic-app-layout,
      ytmusic-app-layout:not([guide-persistent-and-visible]) #mini-guide-background.ytmusic-app-layout {
        background: #0d0e13 !important;
        border-right-color: rgba(255, 255, 255, 0.24) !important;
      }
      #player-bar-background.ytmusic-app-layout {
        background: #121319 !important;
        border-top-color: rgba(255, 255, 255, 0.28) !important;
      }
    }

    @media (prefers-reduced-motion: reduce) {
      *, *::before, *::after {
        transition-duration: 0.01ms !important;
        animation-duration: 0.01ms !important;
      }
    }
  `;

  // Seamless translucent glass chrome over custom photo or ytm-rs ambient album art
  const backdropChromeOverride = hasBackdropImage
    ? `
      html {
        background: #09090d !important;
      }
      #nav-bar-background.ytmusic-app-layout {
        background: rgba(10, 11, 18, ${isCustomPhoto ? "0.34" : "0.28"}) !important;
        backdrop-filter: blur(var(--pulse-blur)) saturate(1.3) !important;
        border-bottom: 1px solid rgba(255, 255, 255, 0.06) !important;
      }
      #guide-wrapper.ytmusic-app-layout,
      ytmusic-app-layout:not([guide-persistent-and-visible]) #mini-guide-background.ytmusic-app-layout {
        background: rgba(10, 11, 18, ${isCustomPhoto ? "0.32" : "0.24"}) !important;
        border-right: 1px solid rgba(255, 255, 255, 0.06) !important;
      }
      #player-bar-background.ytmusic-app-layout {
        background: rgba(12, 13, 20, ${isCustomPhoto ? "0.48" : "0.38"}) !important;
        backdrop-filter: blur(var(--pulse-blur)) saturate(1.35) !important;
        border-top: 1px solid rgba(255, 255, 255, 0.08) !important;
      }
      ytmusic-player-page {
        background: rgba(10, 11, 18, ${isCustomPhoto ? "0.44" : "0.42"}) !important;
      }
    `
    : "";

  let themeRules = "";

  switch (appearance.theme) {
    case "glassy_blur":
      themeRules = `
        html {
          background:
            linear-gradient(rgba(6, 6, 10, ${dimScrimAlpha}), rgba(6, 6, 10, ${dimScrimAlpha})),
            rgba(10, 10, 16, ${surfaceAlpha}) !important;
          transition: background 500ms ease !important;
        }
        #nav-bar-background.ytmusic-app-layout {
          background: rgba(14, 14, 22, 0.44) !important;
          backdrop-filter: blur(var(--pulse-blur)) saturate(1.25) !important;
          border-bottom: 1px solid rgba(255, 255, 255, 0.07) !important;
        }
        #guide-wrapper.ytmusic-app-layout,
        ytmusic-app-layout:not([guide-persistent-and-visible]) #mini-guide-background.ytmusic-app-layout {
          background: rgba(12, 12, 18, 0.36) !important;
          border-right: 1px solid rgba(255, 255, 255, 0.06) !important;
        }
        #player-bar-background.ytmusic-app-layout {
          background: rgba(14, 14, 22, 0.56) !important;
          backdrop-filter: blur(var(--pulse-blur)) saturate(1.3) !important;
          border-top: 1px solid rgba(255, 255, 255, 0.08) !important;
        }
        ytmusic-player-page {
          background: rgba(10, 10, 16, 0.72) !important;
        }
      `;
      break;

    case "fluent":
      themeRules = `
        html {
          background:
            linear-gradient(rgba(6, 6, 10, ${dimScrimAlpha}), rgba(6, 6, 10, ${dimScrimAlpha})),
            #1c1c20 !important;
          transition: background 400ms ease !important;
        }
        #nav-bar-background.ytmusic-app-layout {
          background: rgba(32, 32, 36, 0.92) !important;
          border-bottom: 1px solid rgba(255, 255, 255, 0.08) !important;
        }
        #guide-wrapper.ytmusic-app-layout,
        ytmusic-app-layout:not([guide-persistent-and-visible]) #mini-guide-background.ytmusic-app-layout {
          background: rgba(25, 25, 29, 0.94) !important;
          border-right: 1px solid rgba(255, 255, 255, 0.07) !important;
        }
        #player-bar-background.ytmusic-app-layout {
          background: rgba(34, 34, 38, 0.95) !important;
          border-top: 1px solid rgba(255, 255, 255, 0.09) !important;
        }
        ytmusic-player-page {
          background: #1a1a1e !important;
        }
        ytmusic-chip-cloud-chip-renderer a.ytmusic-chip-cloud-chip-renderer {
          border: 1px solid rgba(255, 255, 255, 0.08) !important;
        }
        #progress-bar.ytmusic-player-bar {
          --paper-slider-active-color: #60a5fa !important;
          --paper-slider-knob-color: #60a5fa !important;
        }
      `;
      break;

    case "apple_music":
      themeRules = `
        html {
          background:
            linear-gradient(rgba(6, 6, 10, ${dimScrimAlpha}), rgba(6, 6, 10, ${dimScrimAlpha})),
            radial-gradient(ellipse 80% 55% at 15% 10%, rgba(250, 35, 59, 0.28), transparent 62%),
            radial-gradient(ellipse 70% 55% at 88% 82%, rgba(190, 24, 93, 0.24), transparent 65%),
            linear-gradient(180deg, #1b1116 0%, #0d0c10 100%) !important;
          background-attachment: fixed !important;
        }
        #nav-bar-background.ytmusic-app-layout {
          background: rgba(24, 16, 20, 0.72) !important;
          backdrop-filter: blur(24px) saturate(1.35) !important;
          border-bottom: 1px solid rgba(255, 255, 255, 0.07) !important;
        }
        #guide-wrapper.ytmusic-app-layout,
        ytmusic-app-layout:not([guide-persistent-and-visible]) #mini-guide-background.ytmusic-app-layout {
          background: rgba(22, 16, 20, 0.54) !important;
          border-right: 1px solid rgba(255, 255, 255, 0.06) !important;
        }
        #player-bar-background.ytmusic-app-layout {
          background: rgba(28, 22, 26, 0.84) !important;
          backdrop-filter: blur(26px) saturate(1.4) !important;
          border-top: 1px solid rgba(255, 255, 255, 0.1) !important;
        }
        ytmusic-player-page {
          background: linear-gradient(180deg, #1a1116 0%, #0c0b0f 100%) !important;
        }
        #progress-bar.ytmusic-player-bar {
          --paper-slider-active-color: #fa233b !important;
          --paper-slider-knob-color: #fa233b !important;
        }
      `;
      break;

    case "oled_dark":
      themeRules = `
        html,
        #nav-bar-background.ytmusic-app-layout,
        #guide-wrapper.ytmusic-app-layout,
        ytmusic-app-layout:not([guide-persistent-and-visible]) #mini-guide-background.ytmusic-app-layout,
        #player-bar-background.ytmusic-app-layout,
        ytmusic-player-page {
          background: #000000 !important;
        }
        #nav-bar-background.ytmusic-app-layout {
          border-bottom: 1px solid rgba(255, 255, 255, 0.07) !important;
        }
        #guide-wrapper.ytmusic-app-layout,
        ytmusic-app-layout:not([guide-persistent-and-visible]) #mini-guide-background.ytmusic-app-layout {
          border-right: 1px solid rgba(255, 255, 255, 0.07) !important;
        }
        #player-bar-background.ytmusic-app-layout {
          border-top: 1px solid rgba(255, 255, 255, 0.09) !important;
        }
        #progress-bar.ytmusic-player-bar {
          --paper-slider-active-color: #ffffff !important;
          --paper-slider-knob-color: #ffffff !important;
        }
      `;
      break;

    case "nord_frost":
      themeRules = `
        html {
          background:
            linear-gradient(rgba(6, 6, 10, ${dimScrimAlpha}), rgba(6, 6, 10, ${dimScrimAlpha})),
            radial-gradient(ellipse 75% 55% at 20% 10%, rgba(136, 192, 208, 0.18), transparent 62%),
            linear-gradient(170deg, #242933 0%, #1c2028 100%) !important;
          background-attachment: fixed !important;
        }
        #nav-bar-background.ytmusic-app-layout {
          background: rgba(46, 52, 64, 0.86) !important;
          backdrop-filter: blur(20px) !important;
          border-bottom: 1px solid rgba(136, 192, 208, 0.14) !important;
        }
        #guide-wrapper.ytmusic-app-layout,
        ytmusic-app-layout:not([guide-persistent-and-visible]) #mini-guide-background.ytmusic-app-layout {
          background: rgba(38, 43, 53, 0.88) !important;
          border-right: 1px solid rgba(136, 192, 208, 0.1) !important;
        }
        #player-bar-background.ytmusic-app-layout {
          background: rgba(43, 49, 61, 0.92) !important;
          backdrop-filter: blur(22px) !important;
          border-top: 1px solid rgba(136, 192, 208, 0.16) !important;
        }
        ytmusic-player-page {
          background: linear-gradient(180deg, #232832 0%, #1b1f27 100%) !important;
        }
        #progress-bar.ytmusic-player-bar {
          --paper-slider-active-color: #88c0d0 !important;
          --paper-slider-knob-color: #88c0d0 !important;
        }
      `;
      break;

    case "cyber_neon":
      themeRules = `
        html {
          background:
            linear-gradient(rgba(6, 6, 10, ${dimScrimAlpha}), rgba(6, 6, 10, ${dimScrimAlpha})),
            radial-gradient(ellipse 70% 55% at 12% 15%, rgba(236, 72, 153, 0.28), transparent 60%),
            radial-gradient(ellipse 70% 55% at 88% 20%, rgba(34, 211, 238, 0.22), transparent 60%),
            linear-gradient(170deg, #0d081d 0%, #070510 100%) !important;
          background-attachment: fixed !important;
        }
        #nav-bar-background.ytmusic-app-layout {
          background: rgba(15, 10, 32, 0.78) !important;
          backdrop-filter: blur(22px) saturate(1.35) !important;
          border-bottom: 1px solid rgba(236, 72, 153, 0.24) !important;
        }
        #guide-wrapper.ytmusic-app-layout,
        ytmusic-app-layout:not([guide-persistent-and-visible]) #mini-guide-background.ytmusic-app-layout {
          background: rgba(12, 8, 26, 0.7) !important;
          border-right: 1px solid rgba(34, 211, 238, 0.16) !important;
        }
        #player-bar-background.ytmusic-app-layout {
          background: rgba(16, 10, 34, 0.88) !important;
          backdrop-filter: blur(24px) !important;
          border-top: 1px solid rgba(236, 72, 153, 0.28) !important;
        }
        ytmusic-player-page {
          background: linear-gradient(180deg, #0d081d 0%, #070510 100%) !important;
        }
        #progress-bar.ytmusic-player-bar {
          --paper-slider-active-color: #22d3ee !important;
          --paper-slider-knob-color: #ec4899 !important;
        }
      `;
      break;

    case "sakura_lofi":
      themeRules = `
        html {
          background:
            linear-gradient(rgba(6, 6, 10, ${dimScrimAlpha}), rgba(6, 6, 10, ${dimScrimAlpha})),
            radial-gradient(ellipse 75% 55% at 18% 12%, rgba(249, 168, 212, 0.24), transparent 62%),
            radial-gradient(ellipse 70% 55% at 84% 78%, rgba(251, 191, 36, 0.16), transparent 64%),
            linear-gradient(170deg, #1f1421 0%, #130d15 100%) !important;
          background-attachment: fixed !important;
        }
        #nav-bar-background.ytmusic-app-layout {
          background: rgba(34, 22, 36, 0.78) !important;
          backdrop-filter: blur(22px) !important;
          border-bottom: 1px solid rgba(249, 168, 212, 0.16) !important;
        }
        #guide-wrapper.ytmusic-app-layout,
        ytmusic-app-layout:not([guide-persistent-and-visible]) #mini-guide-background.ytmusic-app-layout {
          background: rgba(28, 18, 30, 0.68) !important;
          border-right: 1px solid rgba(249, 168, 212, 0.12) !important;
        }
        #player-bar-background.ytmusic-app-layout {
          background: rgba(34, 22, 36, 0.88) !important;
          backdrop-filter: blur(24px) !important;
          border-top: 1px solid rgba(249, 168, 212, 0.18) !important;
        }
        ytmusic-player-page {
          background: linear-gradient(180deg, #1f1421 0%, #130d15 100%) !important;
        }
        #progress-bar.ytmusic-player-bar {
          --paper-slider-active-color: #f9a8d4 !important;
          --paper-slider-knob-color: #f9a8d4 !important;
        }
      `;
      break;

    case "emerald_studio":
      themeRules = `
        html {
          background:
            linear-gradient(rgba(6, 6, 10, ${dimScrimAlpha}), rgba(6, 6, 10, ${dimScrimAlpha})),
            radial-gradient(ellipse 75% 55% at 15% 12%, rgba(16, 185, 129, 0.24), transparent 60%),
            radial-gradient(ellipse 65% 50% at 86% 80%, rgba(20, 184, 166, 0.16), transparent 62%),
            linear-gradient(170deg, #0b1915 0%, #070d0c 100%) !important;
          background-attachment: fixed !important;
        }
        #nav-bar-background.ytmusic-app-layout {
          background: rgba(11, 24, 20, 0.8) !important;
          backdrop-filter: blur(22px) !important;
          border-bottom: 1px solid rgba(16, 185, 129, 0.18) !important;
        }
        #guide-wrapper.ytmusic-app-layout,
        ytmusic-app-layout:not([guide-persistent-and-visible]) #mini-guide-background.ytmusic-app-layout {
          background: rgba(9, 20, 17, 0.72) !important;
          border-right: 1px solid rgba(16, 185, 129, 0.12) !important;
        }
        #player-bar-background.ytmusic-app-layout {
          background: rgba(10, 22, 18, 0.88) !important;
          backdrop-filter: blur(24px) !important;
          border-top: 1px solid rgba(16, 185, 129, 0.2) !important;
        }
        ytmusic-player-page {
          background: linear-gradient(180deg, #0b1915 0%, #070d0c 100%) !important;
        }
        #progress-bar.ytmusic-player-bar {
          --paper-slider-active-color: #10b981 !important;
          --paper-slider-knob-color: #34d399 !important;
        }
      `;
      break;

    case "sunset_vapor":
      themeRules = `
        html {
          background:
            linear-gradient(rgba(6, 6, 10, ${dimScrimAlpha}), rgba(6, 6, 10, ${dimScrimAlpha})),
            radial-gradient(ellipse 80% 55% at 18% 15%, rgba(251, 146, 60, 0.28), transparent 60%),
            radial-gradient(ellipse 75% 55% at 84% 75%, rgba(192, 38, 211, 0.26), transparent 62%),
            linear-gradient(165deg, #241123 0%, #120918 100%) !important;
          background-attachment: fixed !important;
        }
        #nav-bar-background.ytmusic-app-layout {
          background: rgba(34, 16, 36, 0.76) !important;
          backdrop-filter: blur(22px) saturate(1.3) !important;
          border-bottom: 1px solid rgba(251, 146, 60, 0.2) !important;
        }
        #guide-wrapper.ytmusic-app-layout,
        ytmusic-app-layout:not([guide-persistent-and-visible]) #mini-guide-background.ytmusic-app-layout {
          background: rgba(26, 12, 30, 0.68) !important;
          border-right: 1px solid rgba(192, 38, 211, 0.14) !important;
        }
        #player-bar-background.ytmusic-app-layout {
          background: rgba(32, 15, 34, 0.86) !important;
          backdrop-filter: blur(24px) !important;
          border-top: 1px solid rgba(251, 146, 60, 0.22) !important;
        }
        ytmusic-player-page {
          background: linear-gradient(180deg, #241123 0%, #120918 100%) !important;
        }
        #progress-bar.ytmusic-player-bar {
          --paper-slider-active-color: #fb923c !important;
          --paper-slider-knob-color: #f472b6 !important;
        }
      `;
      break;

    case "midnight_ocean":
      themeRules = `
        html {
          background:
            linear-gradient(rgba(6, 6, 10, ${dimScrimAlpha}), rgba(6, 6, 10, ${dimScrimAlpha})),
            radial-gradient(ellipse 80% 60% at 20% 10%, rgba(56, 189, 248, 0.26), transparent 62%),
            radial-gradient(ellipse 70% 55% at 85% 80%, rgba(37, 99, 235, 0.24), transparent 64%),
            linear-gradient(175deg, #0b1628 0%, #050a14 100%) !important;
          background-attachment: fixed !important;
        }
        #nav-bar-background.ytmusic-app-layout {
          background: rgba(11, 22, 40, 0.78) !important;
          backdrop-filter: blur(22px) saturate(1.3) !important;
          border-bottom: 1px solid rgba(56, 189, 248, 0.18) !important;
        }
        #guide-wrapper.ytmusic-app-layout,
        ytmusic-app-layout:not([guide-persistent-and-visible]) #mini-guide-background.ytmusic-app-layout {
          background: rgba(9, 18, 34, 0.7) !important;
          border-right: 1px solid rgba(56, 189, 248, 0.12) !important;
        }
        #player-bar-background.ytmusic-app-layout {
          background: rgba(10, 20, 38, 0.88) !important;
          backdrop-filter: blur(24px) !important;
          border-top: 1px solid rgba(56, 189, 248, 0.2) !important;
        }
        ytmusic-player-page {
          background: linear-gradient(180deg, #0b1628 0%, #050a14 100%) !important;
        }
        #progress-bar.ytmusic-player-bar {
          --paper-slider-active-color: #38bdf8 !important;
          --paper-slider-knob-color: #7dd3fc !important;
        }
      `;
      break;

    case "crimson_vinyl":
      themeRules = `
        html {
          background:
            linear-gradient(rgba(6, 6, 10, ${dimScrimAlpha}), rgba(6, 6, 10, ${dimScrimAlpha})),
            radial-gradient(ellipse 75% 55% at 16% 12%, rgba(220, 38, 38, 0.24), transparent 60%),
            radial-gradient(ellipse 70% 55% at 86% 82%, rgba(245, 158, 11, 0.2), transparent 62%),
            linear-gradient(170deg, #1d1210 0%, #0f0a09 100%) !important;
          background-attachment: fixed !important;
        }
        #nav-bar-background.ytmusic-app-layout {
          background: rgba(29, 18, 16, 0.8) !important;
          backdrop-filter: blur(22px) !important;
          border-bottom: 1px solid rgba(245, 158, 11, 0.18) !important;
        }
        #guide-wrapper.ytmusic-app-layout,
        ytmusic-app-layout:not([guide-persistent-and-visible]) #mini-guide-background.ytmusic-app-layout {
          background: rgba(24, 15, 13, 0.72) !important;
          border-right: 1px solid rgba(245, 158, 11, 0.12) !important;
        }
        #player-bar-background.ytmusic-app-layout {
          background: rgba(28, 17, 15, 0.88) !important;
          backdrop-filter: blur(24px) !important;
          border-top: 1px solid rgba(245, 158, 11, 0.2) !important;
        }
        ytmusic-player-page {
          background: linear-gradient(180deg, #1d1210 0%, #0f0a09 100%) !important;
        }
        #progress-bar.ytmusic-player-bar {
          --paper-slider-active-color: #f59e0b !important;
          --paper-slider-knob-color: #fbbf24 !important;
        }
      `;
      break;

    case "dynamic_background":
    default:
      themeRules = `
        html {
          background:
            linear-gradient(rgba(6, 6, 10, ${dimScrimAlpha}), rgba(6, 6, 10, ${dimScrimAlpha})),
            radial-gradient(ellipse 85% 65% at 18% 12%, var(--accent-glow), transparent 62%),
            radial-gradient(ellipse 75% 60% at 86% 24%, var(--bg-secondary), transparent 66%),
            linear-gradient(165deg, var(--bg-primary) 0%, rgba(10, 10, 14, 0.96) 100%) !important;
          background-attachment: fixed !important;
          transition: background 900ms ease !important;
        }
        #nav-bar-background.ytmusic-app-layout {
          background: linear-gradient(180deg, var(--bg-primary), rgba(14, 14, 20, 0.52)) !important;
          backdrop-filter: blur(var(--pulse-blur)) saturate(1.25) !important;
          border-bottom: 1px solid rgba(255, 255, 255, 0.06) !important;
        }
        #guide-wrapper.ytmusic-app-layout,
        ytmusic-app-layout:not([guide-persistent-and-visible]) #mini-guide-background.ytmusic-app-layout {
          background: rgba(12, 12, 18, 0.36) !important;
          border-right: 1px solid rgba(255, 255, 255, 0.06) !important;
        }
        #player-bar-background.ytmusic-app-layout {
          background: rgba(16, 16, 22, 0.68) !important;
          backdrop-filter: blur(24px) saturate(1.3) !important;
          border-top: 1px solid rgba(255, 255, 255, 0.08) !important;
        }
        ytmusic-player-page {
          background:
            radial-gradient(ellipse 70% 60% at 30% 30%, var(--accent-glow), transparent 65%),
            linear-gradient(180deg, var(--bg-primary), rgba(10, 10, 14, 0.94)) !important;
        }
        #progress-bar.ytmusic-player-bar {
          --paper-slider-active-color: var(--accent-color) !important;
          --paper-slider-knob-color: var(--accent-color) !important;
        }
      `;
      break;
  }

  return `${sharedBase}\n${themeRules}\n${backdropChromeOverride}`;
}

export class ThemeEngine {
  private lastThemeCss = "";
  private lastCustomCss = "";

  /**
   * Renders the fixed full-bleed backdrop image layer behind YouTube Music:
   * - Mode 1 (Custom Photo): Displays user's photo at exact user blur (`0px` = razor sharp, no zoom/softening;
   *   `18px` = frosted glass; `58px` = dreamy `ytm-rs` ambient glow).
   * - Mode 2 (Dynamic Album Art): When `theme === "dynamic_background"` and a track cover is playing,
   *   displays the smoothly blurred ambient album cover behind the entire app like `ytm-rs`.
   */
  private updateBackdropImageLayer(
    appearance: AppearanceSettings,
    customBgUrl: string | null,
    coverUrl: string | null,
  ): { hasBackdrop: boolean; isCustomPhoto: boolean } {
    const useCustom = appearance.custom_bg_enabled && Boolean(customBgUrl);
    const useDynamicArt =
      !useCustom &&
      appearance.theme === "dynamic_background" &&
      Boolean(coverUrl);

    const activeUrl = useCustom ? customBgUrl : useDynamicArt ? coverUrl : null;
    let layer = document.getElementById(
      CUSTOM_BG_LAYER_ID,
    ) as HTMLDivElement | null;

    if (!activeUrl) {
      if (layer) layer.remove();
      return { hasBackdrop: false, isCustomPhoto: false };
    }

    if (!layer) {
      layer = document.createElement("div");
      layer.id = CUSTOM_BG_LAYER_ID;
      layer.style.position = "fixed";
      layer.style.inset = "0";
      layer.style.zIndex = "-1";
      layer.style.pointerEvents = "none";
      layer.style.overflow = "hidden";
      layer.style.backgroundColor = "#09090d";

      const img = document.createElement("img");
      img.style.width = "100%";
      img.style.height = "100%";
      img.style.objectFit = "cover";
      img.style.objectPosition = "center";
      img.style.transition =
        "opacity 450ms ease, filter 300ms ease, transform 300ms ease";
      layer.appendChild(img);

      const scrim = document.createElement("div");
      scrim.dataset.role = "scrim";
      scrim.style.position = "absolute";
      scrim.style.inset = "0";
      scrim.style.transition = "background 350ms ease";
      layer.appendChild(scrim);

      document.documentElement.prepend(layer);
    }

    const img = layer.querySelector("img");
    const scrim = layer.querySelector<HTMLDivElement>("[data-role='scrim']");
    const clampedBright = Math.max(20, Math.min(100, appearance.bg_brightness));

    if (img) {
      if (img.src !== activeUrl) {
        img.src = activeUrl;
      }

      let nextOpacity: string;
      let nextFilter: string;
      let nextTransform: string;

      if (useCustom) {
        const blur = Math.max(0, Math.min(80, appearance.custom_bg_blur));
        const opacity = Math.max(
          0.15,
          Math.min(1, appearance.custom_bg_opacity / 100),
        );
        // Keep 0px Clear photos pixel-sharp (no transform scaling, no blur filter!)
        nextOpacity = opacity.toFixed(2);
        nextFilter =
          blur > 0
            ? `blur(${blur}px) saturate(${blur >= 24 ? "1.35" : "1.1"})`
            : "none";
        nextTransform =
          blur > 0
            ? `scale(${Math.min(1.22, 1 + blur * 0.004).toFixed(3)})`
            : "none";
      } else {
        // ytm-rs style dreamy luminous blurred album-art backdrop behind the entire app
        const blur = Math.max(36, Math.round((appearance.blur_intensity / 100) * 86));
        nextOpacity = "0.78";
        nextFilter = `blur(${blur}px) saturate(1.55)`;
        nextTransform = "scale(1.22)";
      }

      if (img.style.opacity !== nextOpacity) img.style.opacity = nextOpacity;
      if (img.style.filter !== nextFilter) img.style.filter = nextFilter;
      if (img.style.transform !== nextTransform) {
        img.style.transform = nextTransform;
      }
    }

    if (scrim) {
      const extraDim = ((100 - clampedBright) / 100) * 0.48;
      let nextScrimBg: string;
      if (useCustom) {
        const topAlpha = Math.min(0.84, 0.22 + extraDim).toFixed(2);
        const botAlpha = Math.min(0.9, 0.46 + extraDim).toFixed(2);
        nextScrimBg = `linear-gradient(180deg, rgba(8,9,14,${topAlpha}), rgba(8,9,14,${botAlpha}))`;
      } else {
        const topAlpha = Math.min(0.82, 0.24 + extraDim).toFixed(2);
        const botAlpha = Math.min(0.9, 0.52 + extraDim).toFixed(2);
        nextScrimBg = `linear-gradient(180deg, rgba(8,10,16,${topAlpha}), rgba(8,10,16,${botAlpha}))`;
      }
      if (scrim.style.background !== nextScrimBg) {
        scrim.style.background = nextScrimBg;
      }
    }

    return { hasBackdrop: true, isCustomPhoto: useCustom };
  }

  public apply(
    appearance: AppearanceSettings,
    palette: ThemePalette,
    customBgUrl: string | null = null,
    coverUrl: string | null = null,
  ): void {
    if (window.location.hostname !== "music.youtube.com") {
      return;
    }

    const { hasBackdrop, isCustomPhoto } = this.updateBackdropImageLayer(
      appearance,
      customBgUrl,
      coverUrl,
    );

    const nextThemeCss = buildThemeCss(
      appearance,
      palette,
      hasBackdrop,
      isCustomPhoto,
    );

    let themeStyle = document.getElementById(
      THEME_STYLE_ID,
    ) as HTMLStyleElement | null;
    if (!themeStyle) {
      themeStyle = document.createElement("style");
      themeStyle.id = THEME_STYLE_ID;
      (document.head ?? document.documentElement).appendChild(themeStyle);
      this.lastThemeCss = "";
    }
    if (nextThemeCss !== this.lastThemeCss) {
      themeStyle.textContent = nextThemeCss;
      this.lastThemeCss = nextThemeCss;
    }

    let customStyle = document.getElementById(
      CUSTOM_CSS_ID,
    ) as HTMLStyleElement | null;
    const trimmedCustom = appearance.custom_css.trim();
    if (trimmedCustom) {
      if (!customStyle) {
        customStyle = document.createElement("style");
        customStyle.id = CUSTOM_CSS_ID;
        (document.head ?? document.documentElement).appendChild(customStyle);
        this.lastCustomCss = "";
      }
      if (trimmedCustom !== this.lastCustomCss) {
        customStyle.textContent = trimmedCustom;
        this.lastCustomCss = trimmedCustom;
      }
    } else if (customStyle) {
      customStyle.remove();
      this.lastCustomCss = "";
    }
  }
}

/**
 * Browser entry point. It loads the global stylesheets and the pinned Web Awesome components with their dropdown focus
 * fix, starts UI error reporting and applies the saved theme before anything paints, then loads the app shell and
 * prepares the production offline files after boot.
 */
import "@awesome.me/webawesome/dist/styles/themes/default.css";
import "./styles/tokens.css";
import "./styles/app.css";
import "./styles/openclaw-reference/components.css";
import "./styles/openclaw-shell.css";
import "./styles/openclaw-workspaces.css";
import "./styles/openclaw-chat.css";
import "./styles/openclaw-launch.css";
import "./styles/card-grid.css";
import "./styles/web-awesome.css";
import "./styles/terminal.css";
import "./styles/browser-pane.css";
import "./styles/work-pane.css";
import "./styles/media-viewer.css";
import "./styles/ui-sdk-controls.css";

// Pin the original component runtime; avoid the all-components loader and CDN.
import "@awesome.me/webawesome/dist/components/tab-group/tab-group.js";
import "@awesome.me/webawesome/dist/components/tab/tab.js";
import "@awesome.me/webawesome/dist/components/tab-panel/tab-panel.js";
import "@awesome.me/webawesome/dist/components/switch/switch.js";
import "@awesome.me/webawesome/dist/components/select/select.js";
import "@awesome.me/webawesome/dist/components/option/option.js";
import "@awesome.me/webawesome/dist/components/dropdown/dropdown.js";
import "@awesome.me/webawesome/dist/components/dropdown-item/dropdown-item.js";
import "@awesome.me/webawesome/dist/components/popover/popover.js";
import "@awesome.me/webawesome/dist/components/progress-bar/progress-bar.js";
import "katex/dist/katex.min.css";
import "./components/select-picker.ts";
import "./components/rich-embeds.ts";
import "./components/media-viewer.ts";

import { installUiErrorReporting } from "./api/ui-errors.ts";
import { prepareOffline } from "./api/offline.ts";
import { applyThemeMode } from "./lib/theme/theme.ts";
import { applyDeviceAppearance, readAppearance } from "./lib/appearance/store.ts";
import { adoptAppearanceSeed } from "./lib/appearance/desktop-seed.ts";
import { loadSettings } from "./lib/settings/settings-store.ts";
import { applyTheme, loadThemes } from "./lib/theme/theme-store.ts";
import { finishBoot, rememberBootLook, showBootFailure } from "./lib/boot-screen.ts";
import { installCodeBlockInteractions } from "./lib/markdown/blocks.ts";
import { installNativeShell } from "./lib/native-shell-boot.ts";
import { applySidebarWidth, sidebarWidth } from "./lib/sidebar-width.ts";
import { viewAssetsLoaded } from "./lib/view-assets.ts";
import { keepReopenedSubmenuVisible, returnFocusFromClosedMenu } from "./lib/web-awesome.ts";

// First, so failures while the app starts are reported too.
installUiErrorReporting();
// TEMPORARY Escape probe: writes to the page so an e2e failure dump carries it.
const escapeProbe = document.createElement("pre");
escapeProbe.id = "escape-debug";
escapeProbe.style.cssText = "position:fixed;left:0;top:0;z-index:2147483647;background:#fff;color:#000;font:10px monospace;white-space:pre-wrap;max-width:100vw";
document.body.append(escapeProbe);
const probeLine = (phase: string, event: KeyboardEvent) => {
  const target = event.target as HTMLElement | null;
  const aside = document.querySelector<HTMLElement>(".sidebar");
  const menus = [...document.querySelectorAll<HTMLElement & { open?: boolean }>("hui-menu")];
  escapeProbe.textContent += `${phase} key=${event.key} target=${target?.localName ?? "?"}[${target?.getAttribute("aria-label") ?? ""}] prevented=${event.defaultPrevented} drawer=${aside?.dataset.open ?? "?"} menuOpen=${menus.some((menu) => menu.open === true)} groupMenu=${aside?.dataset.groupMenu ?? "?"}\n`;
};
window.addEventListener("keydown", (event) => probeLine("capture", event), true);
window.addEventListener("keydown", (event) => probeLine("bubble", event));

document.addEventListener("wa-after-show", returnFocusFromClosedMenu);
const dropdownItem = customElements.get("wa-dropdown-item");
if (dropdownItem) keepReopenedSubmenuVisible(dropdownItem.prototype);

// Resolve the theme, the type stack and the color mode before the app renders,
// so a saved appearance never paints its fallback first. This device's choices
// are read synchronously from its own storage, so the appearance applies before
// the first paint even when the gateway is slow or unreachable; only the theme
// files themselves are fetched, and every step degrades to the tokens.css
// defaults when that read fails.
async function resolveAppearance(): Promise<void> {
  // HUI's desktop app may hold a look an older settings.json left behind (`hui doctor --fix` exports it). It applies
  // only to a device that stored no appearance of its own, so this is a no-op almost everywhere.
  await adoptAppearanceSeed();
  const appearance = readAppearance();
  applyDeviceAppearance(appearance);
  // The gateway's settings no longer carry appearance, but every page reads them, so they still load beside the
  // theme files rather than after the first render.
  await Promise.all([loadThemes(), loadSettings()]);
  applyThemeMode(appearance.themeMode, (await applyTheme(appearance.theme)) ?? "both");
  rememberBootLook(appearance.themeMode);
}

// Settings remembers the look as the change lands; leaving the page refreshes it as a backstop.
addEventListener("pagehide", () => rememberBootLook());
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") rememberBootLook(); });

installCodeBlockInteractions();
// In the phone shell only: other origins open in the shell's browser, and a resume runs the reconnect listeners.
installNativeShell();

// The app's code downloads meanwhile: over a slow link it is the longest wait,
// and nothing about it depends on the appearance. index.html's boot screen
// covers both until the app has painted.
try {
  // The sidebar's saved width applies before its first paint, so a narrowed or
  // widened column never jumps.
  applySidebarWidth(sidebarWidth());
  const [{ defineHuiApp }] = await Promise.all([import("./hui-app.ts"), resolveAppearance()]);
  // Every view module has registered its stylesheets by now; they load together.
  await viewAssetsLoaded();
  defineHuiApp();
  await finishBoot(document.querySelector("hui-app"));
  prepareOffline();
} catch (error) {
  showBootFailure(error);
  throw error;
}

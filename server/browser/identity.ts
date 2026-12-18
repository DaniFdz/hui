/**
 * What HUI's managed browser says about itself to a page: the user agent a real
 * Chrome sends instead of the headless one Chromium reports, the client hints
 * that have to agree with it, and the screen and window geometry that a
 * headless window otherwise reports as missing.
 *
 * Pure builders only. The manager measures the window and passes it in, so every
 * value here is decided without starting a browser or reading this machine, and
 * a test can pin a whole override without one.
 */
import { release } from "node:os";

/** The reduced major a brand carries and the full version `Browser.getVersion` names. */
export type BrowserVersion = { major: string; full: string };

/** One `navigator.userAgentData` brand: the name a page matches on and its version. */
export type ClientHintBrand = { brand: string; version: string };

/** What a page may read about the platform, kept honest by coming from the host that runs the browser. */
export type ClientHintEnvironment = { platform: string; platformVersion: string; architecture: string; bitness: string };

/** A viewport, or the window a page draws in, in CSS pixels. */
export type WindowSize = { width: number; height: number };

/** Where a window's top-left corner sits, as `Browser.getWindowBounds` reports it. */
export type WindowPlacement = { left: number; top: number };

/** `Chrome/158.0.8127.88`, and `Chromium/158.0.8127.88` from a build that names itself, up to its last version digit. */
const PRODUCT_VERSION = /(?:^|\/)\s*(\d+(?:\.\d+)*)\s*$/u;

/** Chrome's GREASE brand: a name no page can know in advance, and one version that agrees with itself
 * everywhere it appears. Fixed rather than drawn per call, so a page reading it twice never sees it change. */
const GREASE: ClientHintBrand = { brand: "Not?A_Brand", version: "24" };

/** The brand a Chrome-family build publishes, after the GREASE entry: Chrome, Chromium, Brave and Edge all carry
 * `Chromium`, and Chrome-branded builds also carry their own name. */
const PRODUCT_BRANDS = ["Chromium", "Google Chrome"] as const;

/** How much bigger than the window a screen is: room for a menu bar, a window border and a dock. A real desktop
 * never reports a screen the size of the window it draws in. */
export const SCREEN_MARGIN = 160;

/** The platform name Chrome publishes in `Sec-CH-UA-Platform` and `navigator.userAgentData.platform`. */
const PLATFORM_NAMES: Record<string, string> = { linux: "Linux", darwin: "macOS", win32: "Windows" };

/** A headless Chromium user agent names itself; a real Chrome one does not. Nothing else is different in the string,
 * so exactly that first occurrence is rewritten and the rest of the browser's own words are kept. */
export function chromeUserAgent(headlessUserAgent: string): string {
  return headlessUserAgent.replace("HeadlessChrome/", "Chrome/");
}

/** `Browser.getVersion`'s product (`Chrome/158.0.8127.88`) as the reduced major its brands carry and the full
 * version beside it. Empty when the browser named no version at all, which is what keeps an override off instead of
 * sending brands that disagree with the user agent. */
export function productVersion(product: string): BrowserVersion {
  const full = PRODUCT_VERSION.exec(product.trim())?.[1] ?? "";
  return full ? { major: full.split(".")[0] ?? "", full } : { major: "", full: "" };
}

/** The brands `navigator.userAgentData.brands` and the `Sec-CH-UA` request header report: one GREASE entry, then
 * each product brand with the user agent's own major version, so every pair agrees with it. */
export function clientHintBrands(product: string): ClientHintBrand[] {
  const version = productVersion(product);
  if (!version.major) return [];
  return [
    { brand: GREASE.brand, version: GREASE.version },
    ...PRODUCT_BRANDS.map((brand) => ({ brand, version: version.major })),
  ];
}

/** The same brands with their full versions, as `getHighEntropyValues(["fullVersionList"])` and
 * `Sec-CH-UA-Full-Version-List` carry them: the GREASE entry keeps its four-part form, the real ones carry the build. */
export function clientHintFullVersionList(product: string): ClientHintBrand[] {
  const version = productVersion(product);
  if (!version.major) return [];
  return [
    { brand: GREASE.brand, version: `${GREASE.version}.0.0.0` },
    ...PRODUCT_BRANDS.map((brand) => ({ brand, version: version.full })),
  ];
}

/** This host as a page may read it, taken from Node rather than written down: the platform Chrome publishes, its
 * version (the Linux kernel release, which is what Chrome publishes on Linux; a distribution suffix such as
 * `-24-generic` is not part of it), the CPU architecture and the bitness of this Node process. */
export function clientHintEnvironment(): ClientHintEnvironment {
  const architecture = process.arch;
  return {
    platform: PLATFORM_NAMES[process.platform] ?? "Unknown",
    platformVersion: release().split("-")[0] ?? "",
    architecture: architecture.startsWith("arm") ? "arm" : "x86",
    bitness: Number(architecture.replace(/\D/gu, "")) >= 64 ? "64" : "32",
  };
}

/** The whole `Emulation.setUserAgentOverride` metadata payload: the brands, their full versions, and the platform
 * fields a page reads from `navigator.userAgentData.getHighEntropyValues`. */
export function clientHintMetadata(product: string, environment: ClientHintEnvironment = clientHintEnvironment()): Record<string, unknown> {
  return {
    brands: clientHintBrands(product),
    fullVersionList: clientHintFullVersionList(product),
    mobile: false,
    model: "",
    platform: environment.platform,
    platformVersion: environment.platformVersion,
    architecture: environment.architecture,
    bitness: environment.bitness,
    wow64: false,
  };
}

/**
 * The whole `Emulation.setUserAgentOverride` payload: the user agent a real Chrome sends, and the client hints that
 * agree with it, so the request's `User-Agent`, its `Sec-CH-UA*` headers and the page's own `navigator` tell one
 * story. `navigator.platform` and `Accept-Language` are left alone: this browser already reports them honestly, and
 * an override that guessed them would agree with nothing.
 *
 * Undefined when the browser named no user agent or no version: an override whose brands carry no version would be a
 * tell of its own, so the page keeps what the browser says instead.
 */
export function userAgentOverride(
  browser: { product: string; userAgent: string },
  environment: ClientHintEnvironment = clientHintEnvironment(),
): Record<string, unknown> | undefined {
  if (!browser.userAgent || !productVersion(browser.product).major) return undefined;
  return {
    userAgent: chromeUserAgent(browser.userAgent),
    userAgentMetadata: clientHintMetadata(browser.product, environment),
  };
}

/** The screen a window of this size sits on: `SCREEN_MARGIN` bigger on each side, so `screen` is never smaller than
 * the viewport the page draws in and a desktop large enough for its own chrome. */
export function screenFor(window: WindowSize): { screenWidth: number; screenHeight: number } {
  return {
    screenWidth: Math.ceil(window.width) + SCREEN_MARGIN,
    screenHeight: Math.ceil(window.height) + SCREEN_MARGIN,
  };
}

/**
 * The whole `Emulation.setDeviceMetricsOverride` payload for one page: the viewport, the screen it sits on, and where
 * the window's top-left corner is, so `screenX`/`screenY` agree with the window the browser reports instead of
 * claiming the page starts at the screen's own corner.
 */
export function deviceMetrics(window: WindowSize, placement: Partial<WindowPlacement> = {}): Record<string, number | boolean> {
  const screen = screenFor(window);
  return {
    width: Math.round(window.width),
    height: Math.round(window.height),
    deviceScaleFactor: 1,
    mobile: false,
    screenWidth: screen.screenWidth,
    screenHeight: screen.screenHeight,
    positionX: Math.round(placement.left ?? 0),
    positionY: Math.round(placement.top ?? 0),
  };
}

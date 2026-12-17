import assert from "node:assert/strict";
import { test } from "vitest";
import {
  chromeUserAgent,
  clientHintBrands,
  clientHintEnvironment,
  clientHintFullVersionList,
  clientHintMetadata,
  deviceMetrics,
  productVersion,
  SCREEN_MARGIN,
  screenFor,
  userAgentOverride,
  type ClientHintEnvironment,
} from "./identity.ts";

const HEADLESS_UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/158.0.0.0 Safari/537.36";
const PRODUCT = "Chrome/158.0.8127.88";
const HOST: ClientHintEnvironment = { platform: "Linux", platformVersion: "6.12.0", architecture: "x86", bitness: "64" };

test("the headless name is the only thing the user agent rewrite touches", () => {
  assert.equal(chromeUserAgent(HEADLESS_UA), HEADLESS_UA.replace("HeadlessChrome", "Chrome"));
  assert.ok(!chromeUserAgent(HEADLESS_UA).includes("Headless"));
  // A browser that already names itself honestly keeps every byte.
  const real = HEADLESS_UA.replace("HeadlessChrome/", "Chrome/");
  assert.equal(chromeUserAgent(real), real);
  assert.equal(chromeUserAgent(""), "");
});

test("a product names its reduced major and its full version", () => {
  assert.deepEqual(productVersion(PRODUCT), { major: "158", full: "158.0.8127.88" });
  assert.deepEqual(productVersion("Chrome/120.0.6099.129"), { major: "120", full: "120.0.6099.129" });
  assert.deepEqual(productVersion("Brave/158.0.8127.88"), { major: "158", full: "158.0.8127.88" });
  assert.deepEqual(productVersion("HeadlessChrome"), { major: "", full: "" });
  assert.deepEqual(productVersion(""), { major: "", full: "" });
});

test("every client hint brand agrees with the version the user agent carries", () => {
  const brands = clientHintBrands(PRODUCT);
  assert.deepEqual(brands.map((brand) => brand.brand), ["Not?A_Brand", "Chromium", "Google Chrome"]);
  for (const brand of brands.filter((entry) => entry.brand !== "Not?A_Brand")) {
    assert.equal(brand.version, "158", "a real brand carries the user agent's own major");
  }
  // Undrawable per call: a page reading the same launch twice sees one brand.
  assert.deepEqual(clientHintBrands(PRODUCT), brands);
  assert.deepEqual(clientHintBrands("HeadlessChrome"), [], "no version means no brands rather than brands that disagree");
  assert.deepEqual(clientHintFullVersionList("HeadlessChrome"), []);

  const full = clientHintFullVersionList(PRODUCT);
  assert.deepEqual(full.map((brand) => brand.brand), brands.map((brand) => brand.brand));
  assert.equal(full[1]?.version, "158.0.8127.88");
  assert.equal(full[2]?.version, "158.0.8127.88");
  assert.match(full[0]?.version ?? "", /^\d+\.0\.0\.0$/u, "the grease entry keeps its four-part form");
});

test("the platform hints come from the host, with a version a page can read", () => {
  const environment = clientHintEnvironment();
  assert.match(environment.platform, /^(?:Linux|macOS|Windows|Unknown)$/u);
  assert.match(environment.architecture, /^(?:x86|arm)$/u);
  assert.match(environment.bitness, /^(?:32|64)$/u);
  assert.equal(environment.platformVersion.includes("-"), false, "a distribution suffix is not part of the kernel release");
});

test("the metadata payload carries no headless tell of its own", () => {
  const metadata = clientHintMetadata(PRODUCT, HOST);
  assert.deepEqual(metadata, {
    brands: clientHintBrands(PRODUCT),
    fullVersionList: clientHintFullVersionList(PRODUCT),
    mobile: false,
    model: "",
    platform: "Linux",
    platformVersion: "6.12.0",
    architecture: "x86",
    bitness: "64",
    wow64: false,
  });
  assert.ok(!JSON.stringify(metadata).includes("Headless"));
});

test("the user agent override makes the request, the hints and navigator tell one story", () => {
  const override = userAgentOverride({ product: PRODUCT, userAgent: HEADLESS_UA }, HOST);
  assert.ok(override, "a browser that names itself gets an override");
  const userAgent = override["userAgent"];
  assert.equal(typeof userAgent, "string");
  assert.ok(!String(userAgent).includes("HeadlessChrome"));
  const metadata = override["userAgentMetadata"] as ReturnType<typeof clientHintMetadata>;
  const major = /Chrome\/(\d+)\./u.exec(String(userAgent))?.[1];
  assert.equal(major, "158");
  for (const brand of clientHintBrands(PRODUCT)) {
    const carried = (metadata["brands"] as { brand: string; version: string }[]).find((entry) => entry.brand === brand.brand);
    assert.ok(carried, `${brand.brand} is in the override`);
    assert.equal(carried.version, brand.version);
  }
  assert.match(String(userAgent), /\bChrome\/158\./u, "the rewritten agent names the browser's own major version");
  assert.equal(override["platform"], undefined, "navigator.platform is left alone rather than guessed");
});

test("a browser that names nothing gets no override at all", () => {
  assert.equal(userAgentOverride({ product: "HeadlessChrome", userAgent: HEADLESS_UA }, HOST), undefined);
  assert.equal(userAgentOverride({ product: PRODUCT, userAgent: "" }, HOST), undefined);
});

test("a screen is always bigger than the window that sits on it", () => {
  assert.deepEqual(screenFor({ width: 1280, height: 800 }), { screenWidth: 1280 + SCREEN_MARGIN, screenHeight: 800 + SCREEN_MARGIN });
  for (const window of [{ width: 200, height: 200 }, { width: 4096, height: 4096 }, { width: 1000.4, height: 700.6 }]) {
    const screen = screenFor(window);
    assert.ok(screen.screenWidth >= window.width + SCREEN_MARGIN);
    assert.ok(screen.screenHeight >= window.height + SCREEN_MARGIN);
    assert.ok(Number.isInteger(screen.screenWidth) && Number.isInteger(screen.screenHeight));
  }
});

test("one metrics payload pins the viewport, its screen and where the window sits", () => {
  assert.deepEqual(deviceMetrics({ width: 1280, height: 800 }, { left: 20, top: 30 }), {
    width: 1280,
    height: 800,
    deviceScaleFactor: 1,
    mobile: false,
    screenWidth: 1280 + SCREEN_MARGIN,
    screenHeight: 800 + SCREEN_MARGIN,
    positionX: 20,
    positionY: 30,
  });
  const unplaced = deviceMetrics({ width: 640, height: 480 });
  assert.equal(unplaced["positionX"], 0, "a window the browser would not place still sits at the screen's corner");
  assert.equal(unplaced["positionY"], 0);
  assert.equal(unplaced["deviceScaleFactor"], 1);
  assert.equal(unplaced["mobile"], false);
  assert.ok(Number(unplaced["screenWidth"]) >= 640);
});

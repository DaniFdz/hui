import assert from "node:assert/strict";
import { test } from "vitest";
import { DEFAULT_SETTINGS, normalizeSettings, type Settings } from "../lib/settings/settings.ts";
import { DEFAULT_DEVICE_APPEARANCE, type DeviceAppearance } from "../lib/appearance/store.ts";
import { STYLES } from "../lib/theme/appearance.ts";
import { SETTINGS_COPY, describePushDevices, describePushTest } from "../lib/settings/pages.ts";
import { NTFY_LINK_FIELD, ntfyFrom, renderNotificationsPage, renderSettingsMainContent, savedNtfyLink, type SettingsProps } from "./settings.ts";
import { readFileSync } from "node:fs";

/** The rendered text, including the value a directive such as `live(checked)` binds. */
function text(value: unknown): string {
  if (Array.isArray(value)) return value.map(text).join("");
  if (value && typeof value === "object" && "strings" in value && "values" in value) {
    const template = value as { strings: readonly string[]; values: unknown[] };
    return template.strings.map((part, index) => part + text(template.values[index])).join("");
  }
  if (value && typeof value === "object" && "values" in value && Array.isArray((value as { values?: unknown }).values)) {
    return text((value as { values: unknown[] }).values);
  }
  return typeof value === "string" || typeof value === "number" || typeof value === "boolean" ? String(value) : "";
}

/** The copy as a literal, so a sentence's own punctuation is never a pattern. */
const literal = (value: string): RegExp => new RegExp(value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"), "u");

const settings = (notifications: Partial<Settings["notifications"]> = {}): Settings => ({
  ...DEFAULT_SETTINGS,
  notifications: { ...DEFAULT_SETTINGS.notifications, ...notifications },
});

function render(overrides: Partial<SettingsProps> = {}): string {
  return text(renderNotificationsPage({
    settings: settings(),
    pushDevice: "ready",
    pushSubscribed: false,
    pushDevices: 0,
    pushStatusError: "",
    onChangeNotifications: () => {},
    onEnablePush: () => {},
    onDisablePush: () => {},
    onTestPush: () => {},
    ...overrides,
  } as SettingsProps));
}

test("a device that can subscribe offers the switch, the enable button and the device count", () => {
  const result = render({ pushDevices: 2 });
  assert.match(result, /This device/);
  assert.match(result, literal(SETTINGS_COPY.push.labels.toggle), "the switch is labelled in words");
  assert.match(result, literal(SETTINGS_COPY.push.states.ready));
  assert.match(result, /class="btn primary" @click=>Enable on this device</u, "a ready, unsubscribed device is offered the enable button");
  assert.doesNotMatch(result, /Disable on this device/u);
  assert.match(result, /2 devices are subscribed\./u);
  assert.match(result, literal(SETTINGS_COPY.push.labels.test));
  assert.match(result, literal(SETTINGS_COPY.push.fallback), "the ntfy fallback is named beside it");
});

test("the in-app popover has its own switch, named for what it does and independent of push", () => {
  const result = render();
  assert.match(result, /A popover in the app/u);
  assert.match(result, /Show a popover/u);
  assert.match(result, /independent of push delivery/u);
});

test("every state this page can be in renders its own copy and never a button it cannot honour", () => {
  const subscribed = render({ pushSubscribed: true });
  assert.match(subscribed, literal(SETTINGS_COPY.push.states.subscribed));
  assert.match(subscribed, /class="btn" @click=>Disable on this device</u, "a subscribed device is offered the way out");
  assert.doesNotMatch(subscribed, /Enable on this device/u);

  const ios = render({ pushDevice: "ios-not-installed" });
  assert.match(ios, /Share → Add to Home Screen, then open HUI from the Home Screen and enable notifications here/u, "the exact iOS steps");
  assert.match(ios, /class="btn" disabled>Enable on this device</u, "Safari outside the Home Screen cannot subscribe");

  const insecure = render({ pushDevice: "insecure" });
  assert.match(insecure, /Web Push needs a secure address\. Open HUI over HTTPS/u);
  assert.match(insecure, /class="btn" disabled>Enable on this device</u);

  const unsupported = render({ pushDevice: "unsupported" });
  assert.match(unsupported, /This browser cannot receive Web Push\./u);
  assert.match(unsupported, /class="btn" disabled>Enable on this device</u);

  // A browser whose operator blocked notifications says so and offers nothing to click: the site settings are the only
  // way back, and the control that would fail is rendered disabled rather than inviting the click.
  const blocked = render({ pushDevice: "blocked" });
  assert.match(blocked, literal(SETTINGS_COPY.push.states.blocked));
  assert.match(blocked, /Allow notifications for HUI there, then reload HUI and enable this device/u);
  assert.match(blocked, /class="btn" disabled>Enable on this device</u);
  for (const result of [ios, insecure, unsupported, blocked]) assert.doesNotMatch(result, /Disable on this device/u);
});

test("the switch carries the saved setting and the contact field the saved subject", () => {
  assert.match(render({ settings: settings({ push: { enabled: false, subject: "" } }) }), /\.checked=false/u);
  assert.match(render({ settings: settings({ push: { enabled: true, subject: "" } }) }), /\.checked=true/u);
  const contact = render({ settings: settings({ push: { enabled: true, subject: "mailto:ops@example.com" } }) });
  assert.match(contact, /name="subject"[^>]*\.value="mailto:ops@example\.com"/u);
  assert.match(contact, /aria-label="Push contact"/u);
  assert.match(contact, /The address a push service may use to reach you/u);
  assert.match(
    render({ settings: settings({ push: { enabled: true, subject: "" } }) }),
    /aria-label="Push contact"[^>]*\.value=""[\s\S]*?placeholder=/u,
    "an empty subject binds nothing",
  );
});

test("the section comes before Phone (ntfy), which calls itself the fallback", () => {
  const result = render();
  assert.ok(result.indexOf(SETTINGS_COPY.push.labels.toggle) < result.indexOf("Phone (ntfy)"), "This device leads");
  assert.match(result, /The fallback: HUI publishes each notification to this topic/u);
  // The page's own notes are the one notice state, not a second kind of paragraph beside it.
  assert.match(
    result,
    /data-settings-state="notice"[^>]*>Phone \(ntfy\) stays the fallback/u,
    "the fallback note is the shared notice slot",
  );
});

test("the count and the test push report what the gateway answered, not what it hoped", () => {
  assert.equal(describePushDevices(undefined), "Reading the subscribed devices…");
  assert.equal(describePushDevices(0), "No device is subscribed.");
  assert.equal(describePushDevices(1), "1 device is subscribed.");
  assert.equal(describePushDevices(3), "3 devices are subscribed.");
  assert.match(render({ pushDevices: undefined }), /Reading the subscribed devices…/u);
  assert.match(render({ pushStatusError: "Could not read this gateway's push state." }), /Could not read this gateway's push state\./u);

  assert.equal(describePushTest(2, 2), "The test push went to 2 devices.");
  assert.equal(describePushTest(1, 1), "The test push went to 1 device.");
  assert.equal(describePushTest(1, 3), "The test push went to 1 device of 3.");
  assert.equal(describePushTest(0, 2), SETTINGS_COPY.push.noAccept);
  assert.equal(describePushTest(0, 0), SETTINGS_COPY.push.noDevices);
});

test("every page this file renders opens with its own intro", () => {
  // The page-anatomy contract: a page's first element is its introduction, so the sections that follow are read against
  // it. `workers` is the exception while its element splits its own description, and the worktrees page draws its intro
  // from worktrees.ts, which owns that page.
  const pages = [
    "appearance", "notifications", "connection", "integrations", "tools", "tool-catalog", "models", "plugins",
    "skills", "memory", "security", "diagnostics", "extensions", "automation",
  ] as const;
  const loaded = {
    settings: settings(),
    appearance: DEFAULT_DEVICE_APPEARANCE,
    previews: [],
    themeId: "claw",
    variant: "dark",
    pi: {
      settings: { path: "/pi/settings.json", exists: true, resources: [], skillRoots: [] },
      model: { authenticated: [], catalog: [] },
      skills: [],
      diagnostics: [],
    },
    piLoading: false,
    piError: "",
    health: undefined,
    healthError: "",
    power: undefined,
    workspaces: { memory: [] },
    workspaceError: "",
    observability: { debug: { platform: "darwin", node: "22", eventCount: 0 }, retention: { maximum: 300 }, usage: { totalTokens: 0 } },
    observabilityError: "",
    gateways: [],
    pushDevice: "ready",
    pushSubscribed: false,
    pushDevices: 0,
    pushStatusError: "",
    importNote: "",
    importFailed: false,
    appearanceSaveFailed: false,
    automation: undefined,
    automationError: "",
    sessions: [],
    canOpenExtensionPanel: false,
    piRemoveCandidate: "",
  } as unknown as SettingsProps;
  for (const page of pages) {
    // The page div's own attributes come first, so the intro is what follows it.
    const pageMarkup = text(renderSettingsMainContent({ ...loaded, page })).split('data-testid="settings-page"')[1] ?? "";
    assert.match(pageMarkup, /^>\s*<p class="settings-page__intro">[^<]+<\/p>/u, `${page} opens with its intro`);
  }
  // The pages whose copy the catalogue owns show that copy, not a second wording beside it.
  const catalogued = [
    "appearance", "connection", "integrations", "plugins", "memory", "security", "diagnostics", "extensions",
  ] as const;
  for (const page of catalogued) {
    const intro = SETTINGS_COPY.intros[page];
    assert.ok(intro, `${page} has intro copy`);
    const pageMarkup = text(renderSettingsMainContent({ ...loaded, page })).split('data-testid="settings-page"')[1] ?? "";
    assert.match(
      pageMarkup,
      new RegExp(`^>\\s*<p class="settings-page__intro">${literal(intro).source}</p>`, "u"),
      `${page} opens with the copy the catalogue holds`,
    );
  }
});

test("the Fallback models row renders ordered catalog names with their refs, and omits duplicate refs for unlisted models", () => {
  const page = (fallbacks: string[]) => text(renderSettingsMainContent({
    settings: { ...settings(), models: { ...DEFAULT_SETTINGS.models, fallback: fallbacks[0] ?? "", fallbacks } },
    page: "models",
    pi: {
      settings: { path: "/pi/settings.json", exists: true, resources: [], skillRoots: [] },
      model: { authenticated: [], catalog: [{ provider: "hui-e2e", id: "anthropic/claude-opus-5-5", name: "Opus fixture" }] },
      skills: [],
      diagnostics: [],
    },
  } as unknown as SettingsProps));
  assert.doesNotMatch(page([]), /class="settings-fallback-list__items"/u);
  const withCatalog = page(["hui-e2e/anthropic/claude-opus-5-5", "openai/gone-from-the-catalog"]);
  assert.match(withCatalog, /class="settings-fallback-list__label">Opus fixture<\/span>\s*<span class="settings-fallback-list__ref">hui-e2e\/anthropic\/claude-opus-5-5<\/span>/u);
  assert.match(withCatalog, /class="settings-fallback-list__label">openai\/gone-from-the-catalog<\/span>/u, "a ref the catalog does not hold stays readable");
  assert.doesNotMatch(withCatalog, /class="settings-fallback-list__ref">openai\/gone-from-the-catalog<\/span>/u, "unlisted refs are not duplicated");
});

test("notifications settings normalize the push switch and its optional subject", () => {
  assert.equal(normalizeSettings({}).notifications.push.enabled, false, "no old settings file starts pushing");
  assert.equal(normalizeSettings({}).notifications.push.subject, "");
  assert.deepEqual(normalizeSettings({ notifications: { push: { enabled: true, subject: " mailto:a@b.c " } } }).notifications.push, { enabled: true, subject: "mailto:a@b.c" });
  assert.deepEqual(normalizeSettings({ notifications: { push: { enabled: true, subject: "not an address" } } }).notifications.push, { enabled: true, subject: "" });
});

test("a link the operator just picked wins over the value of the last render", () => {
  // The picker is not a form control and its save is async: Save or Send test tapped straight after a pick must
  // read the pick, not the render that preceded it.
  assert.equal(savedNtfyLink("phone", "web"), "phone");
  assert.equal(savedNtfyLink("desktop", "web"), "desktop");
  assert.equal(savedNtfyLink(undefined, "phone"), "phone", "no pick keeps the saved link");
  assert.equal(savedNtfyLink("nonsense", "desktop"), "web", "an unknown value normalizes to Browser");
  // The pick is recorded on the form before the save starts, so the next handler reads it.
  const source = readFileSync(new URL("./settings.ts", import.meta.url), "utf8");
  assert.match(
    source,
    new RegExp(`onChangeTarget:[\\s\\S]{0,400}?form\\.dataset\\[NTFY_LINK_FIELD\\] = link[\\s\\S]{0,200}?props\\.onSaveNtfy`, "u"),
    "the pick lands on the form before the save is started",
  );
  assert.match(source, /ntfyFrom\(new FormData\(form\), form\.dataset\[NTFY_LINK_FIELD\], rendered\)/u, "the form reads the pick, not the render");
  // The exact order the browser takes: pick "HUI on my phone", then Save before the save re-renders the page.
  const fields = { get: (name: string) => (name === "server" ? "https://ntfy.sh" : name === "topic" ? "hui-e2e-topic" : null) };
  assert.deepEqual(ntfyFrom(fields, "phone", "web"), { server: "https://ntfy.sh", topic: "hui-e2e-topic", link: "phone" });
  assert.deepEqual(ntfyFrom(fields, undefined, "web"), { server: "https://ntfy.sh", topic: "hui-e2e-topic", link: "web" });
  assert.equal(NTFY_LINK_FIELD, "ntfyLink");
});

type PickerParams = {
  id?: string;
  label: string;
  value: string | null;
  options: readonly { value: string; label: string; description?: string }[];
  onChange?: (value: string) => void;
};

/** The pickers a page draws, in render order: the params each `hui-select-picker` is handed. */
function pickers(value: unknown, found: PickerParams[] = []): PickerParams[] {
  if (Array.isArray(value)) {
    value.forEach((item) => pickers(item, found));
    return found;
  }
  if (!value || typeof value !== "object" || !("strings" in value && "values" in value)) return found;
  const template = value as { strings: readonly string[]; values: readonly unknown[] };
  template.strings.forEach((part, index) => {
    const bound = template.values[index];
    if (part.includes(".params=") && bound && typeof bound === "object" && "label" in bound) found.push(bound as PickerParams);
    pickers(bound, found);
  });
  return found;
}

/** The Appearance page for a device, with the patches its controls hand to `onChangeAppearance` collected. */
function appearancePage(appearance: DeviceAppearance = DEFAULT_DEVICE_APPEARANCE) {
  const patches: Partial<DeviceAppearance>[] = [];
  const page = renderSettingsMainContent({
    page: "appearance",
    settings: settings(),
    appearance,
    previews: [],
    themeId: "claw",
    variant: "dark",
    appearanceSaveFailed: false,
    importNote: "",
    importFailed: false,
    saveFailed: false,
    onChangeAppearance: (patch: Partial<DeviceAppearance>) => patches.push(patch),
  } as unknown as SettingsProps);
  return { page, patches, markup: text(page) };
}

test("Appearance opens on its Style, before the Theme, and the picker shows HUI's own look until Grok is chosen", () => {
  const { page, markup } = appearancePage();
  const heading = (name: string) => markup.indexOf(`<h2 class="settings-section__heading">${name}</h2>`);
  assert.ok(heading("Style") > markup.indexOf('<p class="settings-page__intro">'), "the intro still opens the page");
  assert.ok(heading("Style") > 0 && heading("Style") < heading("Theme"), "Style is the first section, ahead of Theme");
  assert.ok(heading("Theme") < heading("Accent") && heading("Accent") < heading("Typography"), "the sections after it keep their order");
  assert.match(markup, /<span class="settings-row__title">Style<\/span><span class="settings-row__desc">Type, corners and label voice\. Colors, theme and accent stay as you set them\.<\/span>/u);

  const [style, ...rest] = pickers(page);
  assert.ok(style, "the page draws a Style picker");
  assert.equal(style.label, "Style", "its accessible name is Style: and the chosen row");
  assert.equal(style.id, "settings-style");
  assert.equal(style.value, "hui");
  assert.deepEqual(
    style.options,
    STYLES.map(({ id, label, note }) => ({ value: id, label, description: note })),
    "one row per style, each with what it does",
  );
  assert.deepEqual(style.options.map(({ label }) => label), ["HUI", "Grok"]);
  assert.ok(rest.every((picker) => picker.label !== "Style"), "and it is the only one");
  assert.equal(pickers(page)[0], style, "it is the first picker on the page");
});

test("choosing Grok hands the page its patch, and choosing HUI again restores only the faces Grok set", () => {
  const device = appearancePage();
  const chooseOnDevice = (value: string) => pickers(device.page).find((picker) => picker.id === "settings-style")?.onChange?.(value);
  chooseOnDevice("grok");
  assert.deepEqual(device.patches, [{ style: "grok", fontUi: "space-grotesk", fontChat: "geist" }]);

  const grok = appearancePage({ ...DEFAULT_DEVICE_APPEARANCE, style: "grok", fontUi: "space-grotesk", fontChat: "geist" });
  const picker = pickers(grok.page).find((candidate) => candidate.id === "settings-style");
  assert.equal(picker?.value, "grok", "a device on Grok shows Grok");
  picker?.onChange?.("hui");
  assert.deepEqual(grok.patches, [{ style: "hui", fontUi: "instrument-sans", fontChat: "instrument-sans" }]);

  // A face the device changed on Grok stays when it leaves, and a value this build does not know is HUI's own.
  const changed = appearancePage({ ...DEFAULT_DEVICE_APPEARANCE, style: "grok", fontUi: "lora", fontChat: "geist" });
  pickers(changed.page).find((candidate) => candidate.id === "settings-style")?.onChange?.("paper");
  assert.deepEqual(changed.patches, [{ style: "hui", fontUi: "lora", fontChat: "instrument-sans" }]);
});

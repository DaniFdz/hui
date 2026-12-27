import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { test } from "vitest";

import { DEFAULT_SETTINGS, normalizeBranchPrefix, normalizeCalls, normalizeSettings, normalizeVoice } from "./settings.ts";

test("round-trips a complete file", () => {
  assert.deepEqual(
    normalizeSettings({
      name: "build-box",
      branchPrefix: "team/",
      chat: { toolMarks: { pup: "🐶" }, toolIcons: { git: "github.svg" } },
    }),
    {
      ...DEFAULT_SETTINGS,
      name: "build-box",
      branchPrefix: "team/",
      chat: { toolMarks: { pup: "🐶" }, toolIcons: { git: "github.svg" } },
    },
  );
});

test("this device's appearance is not the gateway's to store", () => {
  // A file written before the move still carries them: they are dropped rather than read back into the client.
  const settings = normalizeSettings({
    theme: "catppuccin", themeMode: "dark", accent: "#a78bfa", fontUi: "geist", fontChat: "lora",
    fontTerminal: "MesloLGS NF", textScale: 125,
    chat: { messageWidth: "wide", sendShortcut: "modifierEnter", githubEmbeds: false, datadogEmbeds: false },
  });
  assert.deepEqual(settings, DEFAULT_SETTINGS);
  for (const key of ["theme", "themeMode", "accent", "fontUi", "fontChat", "fontTerminal", "textScale", "typeface"]) {
    assert.equal(key in settings, false, key);
  }
  assert.deepEqual(Object.keys(settings.chat), ["toolMarks", "toolIcons"]);
});

test("normalizes HUI-owned profile and labs", () => {
  const settings = normalizeSettings({
    profileName: "  Alex  ", profileHandle: " @alex ",
    labs: { denseObservability: true, detailedDebug: "yes", factory: true },
  });
  assert.equal(settings.profileName, "Alex");
  assert.equal(settings.profileHandle, "@alex");
  assert.deepEqual(settings.labs, { denseObservability: true, detailedDebug: false, factory: true });
});

test("a gateway name is trimmed and bounded, and empty means the machine's hostname", () => {
  assert.equal(DEFAULT_SETTINGS.name, "");
  assert.equal(normalizeSettings({}).name, "", "no saved name at all");
  assert.equal(normalizeSettings({ name: "  build-box  " }).name, "build-box");
  assert.equal(normalizeSettings({ name: "   " }).name, "", "whitespace is not a name");
  assert.equal(normalizeSettings({ name: "x".repeat(80) }).name, "x".repeat(60), "bounded to 60 characters");
  assert.equal(normalizeSettings({ name: "a".repeat(60) }).name, "a".repeat(60), "60 characters still fit");
  for (const name of [42, null, ["build-box"], { name: "build-box" }]) {
    assert.equal(normalizeSettings({ name }).name, "", JSON.stringify(name));
  }
  assert.equal(normalizeSettings(normalizeSettings({ name: " build-box " })).name, "build-box", "round-trips");
});

test("codemode is on unless explicitly switched off", () => {
  assert.deepEqual([undefined, {}, { codemode: "off" }, { codemode: { enabled: "no" } }, { codemode: { enabled: false } }]
    .map((raw) => normalizeSettings(raw).codemode.enabled), [true, true, true, true, false]);
});

test("the question timeout is Off unless one of its choices is saved", () => {
  assert.deepEqual(DEFAULT_SETTINGS.questions, { timeoutMinutes: 0 });
  for (const questions of [undefined, null, 10, [], { timeoutMinutes: "10" }, { timeoutMinutes: 7 }, { timeoutMinutes: -5 }, { timeoutMinutes: 120 }]) {
    assert.equal(normalizeSettings({ questions }).questions.timeoutMinutes, 0, JSON.stringify(questions));
  }
  for (const timeoutMinutes of [5, 10, 15, 30, 60]) {
    assert.deepEqual(normalizeSettings(JSON.parse(JSON.stringify(normalizeSettings({ questions: { timeoutMinutes } })))).questions, { timeoutMinutes }, "round-trips");
  }
});

test("the managed browser is on and headless unless explicitly changed, and mirrors nothing", () => {
  assert.deepEqual(DEFAULT_SETTINGS.browser, { enabled: true, headless: true, executablePath: "", mirrorState: false, allowedOrigins: [] });
  assert.deepEqual(normalizeSettings({}).browser, DEFAULT_SETTINGS.browser);
  assert.deepEqual(normalizeSettings({ browser: { enabled: "no", headless: 0, executablePath: 7 } }).browser, DEFAULT_SETTINGS.browser);
  assert.equal(normalizeSettings({ browser: { mirrorState: "yes" } }).browser.mirrorState, false, "only an explicit true turns mirroring on");
  assert.equal(normalizeSettings({ browser: { mirrorState: true } }).browser.mirrorState, true);
  assert.deepEqual(
    normalizeSettings({ browser: { enabled: false, headless: false, executablePath: "  /Applications/Brave Browser.app  " } }).browser,
    { enabled: false, headless: false, executablePath: "/Applications/Brave Browser.app", mirrorState: false, allowedOrigins: [] },
  );
  assert.equal(normalizeSettings({ browser: { executablePath: "/usr/bin/chrome\n--flag" } }).browser.executablePath, "");
  assert.equal(normalizeSettings({ browser: { executablePath: `/${"x".repeat(5_000)}` } }).browser.executablePath, "");
});

test("VS Code settings: the old opt-in switch is kept as saved, the path as typed, a provider and a license time", () => {
  const empty = { enabled: false, executable: "", provider: "auto", licenseAcceptedAt: "" };
  assert.deepEqual(DEFAULT_SETTINGS.vscode, empty);
  assert.deepEqual(normalizeSettings({}).vscode, empty);
  assert.deepEqual(normalizeSettings({ vscode: { enabled: "yes", executable: 7, provider: "vim", licenseAcceptedAt: "yesterday" } }).vscode, empty);
  // A file saved by the opt-in VS Code view: read unchanged, with the new fields at their defaults.
  assert.deepEqual(
    normalizeSettings({ vscode: { enabled: true, executable: "  /nix/store/abc-openvscode-server/bin/openvscode-server  " } }).vscode,
    { enabled: true, executable: "/nix/store/abc-openvscode-server/bin/openvscode-server", provider: "auto", licenseAcceptedAt: "" },
  );
  assert.equal(normalizeSettings({ vscode: { executable: "/usr/bin/openvscode-server\n--flag" } }).vscode.executable, "");
  assert.equal(normalizeSettings({ vscode: { executable: `/${"x".repeat(5_000)}` } }).vscode.executable, "");
  for (const provider of ["auto", "configured", "desktop", "managed", "path"]) {
    assert.equal(normalizeSettings({ vscode: { provider } }).vscode.provider, provider);
  }
  assert.equal(normalizeSettings({ vscode: { licenseAcceptedAt: "2026-10-09T08:00:00.000Z" } }).vscode.licenseAcceptedAt, "2026-10-09T08:00:00.000Z");
  const saved = { enabled: true, executable: "/x", provider: "desktop", licenseAcceptedAt: "2026-10-09T08:00:00.000Z" };
  assert.deepEqual(normalizeSettings(normalizeSettings({ vscode: saved })).vscode, saved, "round-trips");
});

test("keeping the Mac awake is opt-out and lid-close prevention is never saved", () => {
  assert.deepEqual(normalizeSettings({}).power, { keepAwake: true });
  assert.deepEqual(normalizeSettings({ power: { keepAwake: "no" } }).power, { keepAwake: true });
  assert.deepEqual(normalizeSettings({ power: { keepAwake: false, lidAwake: true } }).power, { keepAwake: false });
});

test("a tool's own marks and icons stay on the gateway, where their files are", () => {
  assert.deepEqual(normalizeSettings({ chat: { toolMarks: { pup: "🐶" }, toolIcons: { git: "github.svg" } } }).chat, {
    toolMarks: { pup: "🐶" },
    toolIcons: { git: "github.svg" },
  });
  assert.deepEqual(normalizeSettings({ chat: { toolMarks: { pup: "" }, toolIcons: { git: "a/b.svg" } } }).chat, DEFAULT_SETTINGS.chat);
});

test("drops the retired dashboard widget preference from legacy files", () => {
  const settings = normalizeSettings({ dashboardWidgets: ["gateway", "usage"] });
  assert.equal("dashboardWidgets" in settings, false);
});

// settings.json is meant to be hand-editable, and both the server and the
// client read it, so anything unexpected has to land on a default rather than
// reaching CSS or a lookup.
test("fills in what a partial file leaves out", () => {
  assert.deepEqual(normalizeSettings({ name: "build-box" }), {
    ...DEFAULT_SETTINGS,
    name: "build-box",
  });
  assert.deepEqual(normalizeSettings({}), DEFAULT_SETTINGS);
});

test("rejects junk in every field", () => {
  assert.deepEqual(normalizeSettings(null), DEFAULT_SETTINGS);
  assert.deepEqual(normalizeSettings("nope"), DEFAULT_SETTINGS);
  assert.deepEqual(normalizeSettings([]), DEFAULT_SETTINGS);
  assert.deepEqual(
    normalizeSettings({ name: 42, branchPrefix: {}, chat: "nope", labs: [] }),
    DEFAULT_SETTINGS,
  );
});

test("disabled skills keep bounded stable identities and discard malformed entries", () => {
  assert.deepEqual(normalizeSettings({
    disabledSkills: [
      { name: "pdf", path: "/skills/pdf/SKILL.md" },
      { name: "duplicate", path: "/skills/pdf/SKILL.md" },
      { name: "", path: "/skills/empty/SKILL.md" },
      { name: "bad", path: "/skills/bad\npath" },
      "not-an-entry",
    ],
  }).disabledSkills, [{ name: "pdf", path: "/skills/pdf/SKILL.md" }]);
});

test("disabled plugins keep opaque resource identities and discard malformed entries", () => {
  assert.deepEqual(normalizeSettings({
    disabledPlugins: [
      { id: "0123456789abcdef01234567", name: "review-tools", kind: "package" },
      { id: "0123456789abcdef01234567", name: "duplicate", kind: "extension" },
      { id: "not-an-id", name: "bad", kind: "package" },
      { id: "fedcba9876543210fedcba98", name: "", kind: "extension" },
    ],
  }).disabledPlugins, [
    { id: "0123456789abcdef01234567", name: "review-tools", kind: "package" },
  ]);
});

test("normalizes a safe worktree branch prefix", () => {
  assert.equal(normalizeBranchPrefix("developer"), "developer/");
  assert.equal(normalizeBranchPrefix(" team/feature/ "), "team/feature/");
  for (const prefix of ["", "/feature", "feature//nested", "../escape", "bad prefix", "topic.lock/"]) {
    assert.equal(normalizeBranchPrefix(prefix), "feature/");
  }
});

test("voice mode keeps a known voice, language, speed and pause, and defaults anything else", () => {
  assert.deepEqual(normalizeVoice(undefined), { voice: "", language: "", speed: 1.05, pause: 0.8 });
  assert.deepEqual(normalizeVoice({ voice: "supertonic-F2", language: "de", speed: 1.25, pause: 1.2 }), { voice: "supertonic-F2", language: "de", speed: 1.25, pause: 1.2 });
  for (const bad of [{ voice: "not a voice!", language: "Spanish", speed: 9, pause: 0 }, { voice: 4, language: 7, speed: "fast", pause: -1 }]) {
    assert.deepEqual(normalizeVoice(bad), { voice: "", language: "", speed: 1.05, pause: 0.8 });
  }
  assert.deepEqual(normalizeVoice({ speed: 1.234, pause: 0.999 }), { voice: "", language: "", speed: 1.23, pause: 1 });
});

test("settings saved while HUI had VoiceStudio load, and the next save leaves its fields out", () => {
  const older = normalizeSettings({ profileName: "Dani", voice: { sendNotesImmediately: true }, calls: { engine: "voicestudio", voice: "sol" } });
  assert.deepEqual(older.voice, DEFAULT_SETTINGS.voice, "the voice-notes switch is gone; the voice preferences are defaults");
  assert.deepEqual(older.calls, { voice: "sol" }, "the engine is gone; the default call voice stays");
  assert.equal(older.profileName, "Dani");
  assert.doesNotMatch(JSON.stringify(older), /sendNotesImmediately|engine|voicestudio/u, "what the gateway writes back");
});

test("calls take Cove unless a known GPT-Live voice is saved", () => {
  assert.deepEqual(DEFAULT_SETTINGS.calls, { voice: "cove" });
  assert.deepEqual(normalizeSettings({}).calls, { voice: "cove" });
  assert.deepEqual(normalizeSettings({ calls: { voice: "Juniper" } }).calls, { voice: "juniper" });
  for (const calls of [{ voice: "alloy" }, "gpt-live", null, [], { voice: 3 }]) {
    assert.deepEqual(normalizeSettings({ calls }).calls, { voice: "cove" }, JSON.stringify(calls));
  }
  assert.deepEqual(normalizeCalls({ voice: "marin" }), { voice: "cove" }, "a public-API voice is not one of the route's");
});

test("ordered fallbacks deduplicate, keep valid refs, and mirror the first entry into fallback", () => {
  const models = (models: unknown) => normalizeSettings({ models }).models;
  assert.deepEqual(models({ primary: "openai/gpt", fallback: "anthropic/sonnet" }), {
    primary: "openai/gpt", fallback: "anthropic/sonnet", fallbacks: ["anthropic/sonnet"], utility: "", thinking: "", retryAttempts: 3, routes: [],
  }, "legacy single fallback migrates into fallbacks");
  assert.deepEqual(models({ primary: "", fallbacks: ["anthropic/sonnet", "openai/gpt", "anthropic/sonnet", "bad"] }), {
    primary: "", fallback: "anthropic/sonnet", fallbacks: ["anthropic/sonnet", "openai/gpt"], utility: "", thinking: "", retryAttempts: 3, routes: [],
  }, "fallbacks keeps unique valid refs and syncs fallback to the first entry");
});

test("the default reasoning is a PI level, or PI's own default when unset", () => {
  assert.equal(DEFAULT_SETTINGS.models.thinking, "");
  assert.equal(normalizeSettings({}).models.thinking, "");
  assert.equal(normalizeSettings({ models: { thinking: "high" } }).models.thinking, "high");
  assert.equal(normalizeSettings({ models: { thinking: "max" } }).models.thinking, "max");
  for (const thinking of ["ultra", "turbo", " high ", 3, null]) {
    assert.equal(normalizeSettings({ models: { thinking } }).models.thinking, "", JSON.stringify(thinking));
  }
  assert.deepEqual(normalizeSettings(normalizeSettings({ models: { thinking: "xhigh" } })).models.thinking, "xhigh", "round-trips");
});

test("the ntfy relay keeps a capability topic, repairs a malformed server and a malformed link", () => {
  const normalize = (ntfy: unknown) => normalizeSettings({ notifications: { ntfy } }).notifications.ntfy;
  assert.deepEqual(normalize(undefined), { server: "https://ntfy.sh", topic: "", link: "web" }, "no relay until a topic is set, and a tap opens the browser");
  assert.deepEqual(normalize({ topic: " hui-abc_123 " }), { server: "https://ntfy.sh", topic: "hui-abc_123", link: "web" });
  assert.deepEqual(normalize({ server: "https://ntfy.example.com/", topic: "a".repeat(64) }), { server: "https://ntfy.example.com", topic: "a".repeat(64), link: "web" });
  assert.deepEqual(normalize({ server: "http://127.0.0.1:8080/hui", topic: "phone" }), { server: "http://127.0.0.1:8080/hui", topic: "phone", link: "web" }, "a self-hosted base path stays");
  for (const server of ["", "not a url", "ftp://ntfy.sh", "https://user:pass@ntfy.sh", "https://ntfy.sh/?q=1", "https://ntfy.sh/#a", "x".repeat(2_100)]) {
    assert.equal(normalize({ server, topic: "phone" }).server, "https://ntfy.sh", JSON.stringify(server));
  }
  for (const topic of ["", "has space", "slash/name", "x".repeat(65), 42, null]) {
    assert.equal(normalize({ server: "https://ntfy.sh", topic }).topic, "", JSON.stringify(topic));
  }
  // What a tap opens is one of the two apps or the browser; anything else is the browser, which every device can open.
  for (const link of ["phone", "desktop"]) {
    assert.equal(normalize({ server: "https://ntfy.sh", topic: "phone", link }).link, link);
  }
  for (const link of ["app", "WEB", "ios", "", 42, null, ["phone"]]) {
    assert.equal(normalize({ server: "https://ntfy.sh", topic: "phone", link }).link, "web", JSON.stringify(link));
  }
  assert.deepEqual(normalize(normalize({ server: "https://ntfy.example.com/", topic: "phone", link: "phone" })), { server: "https://ntfy.example.com", topic: "phone", link: "phone" }, "round-trips");
});

test("a push subject must name an address a push service can use", () => {
  const push = (subject: unknown) => normalizeSettings({ notifications: { push: { subject } } }).notifications.push.subject;
  assert.equal(push("mailto:ops@example.com"), "mailto:ops@example.com");
  assert.equal(push("https://example.com/push"), "https://example.com/push");
  // An https: claim needs a host and no credentials: `https://` alone names nobody, and one that carries a user and a
  // password in front of the host is not an address a push service may use either.
  for (const subject of ["https://", "https://user:pass@example.com", "mailto:no-at-sign", "ftp://example.com", "https://exa mple.com", "not a url", 42]) {
    assert.equal(push(subject), "", JSON.stringify(subject));
  }
});

const fixtures: { input: unknown; expected: ReturnType<typeof normalizeSettings> }[] = JSON.parse(readFileSync(new URL("./settings.fixture.json", import.meta.url), "utf8"));

test("settings preserves the shared runtime fixtures", () => {
  for (const fixture of fixtures) {
    assert.deepEqual(normalizeSettings(fixture.input), fixture.expected);
  }
  assert.deepEqual(DEFAULT_SETTINGS, fixtures.find((fixture) => fixture.input === null)!.expected);
});

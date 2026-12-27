import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";

import { readHuiSettingsAt, normalizeSettings, normalizeVoice, DEFAULT_SETTINGS } from "./hui-settings.ts";

test("reads normalized disabled skill preferences without touching PI settings", async () => {
  const directory = await mkdtemp(join(tmpdir(), "hui-settings-"));
  const path = join(directory, "settings.json");
  await writeFile(path, JSON.stringify({
    disabledSkills: [{ name: "review", path: "/skills/review/SKILL.md" }],
  }));
  const settings = await readHuiSettingsAt(path);
  assert.deepEqual(settings.disabledSkills, [{ name: "review", path: "/skills/review/SKILL.md" }]);
});

test("missing HUI settings use defaults", async () => {
  const directory = await mkdtemp(join(tmpdir(), "hui-settings-"));
  assert.deepEqual((await readHuiSettingsAt(join(directory, "missing.json"))).disabledSkills, []);
  assert.deepEqual((await readHuiSettingsAt(join(directory, "missing.json"))).models, {
    primary: "",
    fallback: "",
    fallbacks: [],
    utility: "",
    thinking: "",
    retryAttempts: 3,
    routes: [],
  });
});

test("normalizes HUI-owned model routes", async () => {
  const directory = await mkdtemp(join(tmpdir(), "hui-settings-"));
  const path = join(directory, "settings.json");
  await writeFile(path, JSON.stringify({
    models: {
      primary: " openai/gpt-5.6-luna ",
      fallback: "anthropic/claude-haiku-4-5",
      utility: "not-a-model",
    },
  }));
  assert.deepEqual((await readHuiSettingsAt(path)).models, {
    primary: "openai/gpt-5.6-luna",
    fallback: "anthropic/claude-haiku-4-5",
    fallbacks: ["anthropic/claude-haiku-4-5"],
    utility: "",
    thinking: "",
    retryAttempts: 3,
    routes: [],
  });
});

test("a stored legacy fallback migrates into ordered fallbacks even without a primary", async () => {
  const directory = await mkdtemp(join(tmpdir(), "hui-settings-"));
  const path = join(directory, "settings.json");
  await writeFile(path, JSON.stringify({ models: { primary: "", fallback: "anthropic/claude-haiku-4-5" } }));
  assert.deepEqual((await readHuiSettingsAt(path)).models, {
    primary: "",
    fallback: "anthropic/claude-haiku-4-5",
    fallbacks: ["anthropic/claude-haiku-4-5"],
    utility: "",
    thinking: "",
    retryAttempts: 3,
    routes: [],
  });
});

test("a route without a model inherits the caller's model; a malformed one is dropped", () => {
  const settings = normalizeSettings({ models: { routes: [
    { name: "inherit", description: "Runs on its caller's model." },
    { name: "blank", model: "   " },
    { name: "broken", model: "claude-opus-5-5" },
    { name: "pinned", model: "openai/gpt-5.6-luna", thinking: "high" },
  ] } });
  assert.deepEqual(settings.models.routes, [
    { name: "inherit", description: "Runs on its caller's model.", model: "" },
    { name: "blank", description: "", model: "" },
    { name: "pinned", description: "", model: "openai/gpt-5.6-luna", thinking: "high" },
  ]);
});

test("the default reasoning keeps a PI level and drops Ultra or an unknown one", async () => {
  const directory = await mkdtemp(join(tmpdir(), "hui-settings-"));
  const path = join(directory, "settings.json");
  const level = async (thinking: unknown) => {
    await writeFile(path, JSON.stringify({ models: { thinking } }));
    return (await readHuiSettingsAt(path)).models.thinking;
  };
  assert.equal(await level(" high "), "", "levels are exact, not trimmed");
  assert.equal(await level("high"), "high");
  assert.equal(await level("max"), "max");
  assert.equal(await level("ultra"), "", "Ultra is the session's own choice, not a default");
  assert.equal(await level("turbo"), "");
  assert.equal(await level(7), "");
});

test("the retry budget is a whole number from 0 to 5 and defaults to 3", async () => {
  const directory = await mkdtemp(join(tmpdir(), "hui-settings-"));
  const path = join(directory, "settings.json");
  const attempts = async (value: unknown) => {
    await writeFile(path, JSON.stringify({ models: { retryAttempts: value } }));
    return (await readHuiSettingsAt(path)).models.retryAttempts;
  };
  assert.equal(await attempts(0), 0);
  assert.equal(await attempts(5.9), 5);
  assert.equal(await attempts(-2), 0);
  assert.equal(await attempts(99), 5);
  assert.equal(await attempts("4"), 4);
  assert.equal(await attempts("many"), 3);
  assert.equal(await attempts(undefined), 3);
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

test("the Software Factory Labs flag is off unless explicitly true", () => {
  assert.equal(DEFAULT_SETTINGS.labs.factory, false);
  assert.equal(normalizeSettings({ labs: { factory: "yes" } }).labs.factory, false);
  assert.equal(normalizeSettings({ labs: { factory: 1 } }).labs.factory, false);
  assert.equal(normalizeSettings({ labs: { factory: true } }).labs.factory, true);
});

test("factory node routes keep bounded node ids and route names, trimming names and capping the map", () => {
  const routes = (nodeRoutes: unknown) => normalizeSettings({ factory: { nodeRoutes } }).factory.nodeRoutes;
  assert.deepEqual(routes(undefined), {});
  assert.deepEqual(routes(null), {});
  assert.deepEqual(routes(["plan"]), {});
  assert.deepEqual(routes({
    plan: " planner ",
    implement: "worker",
    "bad key": "worker",
    "bad/name": "worker",
    "café": "worker",
    ["x".repeat(41)]: "worker",
    review: "",
    pr: "bad route",
    shepherd: 7,
  }), { plan: "planner", implement: "worker" });
  assert.deepEqual(routes({ verify: "vérificateur" }), { verify: "vérificateur" }, "a route name keeps unicode letters");
  const many = Object.fromEntries(Array.from({ length: 70 }, (_, index) => [`node-${index}`, "worker"]));
  assert.deepEqual(Object.keys(routes(many)), Array.from({ length: 64 }, (_, index) => `node-${index}`), "capped at 64 entries");
  const settings = normalizeSettings({ factory: { nodeRoutes: { plan: "planner" } } });
  assert.deepEqual(normalizeSettings(settings).factory.nodeRoutes, { plan: "planner" }, "round-trips");
});

test("voice preferences keep a known voice, language, speed and pause, and default anything else", () => {
  assert.deepEqual(normalizeVoice(undefined), { voice: "", language: "", speed: 1.05, pause: 0.8 });
  assert.deepEqual(normalizeVoice({ voice: "supertonic-F2", language: "de", speed: 1.25, pause: 1.2 }), { voice: "supertonic-F2", language: "de", speed: 1.25, pause: 1.2 });
  for (const bad of [{ voice: "not a voice!", language: "Spanish", speed: 9, pause: 0 }, { voice: 4, language: 7, speed: "fast", pause: -1 }]) {
    assert.deepEqual(normalizeVoice(bad), { voice: "", language: "", speed: 1.05, pause: 0.8 });
  }
  // A file written while VoiceStudio was there keeps loading: its old `voice` keys are not read.
  assert.deepEqual(normalizeVoice({ sendNotesImmediately: true }), { voice: "", language: "", speed: 1.05, pause: 0.8 });
});

const fixtures: { input: unknown; expected: ReturnType<typeof normalizeSettings> }[] = JSON.parse(readFileSync(new URL("./hui-settings.fixture.json", import.meta.url), "utf8"));

test("hui-settings preserves the shared runtime fixtures", () => {
  for (const fixture of fixtures) {
    assert.deepEqual(normalizeSettings(fixture.input), fixture.expected);
  }
  assert.deepEqual(DEFAULT_SETTINGS, fixtures.find((fixture) => fixture.input === null)!.expected);
});

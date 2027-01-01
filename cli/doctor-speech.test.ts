import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, test } from "vitest";

const root = await mkdtemp(join(tmpdir(), "hui-doctor-speech-"));
const config = join(root, "config", "hui");
const settingsFile = join(config, "settings.json");
const botsFile = join(config, "bots.json");
process.env["HOME"] = root;
process.env["XDG_CONFIG_HOME"] = join(root, "config");
afterAll(() => rm(root, { recursive: true, force: true }));
const { speechCheck } = await import("./doctor-speech.ts");
const { runDoctor } = await import("./doctor.ts");

const doctor = () => runDoctor({ installation: { installationRoot: root, packageRoot: root }, checks: [speechCheck], gatewayStatus: async () => ({ status: "stopped" }), lock: (operation) => operation() });
const fix = () => runDoctor({ installation: { installationRoot: root, packageRoot: root }, checks: [speechCheck], fix: true, gatewayStatus: async () => ({ status: "stopped" }), lock: (operation) => operation() });
const write = async (name: string, value: unknown) => { await mkdir(config, { recursive: true }); await writeFile(join(config, name), JSON.stringify(value)); };

test("a fresh state needs nothing and writes no file", async () => {
  const report = await doctor();
  assert.equal(report.ok, true);
  assert.deepEqual(report.checks[0]!.items, []);
  assert.equal(existsSync(config), false);
});

test("obsolete GPT-Live and dictation settings and bot speech fields are reported and removed by --fix without losing anything else", async () => {
  await write("settings.json", {
    profileName: "Dani", calls: { voice: "supertonic-F2" }, dictation: { provider: "whisper-cpp" },
    voice: { voice: "supertonic-F2", language: "de", speed: 1.05, pause: 0.8 }, models: { utility: "openai/mini" },
  });
  await write("bots.json", { version: 1, bots: [
    { id: "a", handle: "ada", name: "Ada", cwd: "/bots/a", sessionId: "s-a", voice: { language: "es", live: "supertonic-F4" } },
    { id: "b", handle: "bob", name: "Bob", cwd: "/bots/b", sessionId: "s-b", voice: { language: "haw", live: "juniper" } },
    { id: "c", handle: "cy", name: "Cy", cwd: "/bots/c", sessionId: "s-c" },
  ] });
  const report = await doctor();
  assert.equal(report.ok, false);
  assert.deepEqual(report.checks[0]!.items.map((item) => [item.id, item.status]), [
    ["settings.calls", "issue"], ["settings.dictation", "issue"],
    ["bots.1.@bob voice.live", "issue"], ["bots.1.@bob voice.language", "issue"],
  ]);
  assert.match(report.checks[0]!.summary, /4 obsolete speech fields/u);

  const fixed = await fix();
  assert.equal(fixed.ok, true);
  assert.equal(fixed.checks[0]!.status, "fixed");
  assert.match(fixed.checks[0]!.summary, /removed 4 obsolete speech fields/u);
  assert.deepEqual(JSON.parse(await readFile(settingsFile, "utf8")), {
    profileName: "Dani", voice: { voice: "supertonic-F2", language: "de", speed: 1.05, pause: 0.8 }, models: { utility: "openai/mini" },
  });
  assert.deepEqual(JSON.parse(await readFile(botsFile, "utf8")).bots, [
    { id: "a", handle: "ada", name: "Ada", cwd: "/bots/a", sessionId: "s-a", voice: { language: "es", live: "supertonic-F4" } },
    { id: "b", handle: "bob", name: "Bob", cwd: "/bots/b", sessionId: "s-b" },
    { id: "c", handle: "cy", name: "Cy", cwd: "/bots/c", sessionId: "s-c" },
  ]);
  assert.equal((await doctor()).ok, true);
});

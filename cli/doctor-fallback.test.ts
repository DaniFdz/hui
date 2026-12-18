/** A stored `models.fallback` that is not the primary: reported, and removed by --fix without losing any other key of
 * the settings document — the fallback is derived from the primary, so a file that names another model is stale. */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, test } from "vitest";

// HUI's directory resolves at import time: never the operator's own.
const root = await mkdtemp(join(tmpdir(), "hui-doctor-fallback-"));
const config = join(root, "config", "hui");
const file = join(config, "settings.json");
process.env["HOME"] = root;
process.env["XDG_CONFIG_HOME"] = join(root, "config");
afterAll(() => rm(root, { recursive: true, force: true }));
const { fallbackCheck } = await import("./doctor-fallback.ts");
const { formatDoctorReport, runDoctor } = await import("./doctor.ts");

const doctor = () => runDoctor({ installation: { installationRoot: root, packageRoot: root }, checks: [fallbackCheck], gatewayStatus: async () => ({ status: "stopped" }), lock: (operation) => operation() });
const fix = () => runDoctor({ installation: { installationRoot: root, packageRoot: root }, checks: [fallbackCheck], fix: true, gatewayStatus: async () => ({ status: "stopped" }), lock: (operation) => operation() });
const write = async (value: unknown) => {
  await mkdir(config, { recursive: true });
  await writeFile(file, JSON.stringify(value));
};
const read = async () => JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;

const STORED = {
  profileName: "Dani",
  name: "build-box",
  models: { primary: "openai/gpt", fallback: "anthropic/sonnet", utility: "openai/tiny", thinking: "high", retryAttempts: 2 },
  notifications: { runFinished: true, ntfy: { topic: "phone" } },
};

test("a gateway with no settings file needs nothing, and the check creates no file", async () => {
  assert.deepEqual(await doctor(), { ok: true, checks: [{ id: "fallback-model", title: "Fallback model", status: "ok", summary: "the fallback model is the primary", items: [], notes: [] }] });
  assert.equal(existsSync(config), false);
});

test("a stored fallback that is not the primary is reported, and the report writes nothing", async () => {
  await write(STORED);
  const report = await doctor();
  assert.equal(report.ok, false);
  assert.equal(report.checks[0]!.summary, "settings.json names a fallback model that is not the primary");
  assert.deepEqual(report.checks[0]!.items.map((item) => [item.id, item.status]), [["models.fallback", "issue"]]);
  assert.match(report.checks[0]!.items[0]!.detail!, /"anthropic\/sonnet".*derived from the primary, "openai\/gpt"/u);
  assert.match(formatDoctorReport(report), /^✗ Fallback model: settings\.json names a fallback model that is not the primary$/mu);
  assert.match(formatDoctorReport(report), /^ {4}• models\.fallback: "anthropic\/sonnet"/mu);
  assert.match(formatDoctorReport(report), /the key stays in the document only for compatibility/u);
  assert.deepEqual(await read(), STORED, "reporting changes nothing");
});

test("--fix removes only the stale key and leaves every other setting as it was", async () => {
  const report = await fix();
  assert.equal(report.ok, true);
  assert.equal(report.checks[0]!.status, "fixed");
  assert.equal(report.checks[0]!.summary, "removed the stored fallback model, which is derived from the primary");
  assert.deepEqual(report.checks[0]!.items.map((item) => [item.id, item.status]), [["models.fallback", "fixed"]]);
  assert.deepEqual(await read(), { ...STORED, models: { primary: "openai/gpt", utility: "openai/tiny", thinking: "high", retryAttempts: 2 } });
  assert.equal((await readFile(file, "utf8")).endsWith("}\n"), true, "written in the gateway's own serialisation");
  assert.deepEqual(await doctor(), { ok: true, checks: [{ id: "fallback-model", title: "Fallback model", status: "ok", summary: "the fallback model is the primary", items: [], notes: [] }] });
});

test("a fallback equal to the primary needs nothing, and --fix writes nothing", async () => {
  const equal = { ...STORED, models: { ...STORED.models, fallback: "openai/gpt" } };
  await write(equal);
  assert.equal((await doctor()).ok, true);
  const before = await readFile(file, "utf8");
  const report = await fix();
  assert.equal(report.checks[0]!.status, "ok");
  assert.deepEqual(report.checks[0]!.items, []);
  assert.equal(await readFile(file, "utf8"), before);
});

test("a stored fallback without a primary contradicts nothing and is not reported", async () => {
  await write({ models: { primary: "", fallback: "anthropic/sonnet" } });
  const report = await doctor();
  assert.equal(report.ok, true);
  assert.deepEqual(report.checks[0]!.items, []);
  assert.equal((await fix()).checks[0]!.status, "ok");
  assert.deepEqual(await read(), { models: { primary: "", fallback: "anthropic/sonnet" } }, "nothing to fix, nothing written");
});

test("a settings.json that does not parse is named rather than overwritten", async () => {
  await writeFile(file, "{ not json");
  const report = await doctor();
  assert.equal(report.ok, false);
  assert.equal(report.checks[0]!.summary, `${file} can't be read`);
  assert.deepEqual(report.checks[0]!.items, []);
  const fixed = await fix();
  assert.equal(fixed.checks[0]!.status, "issue");
  assert.equal(await readFile(file, "utf8"), "{ not json", "the operator's file is not replaced by a guess");
});

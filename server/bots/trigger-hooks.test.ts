/**
 * A trigger's hook URL, kept where a local bot can read it: `trigger-hooks.json` in the bot's own folder, owner-only
 * (`0600`). These tests drive the real file over a temporary bots directory and the real `BotTriggerService` over a
 * temporary store: the triggers tool writes the entry, the URL the file holds answers a listener's report, and
 * rotating, renaming and removing a trigger keep the file true.
 */
import assert from "node:assert/strict";
import { chmod, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "vitest";
import type { BotRecord } from "../bots-format.ts";
import { waitFor } from "../test-support/wait-for.ts";
import { localTriggerHookFiles, TRIGGER_HOOKS_FILE, type TriggerHookEntry } from "./trigger-hooks.ts";
import { triggerStore } from "./triggers-store.ts";
import { BotTriggerService } from "./triggers.ts";

const BASE = "http://127.0.0.1:4180";

function bot(handle: string): BotRecord {
  return { id: `id-${handle}`, handle, name: handle[0]!.toUpperCase() + handle.slice(1), cwd: "/tmp", sessionId: `chat-${handle}`, createdAt: "2026-10-01T00:00:00.000Z", updatedAt: "2026-10-01T00:00:00.000Z" };
}

/** A listener's report as its trigger's URL receives it, parsed. */
const report = (value: unknown): (() => Promise<unknown>) => async () => value;

const entry = (overrides: Partial<TriggerHookEntry> = {}): TriggerHookEntry => ({
  id: "trigger-1", name: "Reviews", url: `${BASE}/__hui/hooks/${"a".repeat(43)}`, ...overrides,
});

async function temporaryDir(t: TestContext, prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  t.onTestFinished(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }));
  return dir;
}

/** A real trigger service over a temporary store, a temporary bots directory and its real hook file. */
async function harness(t: TestContext, options: { hookBase?: () => Promise<string | undefined> } = {}) {
  const dir = await temporaryDir(t, "hui-trigger-hooks-");
  const botsDir = join(dir, "bots");
  const hookFiles = localTriggerHookFiles(botsDir);
  const bots = [bot("ada"), bot("bob")];
  const delivered: { botId: string; text: string }[] = [];
  const service = new BotTriggerService({
    store: triggerStore(join(dir, "bot-triggers.json")),
    bots: {
      list: async () => bots,
      deliver: async (botId, text) => { delivered.push({ botId, text }); return { status: "sent" }; },
    },
    schedule: () => () => undefined,
    resyncMs: 3_600_000,
    hookFiles,
    ...(options.hookBase ? { hookBase: options.hookBase } : {}),
  });
  t.onTestFinished(() => service.stop());
  await service.start();
  return { service, botsDir, hookFiles, delivered, bots };
}

test("a bot's trigger-hooks.json is written in its own folder, owner-only, and reads back as it was written", async (t) => {
  const dir = await temporaryDir(t, "hui-trigger-hooks-file-");
  const files = localTriggerHookFiles(dir);
  assert.deepEqual(await files.read("bot-ada"), [], "a bot with no file has no triggers to report to");

  const one = entry();
  const path = await files.write("bot-ada", [one]);
  assert.equal(path, join(dir, "bot-ada", TRIGGER_HOOKS_FILE), "in the bot's own folder, in HUI's bots directory");
  const info = await stat(path);
  assert.equal(info.mode & 0o777, 0o600, "only its owner may read the URL's token");
  assert.equal((await stat(join(dir, "bot-ada"))).mode & 0o777, 0o700, "in a folder only its owner may enter");
  assert.deepEqual(JSON.parse(await readFile(path, "utf8")), { triggers: [one] }, "the file holds the entries under their key");
  assert.deepEqual(await files.read("bot-ada"), [one], "and reads back as they were written");

  // A second write replaces what was there, and leaves no temporary file behind.
  const two = [one, entry({ id: "trigger-2", name: "Pings", url: `${BASE}/__hui/hooks/${"b".repeat(43)}` })];
  await files.write("bot-ada", two);
  assert.deepEqual(await files.read("bot-ada"), two);
  assert.deepEqual(await readdir(join(dir, "bot-ada")), [TRIGGER_HOOKS_FILE], "no half-written file is left in the folder");

  // A file HUI can't read is no trigger's report rather than a failure to wake the bot at all.
  await writeFile(path, "{not json", "utf8");
  assert.deepEqual(await files.read("bot-ada"), [], "a corrupt file reads as no triggers");
  await chmod(path, 0o644);
  assert.deepEqual(await files.read("bot-ada"), []);
});

test("the triggers tool writes a local bot's hook URL into its folder, and the URL it wrote is the one that wakes it", async (t) => {
  const h = await harness(t, { hookBase: async () => BASE });
  const added = await h.service.tool("chat-ada", { action: "add", name: "Reviews", prompt: "Look at it.", cooldownSeconds: 0 });
  const path = join(h.botsDir, "id-ada", TRIGGER_HOOKS_FILE);
  assert.ok(added.text.includes(path), `the tool says where it saved the URL: ${added.text}`);
  assert.match(added.text, /0600/u, "and that only its owner may read it");
  assert.doesNotMatch(added.text, /__hui\/hooks\//u, "the tool's text carries neither the URL nor its token");

  const written = await h.hookFiles.read("id-ada");
  assert.equal(written.length, 1);
  const trigger = (await h.service.list("ada")).triggers[0]!;
  assert.deepEqual([written[0]!.id, written[0]!.name], [trigger.id, "Reviews"]);
  assert.match(written[0]!.url, new RegExp(`^${BASE.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}/__hui/hooks/[A-Za-z0-9_-]{43}$`, "u"));
  assert.ok(!(await readFile(join(h.botsDir, "id-ada", TRIGGER_HOOKS_FILE), "utf8")).includes("Look at it."), "and nothing else of the trigger");

  // A listener that reports to the URL in the file wakes the bot.
  const token = written[0]!.url.split("/").at(-1)!;
  assert.deepEqual(await h.service.hook(token, report({ events: [{ id: "e1", summary: "a review came in" }] })), { status: 202, body: { status: "fired" } });
  const delivery = await waitFor("the trigger's delivery", () => h.delivered[0]);
  assert.match(delivery.text, /^\[trigger: Reviews · a review came in\] Look at it\./u);

  // Rotating rewrites the entry: the old URL stops working and the text still holds no token.
  const rotated = await h.service.tool("chat-ada", { action: "rotate", trigger: "Reviews" });
  assert.doesNotMatch(rotated.text, /__hui\/hooks\//u, "never its URL's token");
  const afterRotate = (await h.hookFiles.read("id-ada"))[0]!;
  assert.notEqual(afterRotate.url, written[0]!.url, "the folder's file has the new URL");
  assert.equal((await h.service.hook(token, report({ events: [] }))).status, 404, "the old URL stopped working");
  assert.equal((await h.service.hook(afterRotate.url.split("/").at(-1)!, report({ events: [] }))).status, 202, "and the new one answers");

  // Renaming the trigger renames its entry and keeps the URL.
  assert.match((await h.service.tool("chat-ada", { action: "update", trigger: "Reviews", name: "Pull requests" })).text, /^Updated the trigger "Pull requests"/u);
  assert.deepEqual(await h.hookFiles.read("id-ada"), [{ ...afterRotate, name: "Pull requests" }], "the name changed, the URL stayed");

  // Removing the trigger drops its entry.
  assert.equal((await h.service.tool("chat-ada", { action: "remove", trigger: "Pull requests" })).text, "Removed the trigger \"Pull requests\".");
  assert.deepEqual(await h.hookFiles.read("id-ada"), [], "its entry goes with it");
  assert.equal((await h.service.hook(afterRotate.url.split("/").at(-1)!, report({ events: [] }))).status, 404, "and its URL with it");
});

test("a local bot whose gateway base is unknown gets its URL once in the tool's text and no file", async (t) => {
  const h = await harness(t);
  const added = await h.service.tool("chat-ada", { action: "add", name: "Pings" });
  assert.match(added.text, /\/__hui\/hooks\/[A-Za-z0-9_-]{43}/u, "its URL once, for the bot to keep");
  assert.match(added.text, /could ?n[o']t be saved|not saved|wasn't saved/iu, "and that HUI could not save it");
  assert.deepEqual(await h.hookFiles.read("id-ada"), [], "nothing was written");
  assert.deepEqual(await readdir(h.botsDir).catch(() => []), [], "its folder was not even made for it");
  assert.equal((await h.service.list("ada")).triggers.length, 1, "the trigger itself was made");
});

/**
 * The bots HUI ships (`defaults.ts`): Steve within the limits a bot is created under, what a start still has to make,
 * and the marker beside `bots.json` that keeps a seeded bot from ever being made twice.
 */
import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "vitest";

import { BOT_HANDLE, BOT_LIMITS, isBotFaceEars, isBotFaceShape, type BotRecord } from "../bots-format.ts";
import { BOT_DEFAULTS_FILE, DefaultBotsStore, emptyDefaultBots, planShippedBots, SHIPPED_BOTS, type DefaultBotsFile } from "./defaults.ts";

const now = "2026-10-05T10:00:00.000Z";

function record(id: string, handle: string, extra: Partial<BotRecord> = {}): BotRecord {
  return { id, handle, name: handle, cwd: "/tmp", sessionId: `session-${id}`, createdAt: now, updatedAt: now, ...extra };
}

async function tempFile(t: TestContext): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "hui-bot-defaults-"));
  t.onTestFinished(() => rm(dir, { recursive: true, force: true }));
  return join(dir, "bot-defaults.json");
}

test("HUI's own bots fit the limits a bot is created under, and Steve is the bot maker", () => {
  assert.equal(BOT_DEFAULTS_FILE.endsWith("/bot-defaults.json"), true, "the marker sits beside bots.json");
  assert.ok(SHIPPED_BOTS.length >= 1);
  const keys = new Set<string>();
  for (const def of SHIPPED_BOTS) {
    assert.match(def.key, BOT_HANDLE, `key ${def.key} is a handle`);
    assert.equal(keys.has(def.key), false, `${def.key} is listed once`);
    keys.add(def.key);
    assert.ok(def.name.trim() && def.name.length <= BOT_LIMITS.name, `${def.key}'s name`);
    assert.ok(def.title.trim() && def.title.length <= BOT_LIMITS.title, `${def.key}'s title`);
    assert.ok(def.description.trim() && def.description.length <= BOT_LIMITS.description, `${def.key}'s description`);
    assert.ok(def.soul.trim().length > 1_000 && def.soul.length <= BOT_LIMITS.soul, `${def.key}'s soul`);
    assert.ok(def.tagging === undefined || ["mention", "nobody"].includes(def.tagging), `${def.key}'s tagging`);
    if (def.avatar) {
      assert.ok(def.avatar.shape === undefined || isBotFaceShape(def.avatar.shape), `${def.key}'s shape`);
      assert.ok(def.avatar.ears === undefined || isBotFaceEars(def.avatar.ears), `${def.key}'s ears`);
      assert.match(def.avatar.color ?? "", /^#[0-9a-f]{6}$/u, `${def.key}'s color`);
    }
  }
  const steve = SHIPPED_BOTS.find((def) => def.key === "steve");
  assert.ok(steve, "Steve is one of them");
  assert.deepEqual([steve.name, steve.title, steve.tagging], ["Steve", "Bot maker", "mention"]);
  assert.deepEqual(steve.avatar, { shape: "hexagon", ears: "antenna", color: "#2fc49a" });
  assert.match(steve.description, /bots/u);
  // Its soul says what it works with, all of it, and where a bot is really deleted.
  for (const verb of ["list", "show", "create", "edit", "write", "tools", "skills", "archive", "restore"]) {
    assert.match(steve.soul, new RegExp(`\`${verb}\``, "u"), `Steve's soul names ${verb}`);
  }
  assert.match(steve.soul, /`bot_admin`/u);
  assert.match(steve.soul, /no permanent delete/u);
  assert.match(steve.soul, /Settings → Bots/u, "the operator is sent where the permanent delete lives");
  assert.doesNotMatch(steve.soul, /`delete`/u, "its tool has none");
});

test("a start creates what the marker does not know yet, and nothing else", () => {
  const fresh = planShippedBots(SHIPPED_BOTS, emptyDefaultBots(), [], now);
  assert.deepEqual(fresh.create.map((def) => def.key), ["steve"]);
  assert.deepEqual(fresh.adopt, []);
  assert.deepEqual(fresh.marker, { version: 1, seeded: {} }, "the create itself says nothing seeded: the marker follows the bot");

  const others = [record("b1", "ada", { shipped: "someone-else" }), record("b2", "bob")];
  assert.deepEqual(planShippedBots(SHIPPED_BOTS, emptyDefaultBots(), others, now).create.map((def) => def.key), ["steve"], "another bot's mark is not Steve's");

  const other: BotRecord = { ...record("b1", "ada"), shipped: "steve" };
  assert.deepEqual(planShippedBots(SHIPPED_BOTS, emptyDefaultBots(), [other], now).create, [], "a record already marked is not created again");
});

test("a key the marker holds is never seeded again: an archived or deleted Steve stays gone", () => {
  const seeded: DefaultBotsFile = { version: 1, seeded: { steve: { at: now, botId: "gone", handle: "steve" } } };
  const plan = planShippedBots(SHIPPED_BOTS, seeded, [], now);
  assert.deepEqual([plan.create, plan.adopt], [[], []], "no record and a marker: nothing to do");
  assert.deepEqual(plan.marker, seeded, "the marker comes back as it was");
  assert.deepEqual(planShippedBots(SHIPPED_BOTS, seeded, [record("b1", "ada")], now).create, [], "and no bot is made beside it");
  assert.deepEqual(planShippedBots(SHIPPED_BOTS, seeded, [{ ...record("b1", "ada"), shipped: "steve" }], now).adopt, [], "a marker never needs adopting");
});

test("a record already marked while the marker lost it is adopted into the marker, never created twice", () => {
  const marked = record("b7", "steve-2", { name: "Steve", shipped: "steve" });
  const plan = planShippedBots(SHIPPED_BOTS, emptyDefaultBots(), [record("b1", "ada"), marked], now);
  assert.deepEqual(plan.create, []);
  assert.deepEqual(plan.adopt.map(({ def, botId, handle }) => [def.key, botId, handle]), [["steve", "b7", "steve-2"]]);
  assert.deepEqual(plan.marker.seeded, { steve: { at: now, botId: "b7", handle: "steve-2" } });
});

test("keys this HUI does not know are kept, so a newer HUI's seeding survives a downgrade", () => {
  const marker: DefaultBotsFile = { version: 1, seeded: { scout: { at: "2027-01-01T00:00:00.000Z", botId: "x9", handle: "scout" } } };
  const plan = planShippedBots(SHIPPED_BOTS, marker, [], now);
  assert.deepEqual(plan.create.map((def) => def.key), ["steve"]);
  assert.deepEqual(plan.marker.seeded.scout, { at: "2027-01-01T00:00:00.000Z", botId: "x9", handle: "scout" });
  assert.deepEqual(Object.keys(plan.marker.seeded), ["scout"], "an unknown key is not one of ours to seed");
});

test("the marker is read whole and written atomically owner-only", async (t) => {
  const file = await tempFile(t);
  const store = new DefaultBotsStore(file);
  const missing = await store.read();
  assert.deepEqual(missing, { ok: true, marker: emptyDefaultBots() }, "no marker: nothing seeded yet");

  await store.write({ version: 1, seeded: { steve: { at: now, botId: "b1", handle: "steve" }, scout: { at: now } } });
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  assert.deepEqual(await store.read(), { ok: true, marker: { version: 1, seeded: { steve: { at: now, botId: "b1", handle: "steve" }, scout: { at: now } } } });
  assert.deepEqual((await readdir(join(file, ".."))).filter((name) => name.endsWith(".tmp")), [], "no temporary file is left behind");
  assert.equal((await stat(join(file, ".."))).isDirectory(), true);

  // An entry of any shape says the bot was seeded: only its parts are read, so a hand edit never resurrects one.
  await writeFile(file, JSON.stringify({ version: 1, seeded: { steve: true, other: { at: 7, botId: "", handle: "there" } } }));
  assert.deepEqual((await store.read()), { ok: true, marker: { version: 1, seeded: { steve: { at: "" }, other: { at: "", handle: "there" } } } });
});

test("a marker HUI cannot use is reported and never overwritten", async (t) => {
  const file = await tempFile(t);
  const store = new DefaultBotsStore(file);
  await writeFile(file, "{ not json");
  const broken = await store.read();
  assert.equal(broken.ok, false);
  assert.match(broken.ok ? "" : broken.problem, /not valid JSON/u);
  assert.equal(await readFile(file, "utf8"), "{ not json", "a broken marker is left as it is");

  await writeFile(file, JSON.stringify({ version: 2, seeded: {} }));
  const newer = await store.read();
  assert.match(newer.ok ? "" : newer.problem, /newer HUI/u);
  assert.equal(JSON.parse(await readFile(file, "utf8")).version, 2);

  for (const body of [[], "seeded", { version: 1, seeded: [] }]) {
    await writeFile(file, JSON.stringify(body));
    const read = await store.read();
    assert.equal(read.ok, false, JSON.stringify(body));
    assert.match(read.ok ? "" : read.problem, /invalid shape/u);
  }
});

/** `hui doctor`'s bot files check: old single-file souls are reported, a memory section moves, and the rest is left to the bot. */
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, writeFile, rm, access, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "vitest";
import { HOME_READ_BYTES } from "../server/bots/durable.ts";
import { createBotsCheck } from "./doctor-bots.ts";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function fixture(bots: { id: string; handle: string; title?: string; chief?: true; worker?: string; split?: true; archived?: true }[], souls: Record<string, string> = {}) {
  const root = await mkdtemp(join(tmpdir(), "hui-doctor-bots-"));
  dirs.push(root);
  const file = join(root, "bots.json");
  const homes = join(root, "bots");
  await writeFile(file, JSON.stringify({ version: 1, bots: bots.map((bot) => ({ name: bot.handle, ...bot, sessionId: `s-${bot.id}`, cwd: join(homes, bot.id), createdAt: "", updatedAt: "" })) }));
  for (const bot of bots) {
    if (souls[bot.id] === undefined) continue;
    await mkdir(join(homes, bot.id), { recursive: true, mode: 0o700 });
    await writeFile(join(homes, bot.id, "SOUL.md"), souls[bot.id]!);
  }
  return { check: createBotsCheck({ file, dir: homes }), homes, file };
}

test("a soul with an old memory section is an issue; a single-file soul and a worker bot are named with the command that splits them", async () => {
  const { check } = await fixture(
    [{ id: "ada", handle: "ada" }, { id: "bob", handle: "bob" }, { id: "cee", handle: "cee", worker: "w-1" }, { id: "new", handle: "new" }],
    {
      ada: "I am Ada.\n\n## What you already know\n\n- Madrid",
      bob: "I am Bob, brief.",
      cee: "I am Cee.",
    },
  );
  const result = await check.inspect();
  assert.equal(result.status, "issue");
  assert.deepEqual(result.items.map((item) => [item.id, item.status]), [["ada", "issue"], ["bob", "blocked"], ["cee", "blocked"]], "a bot in its first conversation has nothing to split");
  assert.match(result.items[0]!.detail ?? "", /--fix moves it to MEMORY\.md/u);
  assert.match(result.items[1]!.detail ?? "", /hui bot split bob/u);
  assert.match(result.items[2]!.detail ?? "", /on w-1: run hui bot split cee/u, "doctor never reads a worker's home offline");
});

test("--fix moves the section to MEMORY.md, keeps the persona, appends to what it already keeps, and is idempotent", async () => {
  const { check, homes } = await fixture([{ id: "ada", handle: "ada", split: true }], { ada: "I am Ada.\n\n## What you already know\n\n- Madrid\n\n## How I work\n\nBriefly." });
  await writeFile(join(homes, "ada", "MEMORY.md"), "# MEMORY.md\n\n- HUI");
  assert.ok(check.fix);
  const fixed = await check.fix();
  assert.equal(fixed.status, "fixed");
  assert.deepEqual(fixed.items.map((item) => [item.id, item.status]), [["ada", "fixed"]]);
  assert.equal(await readFile(join(homes, "ada", "SOUL.md"), "utf8"), "I am Ada.\n\n## How I work\n\nBriefly.\n", "the persona stays, the memory section does not");
  assert.equal(await readFile(join(homes, "ada", "MEMORY.md"), "utf8"), "# MEMORY.md\n\n- HUI\n\n- Madrid\n", "what it knew joins MEMORY.md");
  assert.ok(check.fix);
  const again = await check.fix();
  assert.equal(again.status, "ok", "nothing left to move");
  assert.deepEqual(again.items, []);
});

test("a bot bots.json marks split is never asked again, on a worker too, and an archived bot is never asked", async () => {
  const { check } = await fixture(
    [{ id: "ada", handle: "ada", split: true }, { id: "bob", handle: "bob", archived: true }, { id: "cee", handle: "cee", worker: "w-1", split: true }, { id: "dee", handle: "dee", worker: "w-1", archived: true }],
    { ada: "I am Ada.", bob: "I am Bob." },
  );
  const result = await check.inspect();
  assert.deepEqual([result.status, result.items], ["ok", []]);
});

test("a bots.json that cannot be read fails the check", async () => {
  const root = await mkdtemp(join(tmpdir(), "hui-doctor-bots-"));
  dirs.push(root);
  await writeFile(join(root, "bots.json"), "{");
  const result = await createBotsCheck({ file: join(root, "bots.json"), dir: join(root, "bots") }).inspect();
  assert.deepEqual([result.status, result.summary], ["issue", "bots.json could not be read"]);
});

test("a bot that still needs hui bot split fails the check, also once --fix has moved every memory section", async () => {
  const { check } = await fixture([{ id: "ada", handle: "ada" }, { id: "bob", handle: "bob" }], { ada: "I am Ada.\n\n## What you already know\n\n- Madrid", bob: "I am Bob, brief." });
  assert.ok(check.fix);
  const fixed = await check.fix();
  assert.deepEqual([fixed.status, fixed.items.map((item) => [item.id, item.status])], ["issue", [["ada", "fixed"], ["ada", "blocked"], ["bob", "blocked"]]], "the MEMORY.md --fix wrote is no split");
  const after = await check.inspect();
  assert.deepEqual([after.status, after.summary], ["issue", "2 bots need hui bot split"]);
});

test("--fix keeps the rest of a SOUL.md whole, however much longer than a home read it is", async () => {
  const notes = `## Notes\n\n${"x".repeat(HOME_READ_BYTES)}\n\nThe last line.`;
  const { check, homes } = await fixture([{ id: "ada", handle: "ada" }], { ada: `I am Ada.\n\n## What you already know\n\n- Madrid\n\n${notes}` });
  assert.ok(check.fix);
  await check.fix();
  const expected = `I am Ada.\n\n${notes}\n`;
  const soul = await readFile(join(homes, "ada", "SOUL.md"), "utf8");
  assert.ok(soul === expected, `SOUL.md kept ${soul.length} of ${expected.length} characters`);
});

test("a soul that was only memories leaves the bot in its first conversation again", async () => {
  const { check, homes } = await fixture([{ id: "ada", handle: "ada" }], { ada: "## What you already know\n\n- Madrid" });
  assert.equal((await check.inspect()).status, "issue");
  assert.ok(check.fix);
  await check.fix();
  assert.deepEqual((await readFile(join(homes, "ada", "MEMORY.md"), "utf8")).trim(), "- Madrid");
  const gone = await access(join(homes, "ada", "SOUL.md")).then(() => false, (error: { code?: string }) => error.code === "ENOENT");
  assert.equal(gone, true, "no persona: SOUL.md is gone, so the first conversation comes back");
});

test("a memory section too long for MEMORY.md is reported failed and nothing is written", async () => {
  const { check, homes } = await fixture([{ id: "ada", handle: "ada" }], { ada: `I am Ada.\n\n## What you already know\n\n${"x".repeat(10_001)}` });
  assert.ok(check.fix);
  const fixed = await check.fix();
  assert.equal(fixed.status, "issue");
  assert.deepEqual(fixed.items.map((item) => [item.id, item.status]), [["ada", "failed"]]);
  assert.match(fixed.items[0]!.detail ?? "", /shorten it first, then run --fix again/u);
  assert.equal(await readFile(join(homes, "ada", "SOUL.md"), "utf8"), `I am Ada.\n\n## What you already know\n\n${"x".repeat(10_001)}`, "the soul is left as it was");
  const missing = await readFile(join(homes, "ada", "MEMORY.md"), "utf8").catch(() => "");
  assert.equal(missing, "", "and no MEMORY.md is written");
});

async function shippedFixture(bots: Array<Record<string, unknown> & { id: string; handle: string }>, marker?: unknown) {
  const root = await mkdtemp(join(tmpdir(), "hui-doctor-bots-"));
  dirs.push(root);
  const file = join(root, "bots.json");
  const homes = join(root, "bots");
  const defaults = join(root, "bot-defaults.json");
  await writeFile(file, JSON.stringify({
    version: 1,
    bots: bots.map((bot) => ({ name: bot.handle, sessionId: `s-${bot.id}`, cwd: join(homes, bot.id), createdAt: "", updatedAt: "", split: true, ...bot })),
  }));
  if (marker !== undefined) await writeFile(defaults, typeof marker === "string" ? marker : JSON.stringify(marker));
  return { check: createBotsCheck({ file, dir: homes, defaultsFile: defaults }), file };
}

test("a bot HUI ships whose record lost its mark is reported, and --fix puts the mark back and nothing else", async () => {
  const seeded = { version: 1, seeded: { steve: { at: "2026-10-05T10:00:00.000Z", botId: "s1", handle: "steve" } } };
  const { check, file } = await shippedFixture([{ id: "s1", handle: "steve" }, { id: "b1", handle: "ada", shipped: "steve" }], seeded);
  const before = await check.inspect();
  assert.equal(before.status, "issue");
  assert.deepEqual(before.items.map((item) => [item.id, item.status]), [["s1", "issue"]], "only the record that lost its mark");
  assert.match(before.items[0]!.detail ?? "", /seeded it as HUI's own @steve.*--fix restores the mark/u);
  assert.equal(before.summary, "1 bot HUI ships lost its mark");

  assert.ok(check.fix);
  const fixed = await check.fix();
  assert.deepEqual([fixed.status, fixed.items.map((item) => [item.id, item.status])], ["fixed", [["s1", "fixed"]]]);
  assert.match(fixed.items[0]!.detail ?? "", /restored HUI's mark that it ships this bot \(@steve\)/u);
  assert.doesNotMatch(fixed.notes.join("\n"), /Start the gateway/u, "nothing moved: no split is asked for");
  const written = JSON.parse(await readFile(file, "utf8")) as { version: number; bots: Array<Record<string, unknown>> };
  assert.equal(written.version, 1);
  assert.deepEqual(written.bots.map((bot) => [bot["id"], bot["shipped"], bot["cwd"]]), [["s1", "steve", join(file, "..", "bots", "s1")], ["b1", "steve", join(file, "..", "bots", "b1")]], "the rest of every record is left as it was");
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  assert.deepEqual((await check.inspect()).items, [], "the mark is back, and nothing else is left");
});

test("a marker for a bot that still carries its mark, or whose record is gone, is nothing to fix; one HUI can't read says nothing", async () => {
  const seeded = { version: 1, seeded: { steve: { at: "2026-10-05T10:00:00.000Z", botId: "s1", handle: "steve" } } };
  assert.deepEqual((await (await shippedFixture([{ id: "s1", handle: "steve", shipped: "steve" }], seeded)).check.inspect()).items, [], "the mark is there");
  assert.deepEqual((await (await shippedFixture([{ id: "b1", handle: "ada" }], seeded)).check.inspect()).items, [], "a deleted Steve stays deleted");
  assert.deepEqual((await (await shippedFixture([{ id: "s1", handle: "steve" }], { version: 1, seeded: { scout: { at: "" } } })).check.inspect()).items, [], "a marker with no bot id says nothing");
  const broken = await shippedFixture([{ id: "s1", handle: "steve" }], "{ not json");
  assert.deepEqual([(await broken.check.inspect()).status, (await broken.check.inspect()).items], ["ok", []], "a marker HUI leaves alone is not doctor's to report");
});

test("a chief by its title alone is reported, and --fix marks its record chief and changes nothing else", async () => {
  const { check, file } = await fixture([
    { id: "c1", handle: "chief", title: "Chief of Staff" },
    { id: "c2", handle: "helper", title: "Release helper" },
    { id: "c3", handle: "marked", title: "Chief of Staff · Payments", chief: true },
  ]);
  const before = await check.inspect();
  assert.deepEqual([before.status, before.items.map((item) => [item.id, item.label, item.status])], ["issue", [["chief:c1", "@chief", "issue"]]], "only the record a rename would cost its powers");
  assert.match(before.items[0]!.detail ?? "", /a rename would take its powers: --fix marks it chief/u);
  assert.equal(before.summary, "1 bot marked a chief by title only");

  assert.ok(check.fix);
  const fixed = await check.fix();
  assert.deepEqual([fixed.status, fixed.items.map((item) => [item.id, item.status])], ["fixed", [["chief:c1", "fixed"]]]);
  const written = JSON.parse(await readFile(file, "utf8")) as { version: number; bots: Array<Record<string, unknown>> };
  assert.deepEqual(written.bots.map((bot) => [bot["id"], bot["chief"], bot["title"], bot["cwd"]]), [
    ["c1", true, "Chief of Staff", join(file, "..", "bots", "c1")],
    ["c2", undefined, "Release helper", join(file, "..", "bots", "c2")],
    ["c3", true, "Chief of Staff · Payments", join(file, "..", "bots", "c3")],
  ], "the chief is marked and every other field is left as it was");
  assert.deepEqual((await check.inspect()).items, [], "nothing left to adopt");
});

test("a chief by its title alone that also keeps a memory section is fixed twice in one --fix, each report its own", async () => {
  const { check } = await fixture([{ id: "c1", handle: "chief", title: "Chief of Staff", split: true }], { c1: "I am the chief.\n\n## What you already know\n\n- Madrid" });
  const before = await check.inspect();
  assert.deepEqual(before.items.map((item) => [item.id, item.status]), [["chief:c1", "issue"], ["c1", "issue"]]);
  assert.ok(check.fix);
  const fixed = await check.fix();
  assert.deepEqual(fixed.items.map((item) => [item.id, item.status]), [["chief:c1", "fixed"], ["c1", "fixed"]]);
  assert.match(fixed.items[0]!.detail ?? "", /marked it a chief of staff/u);
  assert.match(fixed.items[1]!.detail ?? "", /moved its "What you already know" section to MEMORY\.md/u, "the memory section keeps its own report");
});

test("a bot that lost its mark and keeps a memory section is fixed twice, in one --fix", async () => {
  const root = await mkdtemp(join(tmpdir(), "hui-doctor-bots-"));
  dirs.push(root);
  const file = join(root, "bots.json");
  const homes = join(root, "bots");
  await mkdir(join(homes, "s1"), { recursive: true, mode: 0o700 });
  await writeFile(join(homes, "s1", "SOUL.md"), "I am Steve.\n\n## What you already know\n\n- Madrid");
  await writeFile(file, JSON.stringify({ version: 1, bots: [{ id: "s1", handle: "steve", name: "Steve", sessionId: "s-s1", cwd: join(homes, "s1"), createdAt: "", updatedAt: "", split: true }] }));
  await writeFile(join(root, "bot-defaults.json"), JSON.stringify({ version: 1, seeded: { steve: { at: "2026-10-05T10:00:00.000Z", botId: "s1", handle: "steve" } } }));
  const check = createBotsCheck({ file, dir: homes });
  const before = await check.inspect();
  assert.deepEqual(before.items.map((item) => item.status), ["issue", "issue"]);
  assert.ok(check.fix);
  const fixed = await check.fix();
  assert.deepEqual([fixed.status, fixed.items.map((item) => item.status)], ["fixed", ["fixed", "fixed"]]);
  const written = JSON.parse(await readFile(file, "utf8")) as { bots: Array<Record<string, unknown>> };
  assert.equal(written.bots[0]!["shipped"], "steve");
  assert.equal(await readFile(join(homes, "s1", "SOUL.md"), "utf8"), "I am Steve.\n");
  assert.equal(await readFile(join(homes, "s1", "MEMORY.md"), "utf8"), "- Madrid\n");
});

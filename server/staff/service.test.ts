/**
 * The staff pack installer: the home Captain and one Captain per configured session group, the Chief of Staff bots it
 * replaced archived once, untouched skill files and an untouched SOUL.md updated on a new pack version, edited ones kept,
 * a soul HUI has no record of reported, a Captain recorded before HUI kept per-bot state adopted without overwriting
 * anything it cannot account for, routes merged by name, and a deleted Captain never resurrected.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";

import { DEFAULT_SETTINGS, type Settings } from "../hui-settings.ts";
import { BotWorkerOfflineError } from "../bots/bots.ts";
import type { BotOwnSkill } from "../bots/skills.ts";
import type { StaffPack } from "./pack.ts";
import { ensureGroupCaptain, ensureStaff, readStaffState, recordCaptain, renameGroupCaptain, soulHash, staffPlan, type StaffBot, type StaffBotInput, type StaffGroup } from "./service.ts";

/** The soul every pack has unless a test gives it another, so a version bump alone changes no soul. */
const SOUL = "# Who I am\nCaptain.\n";

function pack(version: number, text: string, soul: string = SOUL): StaffPack {
  return {
    version,
    bot: { name: "Captain", title: "Captain", description: "Coordinates work." },
    soul,
    routes: [
      { name: "planner", description: "Plans the work.", model: "" },
      { name: "worker", description: "Does the work.", model: "" },
    ],
    skills: [
      { name: "captain-mode", text: `---\nname: captain-mode\n---\n${text}`, files: [{ path: "playbooks/feature.md", text: "# Feature\n" }] },
      { name: "plan", text: "---\nname: plan\n---\nPlan the shape.\n", files: [] },
    ],
  };
}

/** A home file as `writeHomeFile` leaves it: the text and the newline it appends, which its reader then trims. */
function homeFile(text: string): string {
  return `${text}\n`;
}

async function harness(initial: StaffPack = pack(1, "Route the work, v1.")) {
  const stateFile = join(await mkdtemp(join(tmpdir(), "hui-staff-service-")), "staff.json");
  const created: Array<{ id: string; name: string; soul?: string; body: StaffBotInput }> = [];
  const registry: StaffBot[] = [];
  /** The Chief of Staff bots this harness archived, in order. */
  const archived: string[] = [];
  /** What the configured session groups are: none unless a test sets them. */
  const groups: StaffGroup[] = [];
  /** A machine that is a worker which is not connected right now, by worker id. */
  const offline = new Set<string>();
  const own = new Map<string, BotOwnSkill[]>();
  /** Each bot's SOUL.md as the file holds it, and every soul write this run made, in order. */
  const souls = new Map<string, string>();
  const soulWrites: string[] = [];
  /** Every bot whose SOUL.md this run read, in order: a bot the pack leaves alone is never read at all. */
  const soulReads: string[] = [];
  const settings: { current: Settings } = { current: { ...DEFAULT_SETTINGS, models: { ...DEFAULT_SETTINGS.models, routes: [] } } };
  let nextId = 1;
  const soul = {
    // As `localBotFiles` does: the trimmed text, and nothing at all while the file is missing or blank.
    async read(botId: string) { soulReads.push(botId); return souls.get(botId)?.trim() || undefined; },
    async write(botId: string, text: string | undefined) {
      soulWrites.push(botId);
      if (text) souls.set(botId, homeFile(text));
      else souls.delete(botId);
    },
  };
  const deps = {
    pack: initial,
    stateFile,
    groups: async () => groups,
    createBot: async (body: StaffBotInput) => {
      // A group's Captain is created on the machine its sessions run on, as the bot service does: a worker that is not
      // connected refuses it.
      if (body.worker && offline.has(body.worker)) throw new BotWorkerOfflineError(`The worker ${body.worker} is not connected.`);
      const id = `bot-${nextId++}`;
      created.push({ id, name: body.name, soul: body.soul, body });
      registry.push({ id, name: body.name, ...(body.group ? { group: body.group } : {}), ...(body.worker ? { worker: body.worker } : {}), ...(body.title === "Captain" ? { captain: true as const } : {}) });
      // What the bot service does at creation (`normalizeSoul`): the seed becomes the new bot's own SOUL.md, with `\n`
      // line ends and trimmed, whatever the pack file had.
      await soul.write(id, body.soul.replace(/\r\n?/gu, "\n").trim());
      return { id };
    },
    archiveBot: async (botId: string) => {
      archived.push(botId);
      const bot = registry.find((each) => each.id === botId);
      if (bot) bot.archived = true;
    },
    setBotGroup: async (botId: string, group: string) => {
      const bot = registry.find((each) => each.id === botId);
      if (bot) bot.group = group;
    },
    bots: async () => registry,
    skills: () => ({
      async read(botId: string) { return (own.get(botId) ?? []).map((skill) => ({ ...skill, files: skill.files?.map((file) => ({ ...file })) })); },
      async write(botId: string, skills: readonly BotOwnSkill[]) {
        const current = own.get(botId) ?? [];
        for (const skill of skills) {
          const at = current.findIndex((entry) => entry.name === skill.name);
          if (at >= 0) current[at] = skill;
          else current.push(skill);
        }
        own.set(botId, current);
      },
    }),
    soul,
    readSettings: async () => settings.current,
    writeSettings: async (next: Settings) => { settings.current = next; return next; },
    now: () => new Date("2026-11-06T10:00:00Z"),
  };
  /** A group Captain HUI installed the pack into before it recorded each bot: it holds whatever the test gives it, and the
   * pack's SOUL.md unless the test says otherwise (a test that wants none deletes it from `souls`). */
  const captain = (id: string, skills: readonly BotOwnSkill[], group = "research", title = `Captain · ${group}`, soulText: string = initial.soul) => {
    registry.push({ id, name: `Captain of ${group}`, title, group, captain: true });
    own.set(id, skills.map((skill) => ({ ...skill })));
    souls.set(id, homeFile(soulText));
    return id;
  };
  return { deps, created, archived, groups, offline, own, souls, soulWrites, soulReads, registry, settings, stateFile, captain };
}

/** The skills of `pack`: what a Captain holds when HUI installed it with the pack and nobody touched it. */
function skillsOf(pack: StaffPack): BotOwnSkill[] {
  return pack.skills.map((skill) => ({ name: skill.name, text: skill.text, files: skill.files.map((file) => ({ ...file })) }));
}

test("seeds the home Captain, writes its skills, merges its routes and records what it installed", async () => {
  const h = await harness();
  const first = await ensureStaff(h.deps);
  assert.equal(first.seeded, true);
  assert.equal(first.botId, "bot-1");
  assert.deepEqual([h.created[0]!.name, h.created[0]!.body.title, h.created[0]!.body.group], ["Captain", "Captain", undefined], "the home Captain belongs to no group");
  assert.deepEqual(first.archived, [], "nothing to archive on a fresh gateway");
  assert.deepEqual(first.bots.map((bot) => [bot.botId, bot.written, bot.kept]), [["bot-1", ["captain-mode", "plan"], []]]);
  assert.deepEqual(first.routesAdded, ["planner", "worker"]);
  assert.equal(h.created.length, 1);
  assert.match(h.created[0]!.soul!, /Captain/u);
  assert.deepEqual(h.own.get("bot-1")!.map((skill) => skill.name), ["captain-mode", "plan"]);
  assert.deepEqual(h.own.get("bot-1")![0]!.files, [{ path: "playbooks/feature.md", text: "# Feature\n" }]);
  assert.deepEqual(h.settings.current.models.routes.map((route) => [route.name, route.model]), [["planner", ""], ["worker", ""]]);
  const state = await readStaffState(h.deps);
  assert.equal(state?.botId, "bot-1");
  assert.equal(state?.version, 3);
  assert.equal(state?.bots["bot-1"]?.packVersion, 1);
  assert.equal(state?.bots["bot-1"]?.soul, soulHash(SOUL), "the seed records the hash of the soul the bot reads");
  assert.match(state!.bots["bot-1"]!.files["skills/captain-mode/SKILL.md"]!, /^[a-f0-9]{64}$/u);
  assert.match(state!.bots["bot-1"]!.files["skills/captain-mode/playbooks/feature.md"]!, /^[a-f0-9]{64}$/u);
  // A release from before per-bot records reads `botId` and `files`: the mirror keeps a rollback lossless.
  const onDisk = JSON.parse(await readFile(h.stateFile, "utf8")) as { botId: string; files: Record<string, string> };
  assert.deepEqual(onDisk.files, state!.bots["bot-1"]!.files);

  const second = await ensureStaff(h.deps);
  assert.equal(second.seeded, false);
  assert.deepEqual(second.bots, []);
  assert.deepEqual(second.routesAdded, []);
  assert.equal(h.created.length, 1, "a restart never seeds a second bot");
  assert.equal((await readFile(h.stateFile, "utf8")).includes("\"packVersion\": 1"), true);
});

test("a new pack version replaces an untouched skill and keeps an edited one", async () => {
  const h = await harness();
  await ensureStaff(h.deps);
  // The operator changed plan; captain-mode stays as HUI installed it.
  const installed = h.own.get("bot-1")!;
  installed[1] = { name: "plan", text: "---\nname: plan\n---\nMy own plan wording.\n", files: [] };

  h.deps.pack = pack(2, "Route the work, v2.");
  const outcome = await ensureStaff(h.deps);
  assert.deepEqual(outcome.bots.map((bot) => [bot.written, bot.kept]), [[["captain-mode"], ["plan"]]]);
  assert.match(h.own.get("bot-1")![0]!.text, /v2/u, "the untouched skill follows the pack");
  assert.match(h.own.get("bot-1")![1]!.text, /My own plan wording/u, "the edited skill is never overwritten");
  assert.equal((await readStaffState(h.deps))?.bots["bot-1"]?.packVersion, 2);
});

test("a group Captain with no record is adopted, then follows the pack like any other", async () => {
  const h = await harness();
  await ensureStaff(h.deps);
  // The Captain got the pack at creation: captain-mode exactly as shipped, a plan the operator rewrote, nothing else.
  const before = pack(1, "Route the work, v1.");
  h.captain("chief-1", [skillsOf(before)[0]!, { name: "plan", text: "---\nname: plan\n---\nOur own wording.\n", files: [] }]);

  const adopted = await ensureStaff(h.deps);
  const result = adopted.bots.find((bot) => bot.botId === "chief-1");
  assert.equal(result?.adopted, true);
  assert.match(h.own.get("chief-1")![0]!.text, /v1/u, "text the pack installed is not rewritten by an adoption");
  assert.match(h.own.get("chief-1")![1]!.text, /Our own wording/u, "an adoption never overwrites text it cannot account for");
  assert.deepEqual(result?.kept, ["plan"], "and it reports the file instead");

  h.deps.pack = pack(2, "Route the work, v2.");
  const refreshed = await ensureStaff(h.deps);
  assert.deepEqual(refreshed.bots.find((bot) => bot.botId === "chief-1")?.written, ["captain-mode"]);
  assert.match(h.own.get("chief-1")![0]!.text, /v2/u, "the recorded Captain follows the pack");
  assert.match(h.own.get("chief-1")![1]!.text, /Our own wording/u);

  const repeat = await ensureStaff(h.deps);
  assert.deepEqual(repeat.bots.find((bot) => bot.botId === "chief-1")?.written, [], "a repeat run changes nothing");
  const state = await readStaffState(h.deps);
  assert.deepEqual(Object.keys(state!.bots).sort(), ["bot-1", "chief-1"], "one record per bot, never a duplicate");
});

test("a group's bot that is not a Captain is never adopted", async () => {
  const h = await harness();
  await ensureStaff(h.deps);
  // A bot the operator filed under a group, holding one skill it copied from the pack, and no Captain role.
  h.registry.push({ id: "bot-9", name: "Reviewer", title: "Review my pull requests", group: "ci" });
  h.own.set("bot-9", [skillsOf(pack(1, "Route the work, v1."))[0]!]);
  const outcome = await ensureStaff(h.deps);
  assert.equal(outcome.bots.some((bot) => bot.botId === "bot-9"), false);
  assert.deepEqual(h.own.get("bot-9")!.map((skill) => skill.name), ["captain-mode"], "nothing else is written there");
});

test("a Captain renamed away from its title is still the pack's, because its record says it is one", async () => {
  const h = await harness();
  await ensureStaff(h.deps);
  // Renamed after the pack went in: nothing in its title marks a Captain any more.
  h.registry.push({ id: "chief-7", name: "Releases", title: "Release helper", group: "releases", captain: true });
  h.own.set("chief-7", skillsOf(pack(1, "Route the work, v1.")).map((skill) => ({ ...skill })));
  const outcome = await ensureStaff(h.deps);
  assert.equal(outcome.bots.find((bot) => bot.botId === "chief-7")?.adopted, true, "a Captain by its record keeps the pack");
});

test("a skill the Captain lacks is installed by the adoption, and one it never had stays absent", async () => {
  const h = await harness();
  await ensureStaff(h.deps);
  h.captain("chief-2", [skillsOf(pack(1, "Route the work, v1."))[0]!]);
  const outcome = await ensureStaff(h.deps);
  assert.deepEqual(outcome.bots.find((bot) => bot.botId === "chief-2")?.written, ["plan"], "a missing skill is not an edit");
  assert.deepEqual(outcome.bots.find((bot) => bot.botId === "chief-2")?.kept, []);
});

test("two Captains recorded at once both keep their record", async () => {
  const h = await harness();
  await ensureStaff(h.deps);
  await Promise.all([recordCaptain(h.deps, "chief-5"), recordCaptain(h.deps, "chief-6")]);
  assert.deepEqual(Object.keys((await readStaffState(h.deps))!.bots).sort(), ["bot-1", "chief-5", "chief-6"]);
});

test("a version 1 record carries its hashes over, archives the Chief of Staff it seeded and gains a home Captain", async () => {
  const h = await harness();
  await ensureStaff(h.deps);
  const v2 = JSON.parse(await readFile(h.stateFile, "utf8")) as { bots: Record<string, { files: Record<string, string> }> };
  // What an earlier HUI wrote: the seeded Chief of Staff's hashes at the top level, and no per-bot state.
  h.registry.push({ id: "old-seed", name: "Chief of Staff", title: "Chief of Staff", chief: true });
  await writeFile(h.stateFile, `${JSON.stringify({
    version: 1,
    packVersion: 1,
    seededAt: "2026-11-06T10:00:00.000Z",
    botId: "old-seed",
    files: v2.bots["bot-1"]!.files,
  }, null, 2)}\n`, "utf8");

  const state = await readStaffState(h.deps);
  assert.deepEqual(state?.bots["old-seed"]?.files, v2.bots["bot-1"]!.files, "the version 1 hashes carry over");
  assert.equal(state?.version, 3);

  h.deps.pack = pack(2, "Route the work, v2.");
  const outcome = await ensureStaff(h.deps);
  assert.deepEqual(outcome.archived, ["old-seed"], "the Chief of Staff it seeded is archived");
  assert.equal(outcome.botId, "bot-2", "and a fresh home Captain is seeded beside it");
  assert.deepEqual(outcome.bots.find((bot) => bot.botId === "bot-2")?.written, ["captain-mode", "plan"]);
  assert.equal(outcome.bots.some((bot) => bot.botId === "old-seed"), false, "the archived bot is never maintained again");
  const written = JSON.parse(await readFile(h.stateFile, "utf8")) as { version: number; bots: Record<string, unknown> };
  assert.equal(written.version, 3);
  assert.deepEqual(Object.keys(written.bots).sort(), ["bot-2", "old-seed"], "the archived bot's record stays for a rollback reader");
});

test("a Captain whose home is on a worker is left alone", async () => {
  const h = await harness();
  await ensureStaff(h.deps);
  h.registry.push({ id: "chief-3", name: "Captain of ci", group: "ci", worker: "devbox" });
  await ensureStaff(h.deps);
  assert.equal(h.own.has("chief-3"), false, "its skills live on the worker");
  assert.equal(h.soulReads.includes("chief-3"), false, "and its SOUL.md is not even read here");
  assert.equal((await readStaffState(h.deps))?.bots["chief-3"], undefined);
});

test("a Captain recorded at creation is never adopted, so its first pack update arrives whole", async () => {
  const h = await harness();
  await ensureStaff(h.deps);
  // What seeding a group's Captain does: it writes the pack into the new bot, SOUL.md included, and records it at once.
  h.registry.push({ id: "chief-4", name: "Captain of ci", group: "ci" });
  await h.deps.skills().write("chief-4", skillsOf(h.deps.pack));
  h.souls.set("chief-4", homeFile(h.deps.pack.soul));
  await recordCaptain(h.deps, "chief-4");

  h.deps.pack = pack(2, "Route the work, v2.");
  const outcome = await ensureStaff(h.deps);
  const result = outcome.bots.find((bot) => bot.botId === "chief-4");
  assert.equal(result?.adopted, false);
  assert.deepEqual(result?.written, ["captain-mode"]);
  assert.match(h.own.get("chief-4")![0]!.text, /v2/u);
});

test("a file the pack dropped from a skill it still ships is not a removed skill", async () => {
  const h = await harness();
  await ensureStaff(h.deps);
  // captain-mode loses its playbook but stays: deleting the skill would take text the pack still owns.
  const shrunk = pack(2, "Route the work, v2.");
  shrunk.skills[0]!.files = [];
  h.deps.pack = shrunk;
  await ensureStaff(h.deps);
  const plan = await staffPlan(h.deps);
  assert.deepEqual(plan.bots.find((bot) => bot.botId === "bot-1")?.stale, []);
});

test("a skill the pack no longer ships is reported, never deleted", async () => {
  const h = await harness();
  await ensureStaff(h.deps);
  h.own.get("bot-1")!.push({ name: "heartbeat", text: "---\nname: heartbeat\n---\nOld.\n", files: [] });
  const state = JSON.parse(await readFile(h.stateFile, "utf8")) as { bots: Record<string, { files: Record<string, string> }> };
  state.bots["bot-1"]!.files["skills/heartbeat/SKILL.md"] = createHash("sha256").update("---\nname: heartbeat\n---\nOld.\n", "utf8").digest("hex");
  await writeFile(h.stateFile, `${JSON.stringify(state, null, 2)}\n`, "utf8");

  const plan = await staffPlan(h.deps);
  assert.deepEqual(plan.bots.find((bot) => bot.botId === "bot-1")?.stale, ["heartbeat"]);
  await ensureStaff(h.deps);
  assert.equal(h.own.get("bot-1")!.some((skill) => skill.name === "heartbeat"), true, "the pack never deletes a skill");

  // A file somebody added to that folder makes the whole skill theirs: the report must stop calling it untouched.
  const heartbeat = h.own.get("bot-1")!.find((skill) => skill.name === "heartbeat")!;
  heartbeat.files = [{ path: "notes.md", text: "Mine.\n" }];
  assert.deepEqual((await staffPlan(h.deps)).bots.find((bot) => bot.botId === "bot-1")?.stale, []);

  // And once the folder is gone there is nothing left to report.
  h.own.set("bot-1", h.own.get("bot-1")!.filter((skill) => skill.name !== "heartbeat"));
  assert.deepEqual((await staffPlan(h.deps)).bots.find((bot) => bot.botId === "bot-1")?.stale, []);
});

test("a pack that adds a file to a skill still updates it", async () => {
  const h = await harness();
  await ensureStaff(h.deps);
  const grown = pack(2, "Route the work, v2.");
  grown.skills[0]!.files.push({ path: "playbooks/forensics.md", text: "# Forensics\n" });
  h.deps.pack = grown;
  const outcome = await ensureStaff(h.deps);
  assert.deepEqual(outcome.bots.map((bot) => bot.written), [["captain-mode"]], "a new file is not mistaken for an edit");
  assert.deepEqual(h.own.get("bot-1")![0]!.files, grown.skills[0]!.files);
  h.deps.pack = grown;
  assert.deepEqual((await ensureStaff(h.deps)).bots, [], "and the next run has nothing left to do");
});

test("a route the operator edited is never replaced or renamed away", async () => {
  const h = await harness();
  h.settings.current = {
    ...h.settings.current,
    models: { ...h.settings.current.models, routes: [{ name: "worker", description: "Mine.", model: "openai/gpt-5", thinking: "high" }] },
  };
  const outcome = await ensureStaff(h.deps);
  assert.deepEqual(outcome.routesAdded, ["planner"]);
  assert.deepEqual(h.settings.current.models.routes, [
    { name: "worker", description: "Mine.", model: "openai/gpt-5", thinking: "high" },
    { name: "planner", description: "Plans the work.", model: "" },
  ]);
});

test("a deleted bot is an opt-out: HUI records the seed and never creates another", async () => {
  const h = await harness();
  await ensureStaff(h.deps);
  h.created.length = 0;
  h.registry.length = 0;
  const outcome = await ensureStaff(h.deps);
  assert.equal(outcome.seeded, false);
  assert.equal(h.created.length, 0);
  assert.deepEqual(outcome.bots, [], "no bot means nowhere to write its skills");
  assert.equal((await readStaffState(h.deps))?.botId, "bot-1");
});

test("without a recorded seed, the installer can be told not to create a bot", async () => {
  const h = await harness();
  await assert.rejects(() => ensureStaff(h.deps, { seed: false }), /never installed/u);
  assert.equal(h.created.length, 0);
});

test("a later pack version replaces an untouched SOUL.md and records the new hash", async () => {
  const h = await harness();
  await ensureStaff(h.deps);
  h.deps.pack = pack(2, "Route the work, v2.", "# Who I am\nCaptain, v2.\n");

  const outcome = await ensureStaff(h.deps);
  assert.equal(outcome.bots.find((bot) => bot.botId === "bot-1")?.soul, "written");
  assert.equal(h.souls.get("bot-1"), "# Who I am\nCaptain, v2.\n", "the shipped text goes in, and `writeHomeFile` adds the one newline its reader trims");
  assert.equal(
    (await readStaffState(h.deps))?.bots["bot-1"]?.soul,
    soulHash("# Who I am\nCaptain, v2."),
    "the hash is of the text the bot reads, not the bytes on disk",
  );
  assert.deepEqual((await ensureStaff(h.deps)).bots, [], "the next run has nothing left to do");
});

test("a CRLF pack soul seeds as the LF text the bot reads", async () => {
  // A pack checked out on Windows: `normalizeHomeFile` gives the bot `\n` line ends, so the hash must be of that text.
  const h = await harness(pack(1, "Route the work, v1.", "# Who I am\r\nCaptain.\r\n"));

  await ensureStaff(h.deps);
  assert.equal(h.souls.get("bot-1"), "# Who I am\nCaptain.\n", "the bot reads the LF text, with the one newline the writer adds");
  assert.equal((await readStaffState(h.deps))?.bots["bot-1"]?.soul, soulHash("# Who I am\nCaptain.\n"), "and the record hashes exactly that text");
  assert.deepEqual((await ensureStaff(h.deps)).bots, [], "so the next run has nothing left to do");
});

test("a stale soul record whose text is the shipped one is recorded, not kept", async () => {
  const h = await harness();
  await ensureStaff(h.deps);
  // A record left behind, by a crash between the soul write and the state write or by a hand edit of staff.json.
  const stored = JSON.parse(await readFile(h.stateFile, "utf8")) as { bots: Record<string, { soul?: string }> };
  stored.bots["bot-1"]!.soul = "0".repeat(64);
  await writeFile(h.stateFile, `${JSON.stringify(stored, null, 2)}\n`, "utf8");
  const writes = h.soulWrites.length;

  const outcome = await ensureStaff(h.deps);
  const result = outcome.bots.find((bot) => bot.botId === "bot-1");
  assert.equal(result?.soul, "recorded", "the text is the shipped one, so only the record is out of date");
  assert.equal(h.soulWrites.length, writes, "and nothing is written to the soul");
  assert.equal((await readStaffState(h.deps))?.bots["bot-1"]?.soul, soulHash(SOUL), "the record is healed to the shipped hash");
  assert.deepEqual((await ensureStaff(h.deps)).bots, [], "and the next run is quiet");
});

test("a CRLF copy of the shipped soul heals a missing soul record instead of being reported unrecorded", async () => {
  const h = await harness();
  await ensureStaff(h.deps);
  // A SOUL.md hand-edited on Windows, or synced back from one: the port trims but leaves the `\r\n` line ends it read,
  // while the shipped text is the `\n` form HUI writes. Same soul, so only the missing record is left to heal.
  const stored = JSON.parse(await readFile(h.stateFile, "utf8")) as { bots: Record<string, { soul?: string }> };
  delete stored.bots["bot-1"]!.soul;
  await writeFile(h.stateFile, `${JSON.stringify(stored, null, 2)}\n`, "utf8");
  h.souls.set("bot-1", "# Who I am\r\nCaptain.\r\n");
  const writes = h.soulWrites.length;

  const outcome = await ensureStaff(h.deps);
  const result = outcome.bots.find((bot) => bot.botId === "bot-1");
  assert.equal(result?.soul, "recorded", "the shipped text with other line ends is still the shipped text, so the record is healed");
  assert.equal(h.soulWrites.length, writes, "and the soul is not rewritten to change its line ends");
  assert.equal((await readStaffState(h.deps))?.bots["bot-1"]?.soul, soulHash(SOUL), "the record holds the hash of the text the bot reads");
});

test("an edited SOUL.md is kept whole and reported", async () => {
  const h = await harness();
  await ensureStaff(h.deps);
  const mine = "# Who I am\nI run this my way.\n";
  h.souls.set("bot-1", homeFile(mine));
  h.deps.pack = pack(2, "Route the work, v2.", "# Who I am\nCaptain, v2.\n");
  const writes = h.soulWrites.length;

  const outcome = await ensureStaff(h.deps);
  const result = outcome.bots.find((bot) => bot.botId === "bot-1");
  assert.equal(result?.soul, "kept");
  assert.equal(h.souls.get("bot-1"), homeFile(mine), "an edited soul is never overwritten");
  assert.equal(h.soulWrites.length, writes, "and it never reaches the port's write");
  assert.equal((await readStaffState(h.deps))?.bots["bot-1"]?.soul, soulHash(SOUL), "the record keeps the hash it had");
});

test("a recorded Captain whose SOUL.md was deleted keeps it deleted and reports it", async () => {
  const h = await harness();
  await ensureStaff(h.deps);
  const installed = (await readStaffState(h.deps))?.bots["bot-1"]?.soul;
  h.souls.delete("bot-1");
  h.deps.pack = pack(2, "Route the work, v2.");
  const writes = h.soulWrites.length;

  const outcome = await ensureStaff(h.deps);
  const result = outcome.bots.find((bot) => bot.botId === "bot-1");
  assert.equal(result?.soul, "kept", "a removed soul is the operator's, like an edit");
  assert.equal(h.soulWrites.length, writes, "and it never reaches the port's write");
  assert.equal(h.souls.has("bot-1"), false, "no SOUL.md is created again");
  assert.equal((await readStaffState(h.deps))?.bots["bot-1"]?.soul, installed, "the record still holds the hash of what HUI installed");
  assert.equal((await staffPlan(h.deps)).bots.find((bot) => bot.botId === "bot-1")?.soul, "edited", "and the report says so");
});

test("a Captain with no soul record whose SOUL.md is the shipped text is recorded, never rewritten", async () => {
  const h = await harness();
  await ensureStaff(h.deps);
  // A Captain HUI installed the pack into before it recorded each bot: the shipped skills and SOUL.md, and no record.
  h.captain("chief-7", skillsOf(pack(1, "Route the work, v1.")), "ci");
  const writes = h.soulWrites.length;

  const outcome = await ensureStaff(h.deps);
  const result = outcome.bots.find((bot) => bot.botId === "chief-7");
  assert.equal(result?.adopted, true);
  assert.equal(result?.soul, "recorded");
  assert.equal(h.soulWrites.length, writes, "text that already matches the pack is recorded, not written again");
  assert.equal((await readStaffState(h.deps))?.bots["chief-7"]?.soul, soulHash(SOUL));
});

test("a Captain with no soul record whose SOUL.md differs, or is missing, is kept and reported unrecorded", async () => {
  const h = await harness();
  await ensureStaff(h.deps);
  const mine = "# Who I am\nI wrote this myself.\n";
  h.captain("chief-8", skillsOf(pack(1, "Route the work, v1.")), "ci", "Captain · ci", mine);
  const writes = h.soulWrites.length;

  const outcome = await ensureStaff(h.deps);
  assert.equal(outcome.bots.find((bot) => bot.botId === "chief-8")?.soul, "unrecorded");
  assert.equal(h.souls.get("chief-8"), homeFile(mine), "a soul HUI cannot account for is never replaced");
  assert.equal(h.soulWrites.length, writes);
  assert.equal((await readStaffState(h.deps))?.bots["chief-8"]?.soul, undefined, "and no hash is recorded for it");

  // No SOUL.md at all takes the same keep path: HUI never writes one it cannot prove it wrote.
  h.captain("chief-9", skillsOf(pack(1, "Route the work, v1.")), "docs");
  h.souls.delete("chief-9");
  const missing = await ensureStaff(h.deps);
  assert.equal(missing.bots.find((bot) => bot.botId === "chief-9")?.soul, "unrecorded");
  assert.equal(h.souls.has("chief-9"), false, "no SOUL.md is created");
});

test("a record written before HUI tracked the soul still reads and upgrades its skills", async () => {
  const h = await harness();
  await ensureStaff(h.deps);
  const stored = JSON.parse(await readFile(h.stateFile, "utf8")) as { bots: Record<string, Record<string, unknown>> };
  delete stored.bots["bot-1"]!["soul"];
  await writeFile(h.stateFile, `${JSON.stringify(stored, null, 2)}\n`, "utf8");
  h.souls.set("bot-1", homeFile("# Who I am\nMy own words now.\n"));
  h.deps.pack = pack(2, "Route the work, v2.");

  const state = await readStaffState(h.deps);
  assert.deepEqual(state?.bots["bot-1"]?.files, stored.bots["bot-1"]!["files"], "the rest of the entry still counts");
  assert.equal(state?.bots["bot-1"]?.soul, undefined);

  const outcome = await ensureStaff(h.deps);
  const result = outcome.bots.find((bot) => bot.botId === "bot-1");
  assert.deepEqual(result?.written, ["captain-mode"], "its skills still follow the pack");
  assert.equal(result?.soul, "unrecorded");
  assert.equal(h.souls.get("bot-1"), homeFile("# Who I am\nMy own words now.\n"), "and its soul is left exactly as it is");
  assert.equal((await readStaffState(h.deps))?.bots["bot-1"]?.packVersion, 2);
});

test("staffPlan reports every soul state exactly as an install classifies it, and writes neither file", async () => {
  const h = await harness();
  await ensureStaff(h.deps);
  const v2 = pack(2, "Route the work, v2.", "# Who I am\nCaptain, v2.\n");
  h.deps.pack = v2;
  // A recorded Captain whose SOUL.md the operator then edited.
  h.captain("chief-edited", skillsOf(v2), "ci", "Captain · ci", v2.soul);
  await recordCaptain(h.deps, "chief-edited");
  h.souls.set("chief-edited", homeFile("# Who I am\nMine.\n"));
  // One HUI never recorded, holding the shipped soul, and one holding its own.
  h.captain("chief-record", skillsOf(v2), "ops", "Captain · ops", v2.soul);
  h.captain("chief-unrecorded", skillsOf(v2), "docs", "Captain · docs", "# Who I am\nTheirs.\n");

  const stateBefore = await readFile(h.stateFile, "utf8");
  const soulsBefore = JSON.stringify([...h.souls]);
  const writes = h.soulWrites.length;
  const plan = await staffPlan(h.deps);
  assert.deepEqual(Object.fromEntries(plan.bots.map((bot) => [bot.botId, bot.soul])), {
    "bot-1": "update",
    "chief-edited": "edited",
    "chief-record": "record",
    "chief-unrecorded": "unrecorded",
  });
  assert.equal(await readFile(h.stateFile, "utf8"), stateBefore, "a plan never writes staff.json");
  assert.equal(JSON.stringify([...h.souls]), soulsBefore, "and never writes a SOUL.md");
  assert.equal(h.soulWrites.length, writes);

  const outcome = await ensureStaff(h.deps);
  assert.deepEqual(Object.fromEntries(outcome.bots.map((bot) => [bot.botId, bot.soul])), {
    "bot-1": "written",
    "chief-edited": "kept",
    "chief-record": "recorded",
    "chief-unrecorded": "unrecorded",
  }, "an install reports the same states the plan did");
});

test("recordCaptain records the shipped soul hash with the skill hashes", async () => {
  const h = await harness();
  await ensureStaff(h.deps);
  await recordCaptain(h.deps, "chief-5");
  const state = await readStaffState(h.deps);
  assert.equal(state?.bots["chief-5"]?.soul, soulHash(h.deps.pack.soul));
  assert.equal(Object.keys(state!.bots["chief-5"]!.files).length > 0, true, "and the skills it wrote");
});

test("seeds one Captain per configured session group, on the machine its sessions run on, and records each by its label", async () => {
  const h = await harness();
  h.groups.push({ label: "research", cwd: "/project/research", worker: "devbox" }, { label: "payments", cwd: "/project/payments" }, { label: "nowhere" });
  const outcome = await ensureStaff(h.deps);
  assert.equal(outcome.seeded, true);
  assert.deepEqual(h.created.map((bot) => [bot.name, bot.body.title, bot.body.group ?? "", bot.body.worker ?? ""]), [
    ["Captain", "Captain", "", ""],
    ["Captain · research", "Captain", "research", "devbox"],
    ["Captain · payments", "Captain", "payments", ""],
  ], "the home Captain and one per group that names a project directory, never the group that names none");
  assert.deepEqual(h.created.map((bot) => bot.body.disabledTools), [undefined, ["write", "edit", "bash", "terminal"], ["write", "edit", "bash", "terminal"]], "a group Captain delegates: its coding tools start off");
  const state = await readStaffState(h.deps);
  assert.deepEqual(state?.captains, { research: "bot-2", payments: "bot-3" });
  assert.equal(state?.botId, "bot-1", "the home Captain is the bot the rollback readers name");
  assert.deepEqual(h.own.get("bot-2")!.map((skill) => skill.name), ["captain-mode", "plan"], "a group Captain gets the pack's skills");

  // A restart never seeds a second Captain for a group it recorded, even once the group has no directory any more.
  h.created.length = 0;
  const again = await ensureStaff(h.deps);
  assert.equal(again.seeded, false);
  assert.deepEqual(again.bots, []);
  assert.equal(h.created.length, 0);
});

test("a group's Captain the operator deleted or archived is never resurrected", async () => {
  const h = await harness();
  h.groups.push({ label: "research", cwd: "/project/research" });
  await ensureStaff(h.deps);
  const state = await readStaffState(h.deps);
  assert.equal(state?.captains["research"], "bot-2");
  // The operator archived it, or deleted it outright: either way the record keeps its label.
  h.registry.length = 1;
  h.created.length = 0;
  const outcome = await ensureStaff(h.deps);
  assert.equal(outcome.seeded, false);
  assert.equal(h.created.length, 0, "a group whose Captain is gone stays without one");
});

test("a group whose machine is a worker that is not connected gets no Captain this run, and the next start tries again", async () => {
  const h = await harness();
  h.groups.push({ label: "research", cwd: "/project/research", worker: "devbox" });
  h.offline.add("devbox");
  const offline = await ensureStaff(h.deps);
  assert.equal(offline.seeded, true, "the home Captain still arrives");
  assert.deepEqual(h.created.map((bot) => bot.name), ["Captain"]);
  assert.equal((await readStaffState(h.deps))?.captains["research"], undefined, "nothing is recorded for a Captain that was never made");

  h.offline.delete("devbox");
  const online = await ensureStaff(h.deps);
  assert.equal(online.seeded, true);
  assert.deepEqual(h.created.map((bot) => bot.name), ["Captain", "Captain · research"]);
  assert.equal((await readStaffState(h.deps))?.captains["research"], "bot-2");
});

test("every Chief of Staff bot the Captain pack replaced is archived once, and the pack leaves its home alone", async () => {
  const h = await harness();
  h.groups.push({ label: "research", cwd: "/project/research" });
  // The Chief of Staff a fresh HUI seeded, one group chief with the pack in its home, a bot whose title alone names the
  // old role, and an ordinary bot of the same group.
  h.registry.push(
    { id: "old-seed", name: "Chief of Staff", title: "Chief of Staff", chief: true },
    { id: "old-group", name: "Chief of Staff · research", title: "Chief of Staff", chief: true, group: "research" },
    { id: "old-titled", name: "Chief of Staff · ci", title: "Chief of Staff · ci", group: "ci" },
    { id: "helper", name: "Release helper", title: "Release helper", group: "ci" },
  );
  h.own.set("old-group", skillsOf(pack(1, "Route the work, v1.")));
  h.souls.set("old-group", homeFile(h.deps.pack.soul));
  const outcome = await ensureStaff(h.deps);
  assert.deepEqual(outcome.archived.sort(), ["old-group", "old-seed", "old-titled"]);
  assert.deepEqual(outcome.archiveFailed, []);
  assert.deepEqual(h.archived.sort(), ["old-group", "old-seed", "old-titled"]);
  assert.equal(h.registry.find((bot) => bot.id === "helper")?.archived, undefined, "an ordinary bot of a group is not one");
  const state = await readStaffState(h.deps);
  assert.equal(state?.captains["research"], "bot-2", "the group gets a fresh Captain, not the archived Chief of Staff");
  assert.deepEqual(h.own.get("old-group")!.map((skill) => skill.name), ["captain-mode", "plan"], "the archived bot keeps the home it had, byte for byte");
  assert.equal(h.soulReads.includes("old-group"), false, "and the pack never reads a Chief of Staff it archived");

  // A legacy bot that is already archived is left where it is, and the next start archives nobody again.
  h.archived.length = 0;
  const again = await ensureStaff(h.deps);
  assert.deepEqual(again.archived, []);
  assert.deepEqual(h.archived, []);
  assert.deepEqual(h.own.get("old-group")!.map((skill) => skill.name), ["captain-mode", "plan"], "an archived bot's skills are never written again");
});

test("a gateway that predates Captains keeps its record and gains a fresh home Captain", async () => {
  const h = await harness();
  await ensureStaff(h.deps);
  const written = JSON.parse(await readFile(h.stateFile, "utf8")) as { bots: Record<string, { files: Record<string, string> }> };
  // What version 2 held: one seeded Chief of Staff, its hashes per bot, and nothing about Captains.
  await writeFile(h.stateFile, `${JSON.stringify({
    version: 2,
    seededAt: "2026-11-06T10:00:00.000Z",
    botId: "old-seed",
    bots: { "old-seed": written.bots["bot-1"] },
  }, null, 2)}\n`, "utf8");
  h.registry.push({ id: "old-seed", name: "Chief of Staff", title: "Chief of Staff", chief: true });
  h.own.set("old-seed", skillsOf(h.deps.pack));
  h.souls.set("old-seed", homeFile(h.deps.pack.soul));
  h.created.length = 0;

  const state = await readStaffState(h.deps);
  assert.equal(state?.version, 3);
  assert.equal(state?.botId, undefined, "the Chief of Staff it seeded is not the home Captain");
  assert.deepEqual(state?.captains, {});
  assert.deepEqual(Object.keys(state!.bots), ["old-seed"], "the record of what HUI installed stays");

  const outcome = await ensureStaff(h.deps);
  assert.deepEqual(outcome.archived, ["old-seed"]);
  assert.equal(outcome.botId, "bot-2", "a fresh home Captain, never the archived Chief of Staff");
  assert.deepEqual(h.created.map((bot) => bot.name), ["Captain"]);
});

test("ensureGroupCaptain seeds one new group's Captain at once, and never a second", async () => {
  const h = await harness();
  await ensureStaff(h.deps);
  h.created.length = 0;
  const seeded = await ensureGroupCaptain(h.deps, { label: "payments", cwd: "/project/payments" });
  assert.equal(seeded, "bot-2");
  assert.deepEqual(h.created.map((bot) => [bot.name, bot.body.group]), [["Captain · payments", "payments"]]);
  assert.deepEqual(h.own.get("bot-2")!.map((skill) => skill.name), ["captain-mode", "plan"], "the pack's skills go in at once");
  assert.deepEqual(h.settings.current.models.routes.map((route) => route.name).sort(), ["planner", "worker"]);
  const state = await readStaffState(h.deps);
  assert.equal(state?.captains["payments"], "bot-2");
  assert.match(state?.bots["bot-2"]?.files["skills/captain-mode/SKILL.md"] ?? "", /^[a-f0-9]{64}$/u, "and what HUI installed is recorded");

  const again = await ensureGroupCaptain(h.deps, { label: "payments", cwd: "/project/payments" });
  assert.equal(again, "bot-2", "a group has one Captain");
  assert.equal(h.created.length, 1);
  assert.equal(await ensureGroupCaptain(h.deps, { label: "nowhere" }), undefined, "a group with no project directory gets none");
  h.offline.add("devbox");
  assert.equal(await ensureGroupCaptain(h.deps, { label: "research", cwd: "/project/research", worker: "devbox" }), undefined, "and neither does a group whose machine is offline");
  assert.equal(h.created.length, 1);
});

test("renaming a group moves its Captain to the new label, and a restart seeds no second one", async () => {
  const h = await harness();
  await ensureStaff(h.deps);
  h.created.length = 0;
  h.groups.push({ label: "payments", cwd: "/project/payments" });
  assert.equal(await ensureGroupCaptain(h.deps, { label: "payments", cwd: "/project/payments" }), "bot-2");
  await renameGroupCaptain(h.deps, "payments", "billing");
  assert.deepEqual((await readStaffState(h.deps))?.captains, { billing: "bot-2" }, "the recorded Captain follows the label");
  assert.equal(h.registry.find((bot) => bot.id === "bot-2")?.group, "billing", "and so does the Captain's bot record");
  h.groups[0] = { label: "billing", cwd: "/project/payments" };
  const restarted = await ensureStaff(h.deps);
  assert.equal(restarted.seeded, false);
  assert.equal(h.created.length, 1, "the renamed group keeps the Captain it had");
  assert.deepEqual((await readStaffState(h.deps))?.captains, { billing: "bot-2" });
});

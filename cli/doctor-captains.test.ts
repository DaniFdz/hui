/** `hui doctor`'s Captains check: a Captain that still works in its group's project folder is reported, a Captain already
 * in its own folder is not, and `--fix` moves the chat's directory, its session record and its bot record, and nothing
 * else; a Chief of Staff from before Captains is archived, keeping its chat, memory and folder; a Captain known only by
 * its title is adopted; and a group with a project directory and no Captain is reported for the operator. */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ConversationId } from "@earendil-works/pi-durable";
import { afterAll, beforeEach, test } from "vitest";
import type { BotRecord } from "../server/bots-format.ts";
import type { SessionRecord } from "../server/sessions/sessions.ts";

// HUI's configuration directory, the Durable store and PI's agent directory resolve at import time: never the
// operator's own.
const root = await mkdtemp(join(tmpdir(), "hui-doctor-captains-"));
const config = join(root, "config", "hui");
const store = join(root, "durable");
const agentDir = join(root, "agent");
process.env["HOME"] = root;
process.env["XDG_CONFIG_HOME"] = join(root, "config");
process.env["HUI_DURABLE_DIR"] = store;
process.env["PI_CODING_AGENT_DIR"] = agentDir;
afterAll(() => rm(root, { recursive: true, force: true }));
await mkdir(agentDir, { recursive: true });

const { createCaptainsCheck } = await import("./doctor-captains.ts");
const { BOTS_DIR, BOTS_FILE } = await import("../server/bots/bots.ts");
const { createSessionGroup, readRegistry, writeRegistry } = await import("../server/sessions/sessions.ts");
const { DurableHost, durableContext } = await import("../server/runtimes/durable-host.ts");

const TIME = "2026-10-01T10:00:00.000Z";
const project = join(root, "project");
const own = join(BOTS_DIR, "payments");

type Stored = Record<string, unknown>;

/** A stored bot record: a group Captain unless `extra` says otherwise. */
const bot = (id: string, cwd: string, extra: Partial<BotRecord> = {}): BotRecord => ({
  id, handle: id, name: `Captain · ${id}`, title: "Captain", captain: true as const, cwd, sessionId: `s-${id}`, createdAt: TIME, updatedAt: TIME, ...extra,
}) as BotRecord;

/** A bot's chat record, on the Durable conversation `reference`. */
const chat = (id: string, cwd: string, reference: string, extra: Partial<SessionRecord> = {}): SessionRecord => ({
  id: `s-${id}`, title: id, group: "", cwd, tool: "durable", piSessionFile: reference, createdAt: TIME, updatedAt: TIME, ...extra,
}) as SessionRecord;

async function writeBots(bots: readonly BotRecord[]): Promise<void> {
  await writeFile(BOTS_FILE, JSON.stringify({ version: 1, bots }));
}

/** A Durable conversation in the given directory, as a bot's chat is created. */
async function createConversation(cwd: string): Promise<string> {
  const host = new DurableHost({ dir: store, agentDir, resume: false });
  host.configureDurableBots(null);
  const harness = await host.open();
  try {
    const created = await harness.createConversation({ ownership: { kind: "ownerless" }, agent: { cwd } }, durableContext);
    return `durable:${String(created.id)}`;
  } finally {
    await host.close();
  }
}

/** The directory the conversation works in, read back from the store. */
async function conversationCwd(reference: string): Promise<string | undefined> {
  const host = new DurableHost({ dir: store, agentDir, resume: false });
  host.configureDurableBots(null);
  const harness = await host.open();
  try {
    const id = Number(reference.slice("durable:".length)) as ConversationId;
    const conversation = await harness.conversation(id, durableContext);
    return conversation ? (await conversation.agent(durableContext)).cwd : undefined;
  } finally {
    await host.close();
  }
}

beforeEach(async () => {
  await rm(BOTS_FILE, { force: true });
  await rm(BOTS_DIR, { recursive: true, force: true });
  await rm(store, { recursive: true, force: true });
  await rm(join(config, "sessions.json"), { force: true });
  await rm(join(config, "staff.json"), { force: true });
  await rm(join(config, "backups"), { recursive: true, force: true });
  await rm(join(config, "sessions.json"), { force: true });
  await mkdir(project, { recursive: true });
  await mkdir(own, { recursive: true });
});

test("a Captain that works in its group's project folder is reported with both paths", async () => {
  const reference = await createConversation(project);
  await writeBots([bot("payments", project, { group: "Payments", description: "Keeps payments." })]);
  await writeRegistry([chat("payments", project, reference)]);

  const result = await createCaptainsCheck().inspect();
  assert.equal(result.status, "issue");
  assert.equal(result.summary, "1 Captain still works outside its own folder");
  assert.deepEqual(result.items.map(({ id, status }) => [id, status]), [["payments", "issue"]]);
  assert.equal(result.items[0]!.label, "Captain · payments (@payments)");
  const detail = result.items[0]!.detail ?? "";
  assert.ok(detail.includes(project) && detail.includes(own), detail);
  assert.match(detail, /--fix moves its chat there/u);
  assert.ok(result.notes.some((note) => /hui doctor --fix moves each Captain's chat/u.test(note)));
});

test("a Captain already in its own folder is not reported, and a Captain on a worker is left to its machine", async () => {
  await writeBots([
    bot("payments", own, { group: "Payments" }),
    bot("search", "/home/devbox/work/search", { title: "Captain · Search", group: "Search", worker: "devbox" }),
  ]);
  const result = await createCaptainsCheck().inspect();
  assert.deepEqual([result.status, result.items], ["ok", []]);
  assert.equal(result.summary, "Every Captain on this machine works in its own folder");
  assert.equal(result.notes.length, 1);
  assert.match(result.notes[0]!, /@search/u);
  assert.match(result.notes[0]!, /does not read a worker's home offline/u);
});

test("--fix moves the conversation, its session record and its bot record, and nothing else", async () => {
  const reference = await createConversation(project);
  const otherReference = await createConversation(project);
  const helper = bot("helper", project, { title: "Release helper", group: "Releases", handle: "helper", description: "Not a Captain.", captain: undefined });
  await writeBots([bot("payments", project, { group: "Payments", description: "Keeps payments.", model: "hui-e2e/fixture" }), helper]);
  const unrelated = chat("helper", project, otherReference, { title: "Release helper" });
  await writeRegistry([chat("payments", project, reference), unrelated]);
  const before = JSON.parse(await readFile(BOTS_FILE, "utf8")) as { bots: Stored[] };

  const check = createCaptainsCheck();
  assert.ok(check.fix);
  const fixed = await check.fix();
  assert.equal(fixed.status, "fixed");
  assert.deepEqual(fixed.items.map(({ id, status }) => [id, status]), [["payments", "fixed"]]);
  assert.ok(fixed.notes.some((note) => note.startsWith("Registry backup: ")));
  assert.ok(fixed.notes.some((note) => note.startsWith("Bot registry backup: ")));

  // The bot record: its directory and timestamp change, every other field stays, and no other record moves.
  const after = JSON.parse(await readFile(BOTS_FILE, "utf8")) as { bots: Stored[] };
  assert.deepEqual(after.bots[1], before.bots[1]);
  assert.deepEqual(after.bots[0], { ...before.bots[0], cwd: own, updatedAt: after.bots[0]!["updatedAt"] });
  assert.equal(after.bots[0]!["cwd"], own);
  assert.notEqual(after.bots[0]!["updatedAt"], TIME);

  // The chat's session record moves with it; the ordinary bot's chat is untouched.
  const records = await readRegistry();
  assert.deepEqual(records.map((record) => [record.id, record.cwd]), [["s-payments", own], ["s-helper", project]]);

  // The conversation itself works in the new folder, which is what the next gateway start reads.
  assert.equal(await conversationCwd(reference), own);
  assert.equal(await conversationCwd(otherReference), project);

  // Both registries were copied before the first write.
  const backups = await readdir(join(config, "backups"));
  assert.equal(backups.filter((name) => name.startsWith("sessions-")).length, 1);
  assert.equal(backups.filter((name) => name.startsWith("bots-")).length, 1);

  // Idempotent: once moved, nothing is reported and a second --fix changes nothing.
  const again = await check.fix();
  assert.deepEqual([again.status, again.items], ["ok", []]);
  assert.deepEqual(JSON.parse(await readFile(BOTS_FILE, "utf8")), after);
});

test("a Captain with an interrupted run is blocked and --fix leaves its records as they were", async () => {
  const reference = await createConversation(project);
  await writeBots([bot("payments", project, { group: "Payments" })]);
  await writeRegistry([chat("payments", project, reference, { runStartedAt: TIME, runPrompt: "continue" })]);
  const bots = await readFile(BOTS_FILE, "utf8");
  const check = createCaptainsCheck();
  const result = await check.inspect();
  assert.deepEqual(result.items.map(({ id, status }) => [id, status]), [["payments", "blocked"]]);
  assert.match(result.items[0]!.detail ?? "", /interrupted run/u);
  assert.ok(check.fix);
  const fixed = await check.fix();
  assert.equal(fixed.status, "issue");
  assert.equal(await readFile(BOTS_FILE, "utf8"), bots, "the bot record is not written");
  assert.equal((await readRegistry())[0]!.cwd, project);
  assert.equal(await conversationCwd(reference), project);
});

test("a Chief of Staff from before Captains is reported and --fix archives it and its chat, keeping its home", async () => {
  const reference = await createConversation(own);
  const legacy = { ...bot("old-seed", own, { title: "Chief of Staff", name: "Chief of Staff" }), captain: undefined, chief: true as const } as BotRecord;
  const titled = { ...bot("old-group", project, { title: "Chief of Staff · Payments", name: "Chief of Staff · Payments", group: "Payments" }), captain: undefined } as BotRecord;
  await writeBots([legacy, titled]);
  await writeRegistry([chat("old-seed", own, reference)]);

  const result = await createCaptainsCheck().inspect();
  assert.equal(result.status, "issue");
  assert.equal(result.summary, "2 Chief of Staff bots still active");
  assert.deepEqual(result.items.map(({ id, status }) => [id, status]), [["legacy:old-seed", "issue"], ["legacy:old-group", "issue"]], "the folder of an old Chief of Staff is not a Captain's business");
  assert.match(result.items[0]!.detail ?? "", /--fix archives it, keeping its chat, memory and folder/u);

  const check = createCaptainsCheck();
  const fixed = await check.fix!();
  assert.equal(fixed.status, "fixed");
  assert.deepEqual(fixed.items.map(({ id, status }) => [id, status]), [["legacy:old-seed", "fixed"], ["legacy:old-group", "fixed"]]);
  const after = JSON.parse(await readFile(BOTS_FILE, "utf8")) as { bots: Stored[] };
  assert.deepEqual(after.bots.map((each) => [each["id"], each["archived"]]), [["old-seed", true], ["old-group", true]]);
  assert.equal(after.bots[0]!["title"], "Chief of Staff", "nothing else on the record changes");
  assert.equal(after.bots[0]!["cwd"], own, "its chat stays in the folder it worked in: nothing is migrated");
  assert.equal((await readRegistry())[0]!.archived, true, "and its chat's session record is archived with it");
  assert.equal((await readRegistry())[0]!.cwd, own);
  assert.deepEqual([(await check.inspect()).status, (await check.inspect()).items], ["ok", []], "and there is nothing left to report");
});

test("a bot whose title marks a Captain and whose record does not is adopted, so a rename cannot take its role away", async () => {
  await writeBots([bot("payments", own, { group: "Payments", captain: undefined, title: "Captain" })]);
  const result = await createCaptainsCheck().inspect();
  assert.deepEqual(result.items.map(({ id, status }) => [id, status]), [["captain:payments", "issue"]]);
  assert.match(result.items[0]!.detail ?? "", /a rename would take its role away/u);

  const check = createCaptainsCheck();
  const fixed = await check.fix!();
  assert.equal(fixed.status, "fixed");
  const after = JSON.parse(await readFile(BOTS_FILE, "utf8")) as { bots: Stored[] };
  assert.equal(after.bots[0]!["captain"], true, "its record now carries the role");
  assert.deepEqual([(await check.inspect()).status, (await check.inspect()).items], ["ok", []], "and its chat is not moved: it already works in its own folder");
});

test("a configured group with a project directory and no Captain is blocked on the gateway, and --fix creates nothing", async () => {
  await createSessionGroup("Payments", { cwd: project });
  const result = await createCaptainsCheck().inspect();
  assert.equal(result.status, "issue");
  assert.equal(result.summary, "1 group has no Captain yet");
  assert.deepEqual(result.items.map(({ id, status }) => [id, status]), [["group:Payments", "blocked"]]);
  assert.match(result.items[0]!.detail ?? "", /start the gateway/u);

  const check = createCaptainsCheck();
  await check.fix!();
  assert.equal(existsSync(BOTS_FILE) ? JSON.parse(await readFile(BOTS_FILE, "utf8")).bots.length : 0, 0, "doctor never seeds a Captain: only the gateway does");
});

test("a configured group that names no project directory is no problem of its own, and a group with a Captain is none either", async () => {
  await createSessionGroup("Nowhere");
  await createSessionGroup("Payments", { cwd: project });
  await writeBots([bot("payments", own, { group: "Payments" })]);
  const result = await createCaptainsCheck().inspect();
  assert.deepEqual([result.status, result.items], ["ok", []]);
});

test("a group whose recorded Captain the operator deleted or archived is left alone", async () => {
  await createSessionGroup("Payments", { cwd: project });
  await createSessionGroup("Deleted", { cwd: project });
  // The operator archived Payments' Captain and deleted Deleted's: deleting or archiving one is the opt-out, and the
  // gateway's next start seeds no replacement for a label `staff.json` already records.
  await writeBots([bot("home", join(BOTS_DIR, "home")), bot("payments", own, { group: "Payments", archived: true as const })]);
  await writeFile(join(config, "staff.json"), JSON.stringify({
    version: 3,
    seededAt: TIME,
    botId: "home",
    captains: { Payments: "payments", Deleted: "gone" },
    bots: {},
  }));
  const result = await createCaptainsCheck().inspect();
  assert.deepEqual([result.status, result.items], ["ok", []]);
  assert.equal(result.summary, "Every Captain on this machine works in its own folder");
});

/**
 * Seeds and maintains the staff pack (`staff/`, pack.ts) in every bot that carries it: the Captain pack's home Captain
 * (no group) and each custom session group's Captain, which HUI creates itself now that the pack replaces the Chief of
 * Staff bots. It writes the pack's skills into a bot's own skill folder, merges the pack's default subagent routes into
 * Settings by name (never replacing one the operator edited), and records per bot what it installed in `staff.json`, so
 * an upgrade can tell a file nobody touched from one the operator changed.
 *
 * It seeds each Captain once and never resurrects one: the record outlives the bot, which is how deleting or archiving
 * a Captain opts out of it. The Chief of Staff bots this pack replaces are archived once, here, and keep their chat,
 * memory and folder untouched: nothing is migrated. A group's Captain is created only while its machine is reachable
 * (a worker that is offline is tried again at the next start) and only for a group that names a project directory,
 * which is where the sessions it starts run. A Captain with no record yet (one HUI installed the pack into before it
 * recorded each bot) is adopted the first time this runs: every file it already holds byte for byte is recorded, a
 * skill it lacks is installed, and a skill that differs is kept and reported, because the record cannot yet tell an
 * operator's edit from older pack text. The record also holds the hash of the SOUL.md HUI installed, so an upgrade
 * gives a soul nobody edited the newer pack text, keeps an edited or removed one whole and reported, never overwritten,
 * and records a soul already holding the shipped text instead of reporting it as an edit. USER.md, MEMORY.md and
 * BOOTSTRAP.md are never written after creation, and neither is a skill with any edited file. A pack skill the operator
 * removed is not re-added.
 */
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { CONFIG_DIR } from "../paths.ts";
import type { Settings } from "../hui-settings.ts";
import type { BotFiles } from "../bots/service.ts";
import type { BotSkillFiles, BotOwnSkill } from "../bots/skills.ts";
import { BotWorkerOfflineError } from "../bots/bots.ts";
import { isCaptainBot, isLegacyChiefBot } from "../bots/captain-title.ts";
import { hashText, packFilePaths, type StaffPack, type StaffRoute } from "./pack.ts";

/** Where HUI records the pack it seeded and what each bot holds, next to `bots.json`. */
export const STAFF_STATE_FILE = join(CONFIG_DIR, "staff.json");

/** The tools a new group Captain's chat starts without: it delegates, steers and reports, so it writes no code a worker
 * or a session can write and never touches a checkout itself. The operator can turn any of them back on in Tools &
 * skills. */
export const CAPTAIN_DISABLED_TOOLS: readonly string[] = ["write", "edit", "bash", "terminal"];

/** The text of a SOUL.md as HUI keeps it: the bot service normalizes a home file to `\n` line ends and trims it
 * (`normalizeHomeFile`, bots.ts), `writeHomeFile` appends the newline its reader trims back off. So a pack checked out
 * on Windows with CRLF line ends hashes and writes exactly what an LF checkout stores and `readHomeFile` returns. */
export function soulText(text: string): string {
  return text.replace(/\r\n?/gu, "\n").trim();
}

/** The identity of the SOUL.md a bot reads: `soulText` of it, the text the bot holds rather than the bytes on disk, which
 * is what makes a soul HUI installed compare equal to the one the bot reads back, in production and not only in a fake. */
export function soulHash(text: string): string {
  return hashText(soulText(text));
}

/** One bot as the installer sees it: the role its record marks, the group it is the Captain of, the worker that keeps
 * its home, and whether it is archived. */
export type StaffBot = {
  id: string;
  name: string;
  title?: string;
  /** It is a Captain, as its record marks it (`captain-title.ts`); absent: its title decides. */
  captain?: true;
  /** It is a Chief of Staff from before Captains, as its record marks it: the run archives it once. */
  chief?: true;
  /** The custom session group this bot is the Captain of; absent for a bot that belongs to none. */
  group?: string;
  /** The worker its chat and home folder live on; absent: this machine. */
  worker?: string;
  archived?: true;
};

/** One custom session group as the installer seeds a Captain for: the label the bot record carries, the machine the
 * group's sessions run on, and the project directory its Captain's sessions belong to. */
export type StaffGroup = { label: string; worker?: string; cwd?: string };

/** The bot a seed asks HUI to create. */
export type StaffBotInput = {
  name: string;
  title: string;
  description: string;
  soul: string;
  /** The custom session group the Captain belongs to; absent for the home Captain. */
  group?: string;
  /** The worker that keeps its home and runs its chat; absent: this machine. */
  worker?: string;
  /** The tools its chat starts without. */
  disabledTools?: readonly string[];
};

/** What the installer needs from HUI; tests supply fakes. */
export type StaffDeps = {
  pack: StaffPack;
  createBot: (body: StaffBotInput) => Promise<{ id: string }>;
  /** Archives a bot without deleting it: its chat, memory, folder and ledger stay where they are. */
  archiveBot: (botId: string) => Promise<void>;
  /** Moves a bot record to a group label, as renaming a custom session group moves its Captain's group. */
  setBotGroup: (botId: string, group: string) => Promise<void>;
  /** Every bot this gateway knows, an archived one included. */
  bots: () => Promise<readonly StaffBot[]>;
  /** The configured session groups, which each get one Captain: the label the bot record carries, the worker its
   * sessions run on, and the project directory its sessions belong to. */
  groups: () => Promise<readonly StaffGroup[]>;
  /** The skills of one bot's own folder, there where its home is; undefined on a host that keeps none. */
  skills: (bot: Pick<StaffBot, "id" | "worker">) => Pick<BotSkillFiles, "read" | "write"> | undefined;
  readSettings: () => Promise<Settings>;
  writeSettings: (settings: Settings) => Promise<Settings>;
  /** The bot's own SOUL.md (`home.ts`), which defaults to the kind `soul`. */
  soul: Pick<BotFiles, "read" | "write">;
  stateFile?: string;
  now?: () => Date;
};

/** What the pack installed in one bot: the version it was last brought to, and the hash of every file HUI wrote. */
export type StaffBotState = {
  packVersion: number;
  installedAt: string;
  /** `skills/<name>/<file>` to the hash of the text HUI installed, never the operator's edits. */
  files: Record<string, string>;
  /** `soulHash` of the SOUL.md HUI installed, never the operator's edits. Absent on a record written before HUI tracked
   * the soul: that is the same as "no soul record", and the rest of the entry still counts. */
  soul?: string;
};

/** The installed pack: the home Captain, each group's Captain, and what the pack holds in each bot. */
export type StaffState = {
  version: 3;
  seededAt: string;
  /** The home Captain HUI seeded (no group). Deleting or archiving it is the opt-out: HUI never seeds another. Absent
   * while HUI has not seeded one, which is every record written before Captains. */
  botId?: string;
  /** Group label → the bot HUI seeded as that group's Captain. A group with no entry gets one at the next start; one
   * whose Captain the operator deleted or archived stays without. */
  captains: Record<string, string>;
  /** Bot id → what the pack installed there. */
  bots: Record<string, StaffBotState>;
};

/** What one run did in one bot: what happened to its SOUL.md, when the run had anything to say about it. */
export type StaffBotOutcome = {
  botId: string;
  /** The bot held pack text but no record: this run recorded it. */
  adopted: boolean;
  written: string[];
  /** Skills kept because a file of theirs differs from the pack. */
  kept: string[];
  /** `written`: an untouched soul took the newer pack text. `recorded`: it already held the shipped text, and this run
   * recorded its hash without writing the file. `kept`: it was edited or removed here, so the pack left it alone.
   * `unrecorded`: it differs from the shipped text and HUI has no record of installing it there, so only the operator can
   * say what it is. */
  soul?: "written" | "recorded" | "kept" | "unrecorded";
};

export type StaffOutcome = {
  /** HUI created a Captain this run: the home one, or a group's. */
  seeded: boolean;
  /** The home Captain, when HUI has one recorded; empty while it has never seeded one. */
  botId: string;
  bots: StaffBotOutcome[];
  routesAdded: string[];
  /** The Chief of Staff bots from before Captains that this run archived. */
  archived: string[];
  /** The bots this run could not archive, so `hui doctor` reports them and the next start tries again. */
  archiveFailed: string[];
};

/** One bot's worth of what an upgrade would do, without doing it. */
export type StaffBotPlan = {
  botId: string;
  name: string;
  adopted: boolean;
  /** Skills that take the shipped text: missing here, or untouched since HUI installed them. */
  updates: string[];
  /** Skills kept because a file differs from the shipped text, which the pack never overwrites. */
  kept: string[];
  /** The kept skills of `kept` whose difference HUI cannot account for: it has no record of installing them there, so
   * the text is either the operator's or an older pack's. Reported apart, because the operator is the only one who can
   * say which. */
  unrecorded: string[];
  /** Skills the pack no longer ships that this bot still holds untouched: reported, never deleted. */
  stale: string[];
  /** What an install would do with its SOUL.md. `update`: an untouched soul takes the shipped text. `record`: it already
   * holds that text, and only the hash gets recorded. `edited`: it was changed or removed here, so it is kept.
   * `unrecorded`: it differs and HUI has no record of installing it. Absent: the soul matches the record and the pack, so
   * nothing happens. */
  soul?: "update" | "record" | "edited" | "unrecorded";
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hashes(raw: unknown): Record<string, string> {
  const files: Record<string, string> = {};
  if (isRecord(raw)) for (const [path, hash] of Object.entries(raw)) if (typeof hash === "string") files[path] = hash;
  return files;
}

function statePath(deps: Pick<StaffDeps, "stateFile">): string {
  return deps.stateFile ?? STAFF_STATE_FILE;
}

/** One writer at a time for `staff.json`: two Captains seeded at once, or a creation during a start, must not each read
 * the same records and drop the other's. Same chain as the bot registry keeps for `bots.json`. */
let queued: Promise<unknown> = Promise.resolve();
function serialized<T>(operation: () => Promise<T>): Promise<T> {
  const run = queued.then(operation, operation);
  queued = run.catch(() => undefined);
  return run;
}

/** The recorded state, or undefined while HUI never seeded a pack. A corrupt record is treated as absent.
 *
 * A record written before Captains (`version: 2`) names one Chief of Staff HUI seeded: this reads it as a version 3
 * record with no home Captain and no group Captains, so the run archives that bot and seeds Captains fresh, while the
 * hashes it installed stay recorded per bot. */
export async function readStaffState(deps: Pick<StaffDeps, "stateFile">): Promise<StaffState | undefined> {
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(deps.stateFile ?? STAFF_STATE_FILE, "utf8"));
  } catch {
    return undefined;
  }
  if (!isRecord(raw) || typeof raw["botId"] !== "string" || !raw["botId"]) return undefined;
  const bots: Record<string, StaffBotState> = {};
  if (isRecord(raw["bots"])) {
    for (const [id, entry] of Object.entries(raw["bots"])) {
      if (!isRecord(entry)) continue;
      bots[id] = {
        packVersion: typeof entry["packVersion"] === "number" ? entry["packVersion"] : 0,
        installedAt: typeof entry["installedAt"] === "string" ? entry["installedAt"] : "",
        files: hashes(entry["files"]),
        ...(typeof entry["soul"] === "string" ? { soul: entry["soul"] } : {}),
      };
    }
  }
  const seededAt = typeof raw["seededAt"] === "string" ? raw["seededAt"] : "";
  // Before version 2 the seeded bot's hashes sat at the top level, and it was the only bot recorded.
  if (!bots[raw["botId"]]) {
    bots[raw["botId"]] = {
      packVersion: typeof raw["packVersion"] === "number" ? raw["packVersion"] : 0,
      installedAt: seededAt,
      files: hashes(raw["files"]),
    };
  }
  if (raw["version"] !== 3) return { version: 3, seededAt, captains: {}, bots };
  const captains: Record<string, string> = {};
  if (isRecord(raw["captains"])) {
    for (const [label, id] of Object.entries(raw["captains"])) if (typeof id === "string" && id) captains[label] = id;
  }
  return { version: 3, seededAt, botId: raw["botId"], captains, bots };
}

async function writeStaffState(deps: StaffDeps, state: StaffState): Promise<void> {
  const file = statePath(deps);
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${process.pid}.tmp`;
  // The home Captain's hashes are also written where version 1 and 2 kept the seeded bot's: `hui update --rollback` runs
  // a release whose reader only knows those shapes, so it must not find a file it reads as "nothing installed" and
  // rewrite as version 1, and it maintains the bot named by `botId` from its own entry under `bots`.
  const seeded = state.botId === undefined ? undefined : state.bots[state.botId];
  const written = {
    version: 3,
    seededAt: state.seededAt,
    ...(state.botId === undefined ? {} : { botId: state.botId }),
    captains: state.captains,
    bots: state.bots,
    ...(seeded ? { packVersion: seeded.packVersion, files: seeded.files } : {}),
  };
  try {
    await writeFile(temporary, `${JSON.stringify(written, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
    await rename(temporary, file);
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => {});
    throw error;
  }
}

/** The installed text of every pack file, by its pack path, from one bot's own skills. */
function installedText(skills: readonly BotOwnSkill[]): Map<string, string> {
  const installed = new Map<string, string>();
  for (const skill of skills) {
    installed.set(`skills/${skill.name}/SKILL.md`, skill.text);
    for (const file of skill.files ?? []) installed.set(`skills/${skill.name}/${file.path}`, file.text);
  }
  return installed;
}

/** A skill nobody touched since HUI installed it: every file it recorded there is still present with its hash, and the
 * folder holds nothing HUI did not write. Read from the record rather than the shipped pack, so a file a later version
 * adds does not look like an edit, and one it drops is not forgotten. */
function untouched(files: Record<string, string>, installed: Map<string, string>, skill: StaffPack["skills"][number]): boolean {
  const prefix = `skills/${skill.name}/`;
  const mine = Object.entries(files).filter(([path]) => path.startsWith(prefix));
  const held = [...installed.keys()].filter((path) => path.startsWith(prefix));
  return mine.length > 0 && mine.length === held.length && mine.every(([path, hash]) => {
    const text = installed.get(path);
    return text !== undefined && hashText(text) === hash;
  });
}

/** What to do with one skill: install it, update it because nobody touched it and its text changed, keep an edited
 * one, or leave it alone because it already matches the pack. */
function decision(files: Record<string, string>, installed: Map<string, string>, skill: StaffPack["skills"][number]): "write" | "keep" | "skip" {
  if (!installed.has(`skills/${skill.name}/SKILL.md`)) return "write";
  if (!untouched(files, installed, skill)) return "keep";
  return packFilePaths([skill]).some((file) => installed.get(file.path) !== file.text) ? "write" : "skip";
}

/** The record an adopted bot starts from: the shipped hash of every file it already holds byte for byte. A file it
 * holds in other text keeps no hash, so the pack keeps and reports it instead of guessing it was a shipped version. */
function adoptedFiles(installed: Map<string, string>, pack: StaffPack): Record<string, string> {
  const files: Record<string, string> = {};
  for (const file of packFilePaths(pack.skills)) if (installed.get(file.path) === file.text) files[file.path] = hashText(file.text);
  return files;
}

/** Whether a bot holds any of the shipped pack text: the sign that HUI installed the pack into it. A group and a
 * Captain title alone would adopt a bot the operator filed under a group. */
function holdsPack(installed: Map<string, string>, pack: StaffPack): boolean {
  return packFilePaths(pack.skills).some((file) => installed.get(file.path) === file.text);
}

/** Skills a bot still holds whole from a pack that no longer ships them at all: the folder is there, every file of it is
 * recorded and still matches. A file the pack dropped from a skill it still ships is not one, a folder already deleted
 * is not one, and neither is a folder with a file anybody touched or added, because deleting that folder would take text
 * the pack never owned. Reported, never deleted. */
function staleSkills(botState: StaffBotState, installed: Map<string, string>, pack: StaffPack): string[] {
  const shipped = new Set(packFilePaths(pack.skills).map((file) => file.path));
  const names = new Set<string>();
  for (const path of Object.keys(botState.files)) {
    if (shipped.has(path) || !/^skills\/[^/]+\/SKILL\.md$/u.test(path)) continue;
    names.add(path.split("/")[1]!);
  }
  return [...names].filter((name) => installed.has(`skills/${name}/SKILL.md`)
    && [...installed].every(([path, text]) => !path.startsWith(`skills/${name}/`) || botState.files[path] === hashText(text))).sort();
}

/** Whether a kept skill is provably one HUI wrote and somebody then changed: a file of it carries a recorded hash and no
 * longer matches. Without that proof, the difference is as likely to be an older pack's text, and only the operator can
 * say which it is. */
function edited(files: Record<string, string>, installed: Map<string, string>, skill: StaffPack["skills"][number]): boolean {
  return packFilePaths([skill]).some((file) => {
    const hash = files[file.path];
    if (hash === undefined) return false;
    const text = installed.get(file.path);
    return text === undefined || hashText(text) !== hash;
  });
}

/** One bot this run maintains, with the record it works from, the skills and SOUL.md it holds. */
type Target = {
  bot: StaffBot;
  recorded?: StaffBotState;
  installed: Map<string, string>;
  soul: string | undefined;
  skills: Pick<BotSkillFiles, "read" | "write">;
};

/** Every bot this run maintains: a recorded bot that still exists, plus one holding pack text that has none yet. An
 * archived bot, a deleted one, and one whose home is on a worker is left alone. */
async function targets(deps: StaffDeps, bots: readonly StaffBot[], state: StaffState): Promise<Target[]> {
  const kept: Target[] = [];
  for (const bot of bots) {
    if (bot.archived) continue;
    const recorded = state.bots[bot.id];
    // A bot HUI never recorded needs its group as well as the role: `group` is an ordinary field the operator can set on
    // any bot, and a bot with one copied pack skill must not receive the rest.
    if (bot.worker || (!recorded && !(bot.group && isCaptainBot(bot)))) continue;
    const skills = deps.skills(bot);
    if (!skills) continue;
    const installed = installedText(await skills.read(bot.id));
    if (recorded || holdsPack(installed, deps.pack)) kept.push({ bot, recorded, installed, soul: await deps.soul.read(bot.id), skills });
  }
  return kept;
}

/** What one bot's SOUL.md needs, read from its record and the text it holds: the outcome and the plan's wording for it,
 * the text to write when an untouched soul takes the shipped one, and the hash to record when the record changes. */
function soulDecision(deps: StaffDeps, recorded: StaffBotState | undefined, current: string | undefined): {
  outcome?: NonNullable<StaffBotOutcome["soul"]>;
  plan?: NonNullable<StaffBotPlan["soul"]>;
  write?: string;
  record?: string;
} {
  const shippedText = soulText(deps.pack.soul);
  const shippedHash = soulHash(shippedText);
  // Compare in the form the bot reads, not the bytes on disk: the port trims but keeps the line ends it found, so a
  // SOUL.md hand-edited to CRLF is the same soul as the one HUI shipped (`soulText`, `normalizeHomeFile`).
  const currentText = current === undefined ? undefined : soulText(current);
  // The bot already holds the shipped text, so only its record can be behind: a crash between the soul write and the
  // state write, or a hand edit that landed on that same text. Recording it heals the record instead of reporting an
  // edit that is not one. Nothing is written, because the text is already there.
  if (currentText === shippedText) {
    if (recorded?.soul === shippedHash) return {};
    return { outcome: "recorded", plan: "record", record: shippedHash };
  }
  // Other text with no soul record: only the operator can say what it is, so it is reported and left alone.
  if (recorded?.soul === undefined) return { outcome: "unrecorded", plan: "unrecorded" };
  // A recorded hash that no longer matches its text: somebody edited or removed the soul, so the pack leaves it alone.
  if (recorded.soul !== soulHash(currentText ?? "")) return { outcome: "kept", plan: "edited" };
  // Recorded and unchanged, and the pack has other text: an untouched soul follows the pack.
  return { outcome: "written", plan: "update", write: shippedText, record: shippedHash };
}

/** What one bot needs, read from its own skills, its SOUL.md and its record; `state` is the record to write back. */
function review(deps: StaffDeps, recorded: StaffBotState | undefined, installed: Map<string, string>, current: string | undefined) {
  const adopted = !recorded;
  const state: StaffBotState = recorded ?? {
    packVersion: deps.pack.version,
    installedAt: (deps.now?.() ?? new Date()).toISOString(),
    files: adoptedFiles(installed, deps.pack),
  };
  const writes: BotOwnSkill[] = [];
  const kept: string[] = [];
  const unrecorded: string[] = [];
  const installedHashes: Record<string, string> = {};
  for (const skill of deps.pack.skills) {
    const action = decision(state.files, installed, skill);
    if (action === "skip") continue;
    if (action === "keep") {
      kept.push(skill.name);
      if (!edited(state.files, installed, skill)) unrecorded.push(skill.name);
      continue;
    }
    writes.push({ name: skill.name, text: skill.text, ...(skill.files.length ? { files: skill.files } : {}) });
    for (const file of packFilePaths([skill])) installedHashes[file.path] = hashText(file.text);
  }
  return { adopted, state, writes, installedHashes, kept, unrecorded, stale: staleSkills(state, installed, deps.pack), soul: soulDecision(deps, recorded, current) };
}

/** Brings the pack current in one bot that carries it, and records what it installed. */
async function maintain(deps: StaffDeps, state: StaffState, target: Target): Promise<StaffBotOutcome | undefined> {
  const { bot, recorded, installed, soul, skills } = target;
  const { adopted, state: next, writes, installedHashes, kept, soul: soulStep } = review(deps, recorded, installed, soul);
  // The soul goes in before the skills, all of it inside the record that follows: a soul write that fails then leaves no
  // skill written behind it. A soul written without its record loses nothing either, because the next run reads the
  // shipped text and heals the record as "recorded" (`soulDecision`).
  if (soulStep.write !== undefined) await deps.soul.write(bot.id, soulStep.write);
  if (writes.length) await skills.write(bot.id, writes);
  Object.assign(next.files, installedHashes);
  if (soulStep.record !== undefined) next.soul = soulStep.record;
  if (writes.length || adopted || soulStep.record !== undefined) {
    if (writes.length || adopted || soulStep.write !== undefined) next.packVersion = deps.pack.version;
    state.bots[bot.id] = next;
    // Recorded before the next bot, so a failure there cannot lose what this one received.
    await writeStaffState(deps, state);
  }
  if (writes.length || kept.length || adopted || soulStep.outcome !== undefined) {
    return { botId: bot.id, adopted, written: writes.map((skill) => skill.name), kept, ...(soulStep.outcome ? { soul: soulStep.outcome } : {}) };
  }
  return undefined;
}

/** Writes the pack into a Captain HUI has just seeded, on the host that keeps its home, and records what it installed. A
 * Captain on a worker is dressed there once: its home is that machine's, so a later start here does not maintain it.
 * Answers the skills it wrote. */
async function dressCaptain(deps: StaffDeps, state: StaffState, botId: string): Promise<string[]> {
  const bot = (await deps.bots()).find((each) => each.id === botId);
  const skills = bot ? deps.skills(bot) : undefined;
  const files: Record<string, string> = {};
  let written: string[] = [];
  if (skills) {
    written = deps.pack.skills.map((skill) => skill.name);
    await skills.write(botId, deps.pack.skills.map((skill) => ({ name: skill.name, text: skill.text, ...(skill.files.length ? { files: skill.files } : {}) })));
    for (const file of packFilePaths(deps.pack.skills)) files[file.path] = hashText(file.text);
  }
  state.bots[botId] = {
    packVersion: deps.pack.version,
    installedAt: (deps.now?.() ?? new Date()).toISOString(),
    files,
    soul: soulHash(deps.pack.soul),
  };
  await writeStaffState(deps, state);
  return written;
}

/** Creates one Captain: the home one of no group, or a group's, on the machine the group's sessions run on. */
async function createCaptain(deps: StaffDeps, group: StaffGroup | undefined): Promise<{ id: string }> {
  return deps.createBot({
    name: group ? `${deps.pack.bot.name} · ${group.label}` : deps.pack.bot.name,
    title: deps.pack.bot.title,
    description: group ? `${deps.pack.bot.description} For the ${group.label} group.` : deps.pack.bot.description,
    soul: soulText(deps.pack.soul),
    ...(group ? { group: group.label } : {}),
    ...(group?.worker ? { worker: group.worker } : {}),
    // A Captain delegates, steers and reports: the coding tools stay off, and the operator can turn any of them back on
    // in Tools & skills when one really has to read or write a file itself. The home Captain keeps the pack's own seed.
    ...(group ? { disabledTools: CAPTAIN_DISABLED_TOOLS } : {}),
  });
}

/**
 * Writes the pack's skills into every bot that carries it, gives an untouched SOUL.md the shipped text, and merges its
 * routes. Seeds the home Captain and one Captain per configured session group when HUI has not recorded them yet, and
 * archives the Chief of Staff bots it replaced; a Captain the operator deleted or archived stays gone. `seed: false`
 * only maintains the pack in the bots that carry it: it neither creates a Captain nor archives a bot (`hui doctor`'s own
 * checks own those: `cli/doctor-captains.ts`).
 */
export async function ensureStaff(deps: StaffDeps, options: { seed?: boolean } = {}): Promise<StaffOutcome> {
  return serialized(() => install(deps, options));
}

async function install(deps: StaffDeps, options: { seed?: boolean }): Promise<StaffOutcome> {
  const seed = options.seed !== false;
  let state = await readStaffState(deps);
  let seeded = false;
  if (!state) {
    if (!seed) throw new Error("The staff pack was never installed on this gateway.");
    state = { version: 3, seededAt: (deps.now?.() ?? new Date()).toISOString(), captains: {}, bots: {} };
  }

  // The Chief of Staff bots the Captain pack replaced are archived once, and keep their chat, memory and folder: nothing
  // is migrated. An already archived one is left where it is, and one this run cannot archive is reported.
  const archived: string[] = [];
  const archiveFailed: string[] = [];
  for (const bot of seed ? await deps.bots() : []) {
    if (bot.archived || !isLegacyChiefBot(bot)) continue;
    try {
      await deps.archiveBot(bot.id);
      archived.push(bot.id);
    } catch {
      archiveFailed.push(bot.id);
    }
  }

  const outcomes: StaffBotOutcome[] = [];
  // The home Captain: seeded once, and never again once HUI recorded it, which is how deleting or archiving it opts out.
  if (seed && state.botId === undefined) {
    const bot = await createCaptain(deps, undefined);
    state.botId = bot.id;
    // Recorded before the files go in, so a crash in between cannot seed a second one.
    state.bots[bot.id] = { packVersion: deps.pack.version, installedAt: (deps.now?.() ?? new Date()).toISOString(), files: {}, soul: soulHash(deps.pack.soul) };
    await writeStaffState(deps, state);
    outcomes.push({ botId: bot.id, adopted: false, written: await dressCaptain(deps, state, bot.id), kept: [] });
    seeded = true;
  }

  // One Captain per configured session group, recorded by its label the same way. A group that names no project
  // directory gets none, because that directory is where the sessions its Captain starts run; a group whose machine is
  // a worker that is not connected gets none this run and is tried again at the next start.
  for (const group of seed ? await deps.groups() : []) {
    if (state.captains[group.label] || !group.cwd) continue;
    let bot: { id: string };
    try {
      bot = await createCaptain(deps, group);
    } catch (error) {
      if (error instanceof BotWorkerOfflineError) continue;
      throw error;
    }
    state.captains[group.label] = bot.id;
    state.bots[bot.id] = { packVersion: deps.pack.version, installedAt: (deps.now?.() ?? new Date()).toISOString(), files: {}, soul: soulHash(deps.pack.soul) };
    // Recorded before the files go in, so a crash in between cannot seed a second one for the group.
    await writeStaffState(deps, state);
    outcomes.push({ botId: bot.id, adopted: false, written: await dressCaptain(deps, state, bot.id), kept: [] });
    seeded = true;
  }

  for (const target of await targets(deps, await deps.bots(), state)) {
    const outcome = await maintain(deps, state, target);
    if (outcome) outcomes.push(outcome);
  }

  const routesAdded = await mergeRoutes(deps, deps.pack.routes);
  if (seeded) await writeStaffState(deps, state);
  return { seeded, botId: state.botId ?? "", bots: outcomes, routesAdded, archived, archiveFailed };
}

/**
 * Seeds the Captain of one custom session group now, when the operator creates the group: the bot, its pack and its
 * record are the ones the next start would have made, so a new group has its Captain at once. Answers the group's
 * Captain, the one it already has, or undefined when the group names no project directory, HUI seeded no pack yet, or
 * the group's machine is a worker that is not connected.
 */
export async function ensureGroupCaptain(deps: StaffDeps, group: StaffGroup): Promise<string | undefined> {
  return serialized(async () => {
    const state = await readStaffState(deps);
    if (!state) return undefined;
    const existing = state.captains[group.label];
    if (existing) return existing;
    if (!group.cwd) return undefined;
    let bot: { id: string };
    try {
      bot = await createCaptain(deps, group);
    } catch (error) {
      if (error instanceof BotWorkerOfflineError) return undefined;
      throw error;
    }
    state.captains[group.label] = bot.id;
    state.bots[bot.id] = { packVersion: deps.pack.version, installedAt: (deps.now?.() ?? new Date()).toISOString(), files: {}, soul: soulHash(deps.pack.soul) };
    // Recorded before the files go in, so a crash in between cannot seed a second Captain for the group.
    await writeStaffState(deps, state);
    await dressCaptain(deps, state, bot.id);
    await mergeRoutes(deps, deps.pack.routes);
    return bot.id;
  });
}

/**
 * Follows a custom session group renamed from `from` to `to`: the record of the group's Captain moves to the new label
 * and the Captain's bot record moves with it, so the group keeps its Captain (its folder, memory and chat) and the next
 * gateway start seeds no second one for the new label. A group that has no Captain keeps none.
 */
export async function renameGroupCaptain(deps: StaffDeps, from: string, to: string): Promise<void> {
  if (from === to) return;
  return serialized(async () => {
    const state = await readStaffState(deps);
    const botId = state?.captains[from];
    if (!state || !botId) return;
    delete state.captains[from];
    state.captains[to] = botId;
    // Recorded before the bot moves, so a crash in between cannot seed a second Captain for the new label.
    await writeStaffState(deps, state);
    await deps.setBotGroup(botId, to);
  });
}

/** Adds the pack's routes the operator does not have, by name only. Never replaces or removes one. */
async function mergeRoutes(deps: StaffDeps, routes: readonly StaffRoute[]): Promise<string[]> {
  const settings = await deps.readSettings();
  const existing = new Set(settings.models.routes.map((route) => route.name));
  const missing = routes.filter((route) => !existing.has(route.name));
  if (!missing.length) return [];
  await deps.writeSettings({
    ...settings,
    models: { ...settings.models, routes: [...settings.models.routes, ...missing.map((route) => ({ ...route }))] },
  });
  return missing.map((route) => route.name);
}

/** Records the pack HUI has just written into a Captain, its SOUL.md included, so the next start can tell its files
 * from the operator's. A gateway that never seeded a pack has nothing to record into, and the next start seeds one. */
export async function recordCaptain(deps: StaffDeps, botId: string): Promise<void> {
  return serialized(async () => {
    const state = await readStaffState(deps);
    if (!state) return;
    const files: Record<string, string> = {};
    for (const file of packFilePaths(deps.pack.skills)) files[file.path] = hashText(file.text);
    state.bots[botId] = { packVersion: deps.pack.version, installedAt: (deps.now?.() ?? new Date()).toISOString(), files, soul: soulHash(deps.pack.soul) };
    await writeStaffState(deps, state);
  });
}

/** What an upgrade would do, without doing it: which skills get the shipped text, which are kept as edited, which the
 * pack no longer ships, and what happens to each soul. Writes no state and no SOUL.md; a record HUI never wrote is not
 * created here. */
export async function staffPlan(deps: StaffDeps): Promise<{ botId?: string; bots: StaffBotPlan[] }> {
  const state = await readStaffState(deps);
  if (!state) return { bots: [] };
  return {
    ...(state.botId === undefined ? {} : { botId: state.botId }),
    bots: (await targets(deps, await deps.bots(), state)).map(({ bot, recorded, installed, soul }) => {
      const { adopted, writes, kept, unrecorded, stale, soul: soulStep } = review(deps, recorded, installed, soul);
      return {
        botId: bot.id,
        name: bot.name,
        adopted,
        updates: writes.map((skill) => skill.name),
        kept,
        unrecorded,
        stale,
        ...(soulStep.plan ? { soul: soulStep.plan } : {}),
      };
    }),
  };
}

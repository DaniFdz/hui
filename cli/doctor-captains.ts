/**
 * `hui doctor`: the Captains of the staff pack (`staff/`, the Captain pack). The gateway seeds one home Captain and one
 * Captain for every custom session group, and archives every Chief of Staff bot the pack replaced
 * (`server/staff/service.ts`). This check reports what a gateway that has not started since the upgrade still holds,
 * and what only the gateway or the operator can settle:
 *
 * - **A Chief of Staff still active.** `--fix` archives it in `bots.json`, and archives its chat's session record with
 *   it, keeping the chat, memory, folder and ledger where they are: nothing is migrated. Its enabled routines are left as
 *   they are, because doctor does not own the automation file: an archived bot receives no message, so a routine that
 *   fires is refused until the operator restores the bot or disables or removes the routine.
 * - **A Captain by its title only.** Its title marks it a Captain and its record does not say so, which is one rename
 *   away from losing the role `captain-title.ts` reads: `--fix` adopts it (`captain: true`).
 * - **A Captain whose chat works outside its own bot folder.** Reported with both paths, and `--fix` moves it exactly as
 *   Settings → Workspace does, while the gateway is stopped: the Durable conversation's directory first, then its session
 *   record, then its bot record, so a crash between the steps leaves the check able to finish on its next run. The bot's
 *   home, pack, group and project are never touched. A Captain on a worker keeps its chat and home on that machine, which
 *   doctor does not read offline, so it checks only the Captains whose chats this machine keeps.
 * - **A configured session group with a project directory and no Captain.** Blocked: only the gateway creates one, so
 *   starting it is the fix. A group that names no directory gets no Captain, because that is where its Captain's
 *   sessions run; and a group whose Captain `staff.json` already records is left alone, because deleting or archiving
 *   a Captain is the opt-out.
 *
 * Every write is the registry's own: `bots.json` through `BotRegistry`, the session registry through `updateRegistry`,
 * each copied to `backups/` before the first change.
 */
import { constants } from "node:fs";
import { copyFile, mkdir, readFile, realpath, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

import { BOTS_DIR, BOTS_FILE, BotRegistry, parseBotRecord } from "../server/bots/bots.ts";
import { isCaptainBot, isCaptainTitle, isLegacyChiefBot } from "../server/bots/captain-title.ts";
import { backupRegistry, readRegistry, readSessionGroups, updateRegistry, type SessionRecord } from "../server/sessions/sessions.ts";
import { readStaffState } from "../server/staff/service.ts";
import type { BotRecord } from "../server/bots-format.ts";
import type { DoctorCheck, DoctorItem, DoctorResult } from "./doctor-types.ts";

const ID = "captains";
const TITLE = "Captains";

export type CaptainsDoctorOptions = {
  /** `bots.json`: the registry the gateway writes. */
  file?: string;
  /** The folder holding each bot's home, `<dir>/<id>`. */
  dir?: string;
  /** `staff.json`: where HUI records the home Captain and each group's Captain. */
  stateFile?: string;
};

/** The registry, as the check reads it: a broken file is reported, never thrown. A record the gateway would refuse is
 * not one whose folder can be judged. */
async function readBots(file: string): Promise<{ bots: readonly BotRecord[]; problem?: string }> {
  let source: string;
  try {
    source = await readFile(file, "utf8");
  } catch (error) {
    if ((error as { code?: unknown }).code === "ENOENT") return { bots: [] };
    return { bots: [], problem: `bots.json could not be read: ${error instanceof Error ? error.message : String(error)}` };
  }
  try {
    const parsed = JSON.parse(source) as { bots?: unknown };
    if (typeof parsed !== "object" || parsed === null || !Array.isArray(parsed.bots)) {
      return { bots: [], problem: "bots.json has an invalid shape: fix or move it, then run hui doctor again." };
    }
    return { bots: parsed.bots.flatMap((raw): BotRecord[] => {
      const bot = parseBotRecord(raw);
      return bot ? [bot] : [];
    }) };
  } catch {
    return { bots: [], problem: "bots.json is not valid JSON: fix or move it, then run hui doctor again." };
  }
}

/** Whether two paths name one directory: resolved, then as the filesystem resolves them when both can be, so a symlinked
 * configuration directory is not reported as a different folder. */
async function sameDirectory(a: string, b: string): Promise<boolean> {
  if (resolve(a) === resolve(b)) return true;
  const real = (path: string) => realpath(path).catch(() => path);
  return (await real(a)) === (await real(b));
}

/** Why a Captain outside its folder cannot be moved now, or undefined when `--fix` can move it. */
async function blockedReason(own: string, record: SessionRecord | undefined): Promise<string | undefined> {
  if (!record) return "its chat is missing from HUI's session registry, so restore the record or the bot first";
  if (record.worker) return `its chat runs on ${record.worker}, so start the gateway there and move it in Settings → Workspace`;
  if (record.tool !== "durable" || !record.piSessionFile?.startsWith("durable:")) {
    return "its chat has no Durable conversation to move, so start the gateway and move it in Settings → Workspace";
  }
  // As for a PI session: a gateway sends an interrupted run a recovery prompt at its next start, and moving it first
  // would resume that run in another directory.
  if (record.runStartedAt) return "it has an interrupted run, so start the gateway and let the run finish or stop it, then run hui doctor --fix again";
  const folder = await stat(own).catch(() => undefined);
  if (!folder?.isDirectory()) return `its own folder ${own} is missing, so restore it first`;
  return undefined;
}

const label = (bot: BotRecord): string => `${bot.name} (@${bot.handle})`;
const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** One thing this check found, and what `--fix` does with it. */
type Found = {
  result?: DoctorResult;
  /** Chief of Staff bots from before Captains that are still active. */
  legacy: BotRecord[];
  /** Captains whose title marks the role and whose record does not carry it. */
  adopts: BotRecord[];
  /** Captains on this machine whose chat works outside their own folder. */
  folders: Array<{ bot: BotRecord; own: string; blocked?: string }>;
  /** Configured groups with a project directory and no Captain. */
  missing: { label: string }[];
  /** Captains whose chat is on a worker, which doctor does not read offline. */
  remote: BotRecord[];
  captains: BotRecord[];
};

export function createCaptainsCheck(options: CaptainsDoctorOptions = {}): DoctorCheck {
  const file = options.file ?? BOTS_FILE;
  const dir = options.dir ?? BOTS_DIR;
  const stateFile = options.stateFile;

  async function inspectAll(): Promise<Found> {
    const { bots, problem } = await readBots(file);
    if (problem) {
      return {
        result: { id: ID, title: TITLE, status: "issue", summary: "bots.json could not be read", items: [], notes: [problem] },
        legacy: [], adopts: [], folders: [], missing: [], remote: [], captains: [],
      };
    }
    const legacy = bots.filter((bot) => !bot.archived && isLegacyChiefBot(bot));
    const adopts = bots.filter((bot) => !bot.archived && bot.chief !== true && bot.captain !== true && isCaptainTitle(bot.title));
    const captains = bots.filter((bot) => !bot.archived && isCaptainBot(bot));
    const remote = captains.filter((bot) => bot.worker);
    const local = captains.filter((bot) => !bot.worker);
    const folders: Found["folders"] = [];
    let records: readonly SessionRecord[] | undefined;
    for (const bot of local) {
      const own = join(dir, bot.id);
      if (await sameDirectory(bot.cwd, own)) continue;
      records ??= await readRegistry();
      const blocked = await blockedReason(own, records.find((record) => record.id === bot.sessionId));
      folders.push({ bot, own, ...(blocked ? { blocked } : {}) });
    }
    // Only the gateway seeds a Captain, so a group it has not seen since it was configured is reported as blocked. A
    // label already recorded in `staff.json` is not missing one: deleting or archiving that Captain is the opt-out, and
    // the gateway's next start creates none for it.
    const staff = await readStaffState(stateFile === undefined ? {} : { stateFile });
    const withCaptain = new Set([
      ...captains.flatMap((bot) => bot.group ? [bot.group] : []),
      ...Object.keys(staff?.captains ?? {}),
    ]);
    const missing = (await readSessionGroups()).filter((group) => group.cwd && !withCaptain.has(group.label))
      .map((group) => ({ label: group.label }));
    const items: DoctorItem[] = [
      ...legacy.map((bot) => ({
        id: `legacy:${bot.id}`, label: label(bot), status: "issue" as const,
        detail: "it is a Chief of Staff from before Captains: --fix archives it, keeping its chat, memory and folder",
      })),
      ...adopts.map((bot) => ({
        id: `captain:${bot.id}`, label: label(bot), status: "issue" as const,
        detail: "its title says it is a Captain and its record does not, so a rename would take its role away: --fix marks it a Captain",
      })),
      ...folders.map(({ bot, own, blocked }) => ({
        id: bot.id, label: label(bot), status: blocked ? "blocked" as const : "issue" as const,
        detail: `works in ${bot.cwd}, not in its own folder ${own}: ${blocked ?? "--fix moves its chat there"}`,
      })),
      ...missing.map((group) => ({
        id: `group:${group.label}`, label: group.label, status: "blocked" as const,
        detail: "this group has a project directory and no Captain: start the gateway, and its next start creates one",
      })),
    ];
    const moving = folders.filter((each) => !each.blocked).length;
    const stuck = folders.length - moving;
    return {
      legacy, adopts, folders, missing, remote, captains,
      result: {
        id: ID,
        title: TITLE,
        status: items.length ? "issue" : "ok",
        summary: [
          ...(legacy.length ? [`${count(legacy.length, "Chief of Staff bot", "Chief of Staff bots")} still active`] : []),
          ...(adopts.length ? [`${count(adopts.length, "bot", "bots")} marked a Captain by title only`] : []),
          ...(moving ? [`${count(moving, "Captain still works", "Captains still work")} outside ${moving === 1 ? "its" : "their"} own folder`] : []),
          ...(stuck ? [`${count(stuck, "Captain needs", "Captains need")} the operator before moving`] : []),
          ...(missing.length ? [`${count(missing.length, "group has", "groups have")} no Captain yet`] : []),
        ].join("; ") || (captains.length ? "Every Captain on this machine works in its own folder" : "No Captain bot exists"),
        items,
        notes: [
          ...(legacy.length ? ["Archiving keeps a Chief of Staff's chat, memory, folder and ledger: nothing is migrated, and HUI never seeds one again."] : []),
          ...(moving ? ["hui doctor --fix moves each Captain's chat to its own folder while the gateway is stopped; the sessions it starts still run in its group's project."] : []),
          ...(missing.length ? ["Only the gateway creates a Captain: start it, and its next start seeds one for each group that names a project directory."] : []),
          ...(remote.length
            ? [`${count(remote.length, "A Captain", "Captains")} on a worker (${remote.map((bot) => `@${bot.handle}`).join(", ")}) keeps the chat and home there: hui doctor does not read a worker's home offline, so it does not check that folder.`]
            : []),
        ],
      },
    };
  }

  async function inspect(): Promise<DoctorResult> {
    return (await inspectAll()).result!;
  }

  /** Where `--fix` keeps its copy of each registry before the first write, as `hui doctor` promises. */
  async function backupBots(): Promise<string> {
    const directory = join(dirname(file), "backups");
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const backup = join(directory, `bots-${new Date().toISOString().replace(/[:.]/gu, "-")}.json`);
    await copyFile(file, backup, constants.COPYFILE_EXCL);
    return backup;
  }

  async function fix(): Promise<DoctorResult> {
    const before = await inspectAll();
    const found = before.result!;
    if (!found.items.some((item) => item.status === "issue")) return found;
    const done: DoctorItem[] = [];
    let registryBackup: string | undefined;
    let botsBackup: string | undefined;
    // The roles first, in one write of `bots.json`: a Chief of Staff archived and a Captain's role adopted.
    const archived = new Set(before.legacy.map((bot) => bot.id));
    const adopted = new Set(before.adopts.map((bot) => bot.id));
    if (archived.size || adopted.size) {
      try {
        botsBackup = await backupBots();
        const now = new Date().toISOString();
        const updated = await new BotRegistry(file).update((current) => ({ bots: current.map((bot) => {
          if (archived.has(bot.id)) return { ...bot, archived: true as const, updatedAt: now };
          if (adopted.has(bot.id)) return { ...bot, captain: true as const, updatedAt: now };
          return bot;
        }), result: true }));
        if (!updated) throw new Error("bots.json changed while doctor ran; run hui doctor again");
        // A Chief of Staff's chat is archived with it, as `bots.archive` leaves them: the chat stays where it is.
        const chats = new Set(before.legacy.map((bot) => bot.sessionId));
        if (chats.size) {
          registryBackup = await backupRegistry();
          await updateRegistry((current) => current.map((session) => archived.size && chats.has(session.id) && !session.archived
            ? { ...session, archived: true }
            : session));
        }
        for (const bot of before.legacy) {
          done.push({ id: `legacy:${bot.id}`, label: label(bot), status: "fixed", detail: "archived it, keeping its chat, memory and folder" });
        }
        for (const bot of before.adopts) {
          done.push({ id: `captain:${bot.id}`, label: label(bot), status: "fixed", detail: "marked it a Captain, as its title says" });
        }
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        for (const bot of before.legacy) done.push({ id: `legacy:${bot.id}`, label: label(bot), status: "failed", detail });
        for (const bot of before.adopts) done.push({ id: `captain:${bot.id}`, label: label(bot), status: "failed", detail });
      }
    }
    // Then every Captain whose chat works outside its own folder.
    const records = before.folders.some((each) => !each.blocked) ? await readRegistry() : [];
    let host: import("../server/runtimes/durable-host.ts").DurableHost | undefined;
    let conversations: typeof import("../server/bots/conversations.ts") | undefined;
    /** Opens the store only once a Captain really has to move, so an all-blocked report never touches it. */
    const store = async () => {
      if (host) return host;
      const [{ DurableHost, DURABLE_DIR }, imported, { resolvePiAgentDir }] = await Promise.all([
        import("../server/runtimes/durable-host.ts"),
        import("../server/bots/conversations.ts"),
        import("../server/pi/paths.ts"),
      ]);
      const created = new DurableHost({ dir: DURABLE_DIR, agentDir: resolvePiAgentDir(), resume: false });
      created.configureDurableBots(null);
      await created.open();
      host = created;
      conversations = imported;
      return created;
    };
    try {
      for (const { bot, own } of before.folders.filter((each) => !each.blocked)) {
        try {
          // Another run moved it since the report: leave it, and leave no item for work already done.
          if (await sameDirectory(bot.cwd, own)) continue;
          const record = records.find((candidate) => candidate.id === bot.sessionId);
          const blocked = await blockedReason(own, record);
          if (blocked) throw new Error(blocked);
          if (!record?.piSessionFile) throw new Error("its chat has no Durable conversation to move");
          const durable = await store();
          // Both registries are copied before the first write, so an interrupted fix is retried from a known state.
          registryBackup ??= await backupRegistry();
          botsBackup ??= await backupBots();
          // The order is Settings → Workspace's: the chat's own directory, then its session record, then the bot whose
          // folder this check reads. A crash in between leaves the bot record stale, so the next run reports and finishes.
          await conversations!.configureBotConversation(durable, record.piSessionFile, { cwd: own });
          const sessions = await updateRegistry((current) => current.map((session) => session.id === record.id ? { ...session, cwd: own } : session));
          if (sessions.find((session) => session.id === record.id)?.cwd !== own) {
            throw new Error("its session record changed while doctor ran; run hui doctor again");
          }
          const now = new Date().toISOString();
          const updated = await new BotRegistry(file).update((current) => ({
            bots: current.map((each) => each.id === bot.id ? { ...each, cwd: own, updatedAt: now } : each),
            result: current.some((each) => each.id === bot.id),
          }));
          if (!updated) throw new Error("its bot record changed while doctor ran; run hui doctor again");
          done.push({
            id: bot.id, label: label(bot), status: "fixed",
            detail: `moved its chat to ${own}`,
          });
        } catch (error) {
          done.push({ id: bot.id, label: label(bot), status: "failed", detail: error instanceof Error ? error.message : String(error) });
        }
      }
    } finally {
      await host?.close();
    }
    const after = (await inspectAll()).result!;
    if (!done.length) return after;
    const failed = done.some((item) => item.status === "failed");
    return {
      ...after,
      status: after.status === "issue" ? "issue" : failed ? "issue" : "fixed",
      summary: failed ? "Something could not be fixed: see the failed items" : after.summary,
      items: [...done, ...after.items.filter((item) => !done.some((each) => each.id === item.id))],
      notes: [
        ...after.notes,
        ...(registryBackup ? [`Registry backup: ${registryBackup}`] : []),
        ...(botsBackup ? [`Bot registry backup: ${botsBackup}`] : []),
      ],
    };
  }

  return { id: ID, title: TITLE, inspect, fix };
}

export const captainsCheck = createCaptainsCheck();

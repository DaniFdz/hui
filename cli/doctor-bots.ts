/**
 * `hui doctor`: bots from before the prompt split. A bot's persona used to be one SOUL.md, with what it knew
 * under "What you already know"; it now has SOUL.md (who it is), USER.md (what it knows about the operator), MEMORY.md
 * (what it chose to keep) and an optional BOOTSTRAP.md.
 *
 * The check reads each local bot's home. A recognized memory section is an issue that `--fix` moves to MEMORY.md; the
 * rest of a single-file soul needs judgement (a preference is not a rule), so the check names the command that asks the
 * bot to sort it itself, `hui bot split`, and fails until bots.json marks the bot `split` (every bot created since, each
 * one the gateway found without a SOUL.md at its start, and each one `hui bot split` asked): a USER.md or MEMORY.md
 * proves nothing, since `--fix` writes MEMORY.md itself. A bot on a worker keeps its home there, and doctor runs offline:
 * it names the command until the bot is marked and leaves the files to that host. An archived bot is never asked, since
 * it takes no messages.
 *
 * It also keeps the mark of the bots HUI ships (`bots/defaults.ts`): `bot-defaults.json` remembers that Steve was seeded,
 * and his record carries `shipped`. An older HUI that rewrote `bots.json` could have dropped that field, which would
 * leave HUI's own bot looking like one the operator made (and exportable); `--fix` puts it back.
 *
 * A bot's chief of staff role used to be read from its title alone, and is stored as `chief` now (`chief-title.ts`): a bot
 * whose title marks it a chief and whose record does not say so is one rename away from losing its powers, so the check
 * reports it and `--fix` adopts it. Nothing reads it differently in the meantime: the title still answers while the field
 * is absent, so a bot is never a chief one run and not the next.
 */
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { BOT_FILE_LIMITS, BOT_FILE_NAMES } from "../server/bots-format.ts";
import { BOTS_DIR, BOTS_FILE } from "../server/bots/bots.ts";
import { isChiefTitle } from "../server/bots/chief-title.ts";
import { DefaultBotsStore, type DefaultBotSeed } from "../server/bots/defaults.ts";
import { readHomeFile, writeHomeFile } from "../server/bots/durable.ts";
import { splitKnownSection } from "../server/bots/templates/mapping.ts";
import type { DoctorCheck, DoctorItem, DoctorResult } from "./doctor-types.ts";

type StoredBot = { id: string; handle: string; name: string; title?: string; chief?: true; worker?: string; archived?: true; split?: true; shipped?: string };

export type BotsDoctorOptions = {
  /** `bots.json`: the registry the gateway writes. */
  file?: string;
  /** The folder holding each bot's home, `<dir>/<id>`. */
  dir?: string;
  /** `bot-defaults.json`: the marker of the bots HUI shipped and seeded; absent: beside `bots.json`. */
  defaultsFile?: string;
};

/** The registry, as the check reads it: a broken file is reported, never thrown. */
async function readBots(file: string): Promise<{ bots: StoredBot[]; problem?: string }> {
  let source: string;
  try {
    source = await readFile(file, "utf8");
  } catch (error) {
    if ((error as { code?: unknown }).code === "ENOENT") return { bots: [] };
    return { bots: [], problem: `bots.json could not be read: ${error instanceof Error ? error.message : String(error)}` };
  }
  try {
    const parsed = JSON.parse(source) as { bots?: unknown };
    const bots = (Array.isArray(parsed.bots) ? parsed.bots : []).flatMap((raw): StoredBot[] => {
      if (typeof raw !== "object" || raw === null) return [];
      const { id, handle, name, title, chief, worker, archived, split, shipped } = raw as Record<string, unknown>;
      if (typeof id !== "string" || typeof handle !== "string" || typeof name !== "string") return [];
      return [{
        id, handle, name,
        ...(typeof title === "string" && title.trim() ? { title } : {}),
        ...(chief === true ? { chief: true as const } : {}),
        ...(typeof worker === "string" && worker ? { worker } : {}),
        ...(archived === true ? { archived: true as const } : {}),
        ...(split === true ? { split: true as const } : {}),
        ...(typeof shipped === "string" && shipped.trim() ? { shipped } : {}),
      }];
    });
    return { bots };
  } catch {
    return { bots: [], problem: "bots.json is not valid JSON: fix or move it, then run hui doctor again." };
  }
}

export function createBotsCheck(options: BotsDoctorOptions = {}): DoctorCheck {
  const file = options.file ?? BOTS_FILE;
  const dir = options.dir ?? BOTS_DIR;
  const defaultsFile = options.defaultsFile ?? join(dirname(file), "bot-defaults.json");

  /** The bots HUI seeded, by key; a marker it cannot read says nothing, and HUI leaves that file alone. */
  async function seeded(): Promise<Record<string, DefaultBotSeed>> {
    const read = await new DefaultBotsStore(defaultsFile).read();
    return read.ok ? read.marker.seeded : {};
  }

  /** The bots whose record lost the mark `bot-defaults.json` gives it: it was seeded as HUI's own. */
  function lostMarks(bots: readonly StoredBot[], markers: Record<string, DefaultBotSeed>): Array<{ bot: StoredBot; key: string }> {
    return Object.entries(markers).flatMap(([key, seed]) => {
      // A marker whose record is gone was deleted on purpose: nothing to restore, and it is never seeded again.
      const bot = seed.botId ? bots.find((each) => each.id === seed.botId) : undefined;
      return bot && bot.shipped !== key ? [{ bot, key }] : [];
    });
  }

  type Inspection = {
    result: DoctorResult;
    /** The bots whose mark `--fix` restores. */
    restores: Array<{ bot: StoredBot; key: string }>;
    /** The chief-titled bots whose record `--fix` marks a chief. */
    adopts: StoredBot[];
    /** The bots whose SOUL.md still holds a memory section. */
    sections: StoredBot[];
  };

  async function inspectAll(): Promise<Inspection> {
    const { bots, problem } = await readBots(file);
    if (problem) {
      const result: DoctorResult = { id: "bots", title: "Bot files", status: "issue", summary: "bots.json could not be read", items: [], notes: [problem] };
      return { result, restores: [], adopts: [], sections: [] };
    }
    const restores = lostMarks(bots, await seeded());
    // A chief by title and not by record: one rename from losing the role `chief-title.ts` reads.
    const adopts = bots.filter((bot) => !bot.chief && isChiefTitle(bot.title));
    const items: DoctorItem[] = [
      ...restores.map(({ bot, key }) => ({
        id: bot.id, label: `@${bot.handle}`, status: "issue" as const,
        detail: `bot-defaults.json seeded it as HUI's own @${key}, but its record no longer says so: --fix restores the mark`,
      })),
      ...adopts.map((bot) => ({
        id: `chief:${bot.id}`, label: `@${bot.handle}`, status: "issue" as const,
        detail: `its title says it is a chief of staff and its record does not, so a rename would take its powers: --fix marks it chief`,
      })),
    ];
    const sections: StoredBot[] = [];
    for (const bot of bots) {
      const exempt = bot.split || bot.archived;
      if (bot.worker) {
        if (!exempt) items.push({ id: bot.id, label: `@${bot.handle}`, status: "blocked", detail: `its home is on ${bot.worker}: run hui bot split ${bot.handle} once it is connected, so it sorts its own files` });
        continue;
      }
      const soul = await readHomeFile(join(dir, bot.id, BOT_FILE_NAMES.soul));
      // A bot still in its first conversation has nothing to split yet.
      if (soul === undefined) continue;
      if (splitKnownSection(soul).known) {
        sections.push(bot);
        items.push({ id: bot.id, label: `@${bot.handle}`, status: "issue", detail: `SOUL.md still holds a "What you already know" section: --fix moves it to MEMORY.md` });
      } else if (!exempt) {
        items.push({ id: bot.id, label: `@${bot.handle}`, status: "blocked", detail: `its SOUL.md is from before the split: run hui bot split ${bot.handle} to have it sort its own files` });
      }
    }
    const marked = restores.length + adopts.length;
    const issues = items.filter((item) => item.status === "issue").length - marked;
    const splits = items.length - issues - marked;
    const count = (bots: number, verb: string) => `${bots} bot${bots === 1 ? "" : "s"} ${verb}${bots === 1 ? "s" : ""}`;
    return {
      restores,
      adopts,
      sections,
      result: {
        id: "bots",
        title: "Bot files",
        status: items.length ? "issue" : "ok",
        summary: [
          ...(restores.length ? [`${restores.length} bot${restores.length === 1 ? "" : "s"} HUI ships lost ${restores.length === 1 ? "its" : "their"} mark`] : []),
          ...(adopts.length ? [`${adopts.length} bot${adopts.length === 1 ? "" : "s"} marked a chief by title only`] : []),
          ...(issues ? [`${count(issues, "keep")} a memory section in SOUL.md`] : []),
          ...(splits ? [`${count(splits, "need")} hui bot split`] : []),
        ].join("; ") || "No bot keeps a memory section in SOUL.md, is a chief by title alone, or needs hui bot split",
        items,
        notes: ["A bot's split needs judgement: hui bot split <bot> sends it the three files, what belongs in each, and asks it to sort its own."],
      },
    };
  }

  function inspect(): Promise<DoctorResult> {
    return inspectAll().then((inspection) => inspection.result);
  }

  /** Puts the marks back on the records `bot-defaults.json` seeded, and marks the bots a chief title already made chiefs,
   * and changes nothing else. */
  async function restoreMarks(restores: ReadonlyArray<{ bot: StoredBot; key: string }>, adopts: readonly StoredBot[]): Promise<void> {
    const parsed = JSON.parse(await readFile(file, "utf8")) as { bots?: unknown };
    const keys = new Map(restores.map(({ bot, key }) => [bot.id, key]));
    const chiefs = new Set(adopts.map((bot) => bot.id));
    const bots = (Array.isArray(parsed.bots) ? parsed.bots : []).map((raw) => {
      if (typeof raw !== "object" || raw === null) return raw;
      const id = String((raw as Record<string, unknown>)["id"]);
      const key = keys.get(id);
      const next = key === undefined ? raw : { ...(raw as Record<string, unknown>), shipped: key };
      return chiefs.has(id) ? { ...(next as Record<string, unknown>), chief: true } : next;
    });
    // A temporary file and a rename, owner-only: the registry's own write, done by doctor while the gateway is stopped.
    const temporary = `${file}.${process.pid}-doctor.tmp`;
    try {
      await writeFile(temporary, `${JSON.stringify({ ...parsed, bots }, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
      await rename(temporary, file);
    } catch (error) {
      await rm(temporary, { force: true }).catch(() => {});
      throw error;
    }
  }

  async function fix(): Promise<DoctorResult> {
    const before = await inspectAll();
    const done: DoctorItem[] = [];
    let moved = false;
    if (before.restores.length || before.adopts.length) {
      try {
        await restoreMarks(before.restores, before.adopts);
        for (const { bot, key } of before.restores) {
          done.push({ id: bot.id, label: `@${bot.handle}`, status: "fixed", detail: `restored HUI's mark that it ships this bot (@${key})` });
        }
        for (const bot of before.adopts) {
          done.push({ id: `chief:${bot.id}`, label: `@${bot.handle}`, status: "fixed", detail: "marked it a chief of staff, as its title says" });
        }
      } catch (error) {
        for (const { bot } of before.restores) done.push({ id: bot.id, label: `@${bot.handle}`, status: "failed", detail: error instanceof Error ? error.message : String(error) });
        for (const bot of before.adopts) done.push({ id: `chief:${bot.id}`, label: `@${bot.handle}`, status: "failed", detail: error instanceof Error ? error.message : String(error) });
      }
    }
    const { bots } = await readBots(file);
    for (const section of before.sections) {
      const item: DoctorItem = before.result.items.find((each) => each.id === section.id && each.status === "issue")
        ?? { id: section.id, label: `@${section.handle}`, status: "issue" };
      const bot = bots.find((each) => each.id === item.id);
      if (!bot) continue;
      try {
        const soulFile = join(dir, bot.id, BOT_FILE_NAMES.soul);
        const memoryFile = join(dir, bot.id, BOT_FILE_NAMES.memory);
        const { soul, known } = splitKnownSection(await readFile(soulFile, "utf8"));
        const memory = await readHomeFile(memoryFile);
        // Checked before anything is written: a failed move leaves the bot as it was.
        const next = [memory, known].map((part) => part?.trim()).filter(Boolean).join("\n\n");
        if (next.length > BOT_FILE_LIMITS.memory) {
          throw new Error(`its memory section and MEMORY.md together have ${next.length.toLocaleString("en-US")} characters, more than MEMORY.md's ${BOT_FILE_LIMITS.memory.toLocaleString("en-US")}: shorten it first, then run --fix again`);
        }
        // An empty remainder is no persona: the bot has its first conversation again.
        if (soul) await writeHomeFile(soulFile, soul);
        else await rm(soulFile, { force: true });
        if (next) await writeHomeFile(memoryFile, next);
        moved = true;
        done.push({ ...item, status: "fixed", detail: "moved its \"What you already know\" section to MEMORY.md" });
      } catch (error) {
        done.push({ ...item, status: "failed", detail: error instanceof Error ? error.message : String(error) });
      }
    }
    const after = await inspect();
    if (!done.length) return after;
    const failed = done.some((item) => item.status === "failed");
    return {
      ...after,
      status: after.status === "issue" ? "issue" : "fixed",
      summary: failed ? "Something could not be fixed: see the failed items" : after.summary,
      items: [...done, ...after.items.filter((item) => item.status === "blocked" || !done.some((each) => each.id === item.id))],
      notes: [...after.notes, ...(moved ? ["Start the gateway, then run hui bot split <bot> for each bot listed, so each sorts what is left itself."] : [])],
    };
  }

  return { id: "bots", title: "Bot files", inspect, fix };
}

export const botsCheck = createBotsCheck();

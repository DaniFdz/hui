/**
 * A local bot's trigger hook URLs, kept where the bot itself can read them: `trigger-hooks.json` in its own folder in
 * HUI's bots directory (`BOTS_DIR/<id>`, owner-only `0700`), holding `{ "triggers": [{ id, name, url }] }` and nothing
 * else of a trigger. A trigger's URL carries its only secret — HUI keeps a hash of the token and never the token
 * itself — so the tool that makes one writes it here (mode `0600`) instead of into the model's text, and a script
 * routine the bot added can read it with `tools.bash` and report to it (`server/bots/triggers.ts`,
 * `tools(this.#deps.hookFiles)`).
 *
 * Only a bot whose chat runs on this machine has its folder here: a bot on a worker keeps its home on that host, which
 * HUI has no channel to write arbitrary files over, so its URL is returned once in the tool's text instead. A file
 * that is missing, unreadable or not what this module wrote reads as no triggers at all: a bot with a broken file is
 * still woken by everything its triggers receive here.
 */
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { BOTS_DIR } from "./bots.ts";
import { botHome } from "./home.ts";

/** The file, in the bot's own folder, that holds its triggers' hook URLs. */
export const TRIGGER_HOOKS_FILE = "trigger-hooks.json";

/** One trigger's hook: what it is called and the URL a listener reports to. Never its token apart from that URL. */
export type TriggerHookEntry = { id: string; name: string; url: string };

/** The hook files of the bots on this host, as the trigger service reads and writes them. */
export type TriggerHookFiles = {
  read(botId: string): Promise<TriggerHookEntry[]>;
  write(botId: string, entries: readonly TriggerHookEntry[]): Promise<string>;
};

function isEntry(value: unknown): value is TriggerHookEntry {
  if (typeof value !== "object" || value === null) return false;
  const entry = value as Record<string, unknown>;
  return typeof entry["id"] === "string" && typeof entry["name"] === "string" && typeof entry["url"] === "string";
}

/** The entries a file holds: only complete ones, under `triggers`, anything else reading as none. */
export function parseTriggerHooks(raw: unknown): TriggerHookEntry[] {
  if (typeof raw !== "object" || raw === null) return [];
  const triggers = (raw as { triggers?: unknown }).triggers;
  if (!Array.isArray(triggers)) return [];
  return triggers.filter(isEntry).map((entry) => ({ id: entry.id, name: entry.name, url: entry.url }));
}

/**
 * The hook files in `botsDir` (HUI's own bots directory by default): `trigger-hooks.json` in each bot's home folder.
 * A write replaces the file atomically, in a folder only its owner may enter (`0700`) and a file only its owner may
 * read (`0600`), and answers the file's absolute path.
 */
export function localTriggerHookFiles(botsDir: string = BOTS_DIR): TriggerHookFiles {
  const file = (botId: string) => resolve(botHome(botId, botsDir), TRIGGER_HOOKS_FILE);
  return {
    async read(botId) {
      let text: string;
      try {
        text = await readFile(file(botId), "utf8");
      } catch {
        // A bot with no file yet, or one HUI can't read, has no hooks to report to: not a failure to wake it.
        return [];
      }
      try {
        return parseTriggerHooks(JSON.parse(text) as unknown);
      } catch {
        return [];
      }
    },

    async write(botId, entries) {
      const target = file(botId);
      await mkdir(botHome(botId, botsDir), { recursive: true, mode: 0o700 });
      const temporary = `${target}.${process.pid}-${randomUUID().slice(0, 8)}.tmp`;
      try {
        await writeFile(temporary, `${JSON.stringify({ triggers: entries }, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
        await rename(temporary, target);
      } catch (error) {
        await rm(temporary, { force: true }).catch(() => {});
        throw error;
      }
      return target;
    },
  };
}

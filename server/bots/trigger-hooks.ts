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
 *
 * This module also derives the gateway's own base URL for a hook (`hookBaseFromState`): the address `cli/state.ts`
 * records for this process, answered on loopback when its host is a wildcard, so a saved URL is one a listener on
 * this machine can call. A backend that runs inside a development or preview server records no state, so that server
 * hands it the origin it listens on (`setServedOrigin`, `servedHookBase`) instead.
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

/** A bot's id as the rest of HUI spells it: nothing that could walk out of the bots directory. */
const BOT_ID = /^[A-Za-z0-9_-]{1,100}$/u;

/** The entries a file holds: only complete ones, under `triggers`, anything else reading as none. */
function parseTriggerHooks(raw: unknown): TriggerHookEntry[] {
  if (typeof raw !== "object" || raw === null) return [];
  const triggers = (raw as { triggers?: unknown }).triggers;
  if (!Array.isArray(triggers)) return [];
  return triggers.filter(isEntry).map((entry) => ({ id: entry.id, name: entry.name, url: entry.url }));
}

/**
 * The gateway's own base URL as a bot on this machine reaches it (`BotTriggerServiceDeps.hookBase`): the address
 * `cli/state.ts` records for this process, with a wildcard host (`0.0.0.0` or `::`) answered on loopback and no
 * trailing slash. A state another process wrote — or none — answers undefined, which leaves each trigger's URL to be
 * handed over once instead of saved.
 */
export function hookBaseFromState(state: { pid?: number; url?: string } | undefined, pid: number): string | undefined {
  if (!state?.url || state.pid !== pid) return undefined;
  const url = new URL(state.url);
  const host = url.hostname === "0.0.0.0" || url.hostname === "[::]" ? "127.0.0.1" : url.hostname;
  return `${url.protocol}//${host}${url.port ? `:${url.port}` : ""}`;
}

/** The origin a development or preview server serves this backend at (`server/vite-plugin.ts`), since a backend running
 * inside one has no gateway state to read; undefined for an installed gateway, whose address the state records. */
let servedOrigin: string | undefined;

/** Sets, or clears, the development server's own origin for `BotTriggerServiceDeps.hookBase`. */
export function setServedOrigin(origin: string | undefined): void {
  servedOrigin = origin;
}

/** The origin the backend is served at when no installed gateway recorded one: undefined for an installed gateway. */
export function servedHookBase(): string | undefined {
  return servedOrigin;
}

/**
 * The hook files in `botsDir` (HUI's own bots directory by default): `trigger-hooks.json` in each bot's home folder.
 * A write replaces the file atomically, in a folder only its owner may enter (`0700`) and a file only its owner may
 * read (`0600`), and answers the file's absolute path. A bot's id is checked before any path is built, so a bot id
 * from anywhere else can never reach outside that folder.
 */
export function localTriggerHookFiles(botsDir: string = BOTS_DIR): TriggerHookFiles {
  const file = (botId: string) => {
    if (!BOT_ID.test(botId)) throw new Error(`Not a bot id: ${JSON.stringify(botId)}.`);
    return resolve(botHome(botId, botsDir), TRIGGER_HOOKS_FILE);
  };
  return {
    async read(botId) {
      const target = file(botId);
      let text: string;
      try {
        text = await readFile(target, "utf8");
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

/**
 * `hui doctor`: configuration left behind by the removed GPT-Live calls, PI/whisper-cpp dictation and Supertonic voice
 * migration. `settings.json` may still carry `calls` (GPT-Live default voice) and `dictation` (provider/model/command);
 * `bots.json` may carry a GPT-Live `voice.live`, a date-dependent language code or a voice shape the new schema does not
 * read. Old call cards and transcripts stay in the chats as history and are not touched. `--fix` removes only the
 * obsolete keys from the raw documents, leaving every other field as it was. Bots on a worker keep their registry entry
 * here; their home files are not read offline.
 */
import { readFile, writeFile } from "node:fs/promises";
import { HUI_SETTINGS_FILE } from "../server/hui-settings.ts";
import { BOTS_FILE } from "../server/bots/bots.ts";
import { isSpeechLanguage, isSupertonicVoice } from "../server/speech/catalog.ts";
import type { DoctorCheck, DoctorItem, DoctorResult } from "./doctor-types.ts";

const ID = "speech";
const TITLE = "Local speech";
const NOTES = [
  "GPT-Live calls and the PI-provider/whisper-cpp dictation path are gone: dictation and live calls now use pi-speech locally.",
  "Old call cards and transcripts in chats stay readable as history; only obsolete settings and bot voice fields are cleared.",
  "Bots on a worker keep their record in bots.json; doctor repairs the registry here and does not edit a worker's home.",
];

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

type SettingsRaw = { raw?: Record<string, unknown>; issues: string[]; unreadable?: string };
type BotsRaw = { raw?: { document: Record<string, unknown>; bots: unknown[] }; issues: Array<{ label: string; detail: string; bot: number }>; unreadable?: string };

async function readSettings(): Promise<SettingsRaw> {
  try {
    const parsed: unknown = JSON.parse(await readFile(HUI_SETTINGS_FILE, "utf8"));
    if (!isRecord(parsed)) return { issues: [], unreadable: `${HUI_SETTINGS_FILE} is not a JSON object` };
    const issues = ["calls", "dictation"].filter((key) => key in parsed).map((key) => key);
    return { raw: parsed, issues };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { issues: [] };
    return { issues: [], unreadable: message(error) };
  }
}

async function readBots(): Promise<BotsRaw> {
  try {
    const parsed: unknown = JSON.parse(await readFile(BOTS_FILE, "utf8"));
    if (!isRecord(parsed) || !Array.isArray(parsed["bots"])) return { issues: [], unreadable: `${BOTS_FILE} has an invalid shape` };
    const document = parsed as Record<string, unknown>;
    const bots = document["bots"] as unknown[];
    const issues: Array<{ label: string; detail: string; bot: number }> = [];
    bots.forEach((bot, index) => {
      if (!isRecord(bot) || !isRecord(bot["voice"])) return;
      const voice = bot["voice"];
      const name = typeof bot["handle"] === "string" ? `@${bot["handle"]}` : `bot ${index + 1}`;
      const live = voice["live"];
      if (live !== undefined && !isSupertonicVoice(live)) {
        issues.push({ bot: index, label: `${name} voice.live`, detail: `${JSON.stringify(live)} is ${/^(cove|arbor|breeze|ember|juniper|maple|sol|spruce|vale)$/iu.test(String(live)) ? "a removed GPT-Live voice" : "not a Supertonic 3 voice"}` });
      }
      const language = voice["language"];
      if (language !== undefined && !isSpeechLanguage(language)) {
        issues.push({ bot: index, label: `${name} voice.language`, detail: `${JSON.stringify(language)} is not one of pi-speech's languages` });
      }
      for (const key of Object.keys(voice)) {
        if (key !== "live" && key !== "language") issues.push({ bot: index, label: `${name} voice.${key}`, detail: "not read by local speech" });
      }
    });
    return { raw: { document, bots }, issues };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { issues: [] };
    return { issues: [], unreadable: message(error) };
  }
}

function result(settings: SettingsRaw, bots: BotsRaw): DoctorResult {
  const items: DoctorItem[] = [
    ...settings.issues.map((key) => ({ id: `settings.${key}`, label: `settings.json → ${key}`, status: "issue" as const, detail: "removed feature configuration" })),
    ...bots.issues.map((issue) => ({ id: `bots.${issue.bot}.${issue.label}`, label: `bots.json → ${issue.label}`, status: "issue" as const, detail: issue.detail })),
  ];
  const unreadable = [settings.unreadable, bots.unreadable].filter(Boolean) as string[];
  return {
    id: ID, title: TITLE,
    status: items.length || unreadable.length ? "issue" : "ok",
    summary: unreadable.length ? unreadable.join("; ")
      : items.length ? `${items.length} obsolete speech ${items.length === 1 ? "field" : "fields"} in HUI's configuration`
        : "local speech configuration is current",
    items,
    notes: items.length || unreadable.length ? [...NOTES] : [],
  };
}

async function inspect(): Promise<DoctorResult> {
  return result(await readSettings(), await readBots());
}

export const speechCheck: DoctorCheck = {
  id: ID,
  title: TITLE,
  inspect,
  async fix() {
    const settings = await readSettings();
    const bots = await readBots();
    const failed: DoctorItem[] = [];
    const fixed: DoctorItem[] = [];
    if (settings.issues.length && settings.raw) {
      const raw = { ...settings.raw };
      for (const key of settings.issues) {
        delete raw[key];
        fixed.push({ id: `settings.${key}`, label: `settings.json → ${key}`, status: "fixed", detail: "removed" });
      }
      try { await writeFile(HUI_SETTINGS_FILE, `${JSON.stringify(raw, null, 2)}\n`, "utf8"); }
      catch (error) { failed.push({ id: "settings.write", label: "settings.json", status: "failed", detail: message(error) }); }
    }
    if (bots.issues.length && bots.raw) {
      const botsArray = bots.raw.bots.map((bot) => bot && typeof bot === "object" && !Array.isArray(bot) ? { ...(bot as Record<string, unknown>) } : bot);
      for (const issue of bots.issues) {
        const bot = botsArray[issue.bot];
        if (!isRecord(bot) || !isRecord(bot["voice"])) continue;
        const voice = { ...(bot["voice"] as Record<string, unknown>) };
        const key = issue.label.split(".").slice(-1)[0] ?? "";
        if (key === "live" || key === "language" || key in voice) delete voice[key];
        if (Object.keys(voice).length) bot["voice"] = voice;
        else delete bot["voice"];
        fixed.push({ id: `bots.${issue.bot}.${issue.label}`, label: `bots.json → ${issue.label}`, status: "fixed", detail: "removed" });
      }
      try { await writeFile(BOTS_FILE, `${JSON.stringify({ ...bots.raw.document, bots: botsArray }, null, 2)}\n`, "utf8"); }
      catch (error) { failed.push({ id: "bots.write", label: "bots.json", status: "failed", detail: message(error) }); }
    }
    const after = await inspect();
    if (failed.length) {
      return { ...after, status: "issue", summary: "some obsolete speech fields could not be removed", items: [...after.items, ...failed], notes: [...NOTES] };
    }
    if (fixed.length) {
      return {
        ...after,
        status: after.status === "ok" ? "fixed" : after.status,
        summary: `removed ${fixed.length} obsolete speech ${fixed.length === 1 ? "field" : "fields"}`,
        items: [...after.items, ...fixed],
        notes: [...NOTES],
      };
    }
    return result(settings, bots);
  },
};

/**
 * A stored `models.fallback` that names a model other than the primary. The fallback is derived from the primary since
 * 2026-12-05: HUI keeps one model for the real work, so the gateway reads the fallback as whatever `models.primary` is
 * and a file that names another model is telling an older HUI's story. Nothing shows it — the Settings page derives that
 * row from the primary, and the next settings write stores the primary there — so the key is only dead weight. The check
 * reports it; `--fix` removes that one key from the raw document, never rewriting the rest of the file through the
 * gateway's own reader.
 */
import { readFile, writeFile } from "node:fs/promises";
import { HUI_SETTINGS_FILE } from "../server/hui-settings.ts";
import type { DoctorCheck, DoctorItem, DoctorResult } from "./doctor-types.ts";

const ID = "fallback-model";
const TITLE = "Fallback model";

const NOTES = [
  "The fallback model is derived from the primary since 2026-12-05: it is always whatever models.primary is, and the key stays in the document only for compatibility.",
  "A primary turn that fails before text, thinking or tool activity is reported to the chat instead of being replayed on another model, so a second model has nothing to do.",
];

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** The stored fallback and primary, read raw: the derived fallback `normalizeSettings` returns would hide the stale key. */
export type StoredModels = { primary: string; fallback: string };

export function storedFallback(raw: unknown): StoredModels {
  const models = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>)["models"] : undefined;
  if (!models || typeof models !== "object" || Array.isArray(models)) return { primary: "", fallback: "" };
  const source = models as Record<string, unknown>;
  const read = (key: string) => (typeof source[key] === "string" ? (source[key] as string).trim() : "");
  return { primary: read("primary"), fallback: read("fallback") };
}

/** A fallback is only stale against a primary to be equal to: with no primary there is no model it contradicts. */
const isStale = ({ primary, fallback }: StoredModels) => Boolean(primary) && Boolean(fallback) && fallback !== primary;

const detail = ({ primary, fallback }: StoredModels) => `${JSON.stringify(fallback)} — it is derived from the primary, ${JSON.stringify(primary)}`;

function result(stored: StoredModels, unreadable?: string): DoctorResult {
  const stale = isStale(stored);
  const items: DoctorItem[] = stale ? [{ id: "models.fallback", label: "models.fallback", status: "issue", detail: detail(stored) }] : [];
  return {
    id: ID,
    title: TITLE,
    status: items.length || unreadable ? "issue" : "ok",
    summary: unreadable ? `${HUI_SETTINGS_FILE} can't be read`
      : stale ? `settings.json names a fallback model that is not the primary`
        : "the fallback model is the primary",
    items,
    notes: items.length ? [...NOTES] : [],
  };
}

async function readRaw(): Promise<{ raw?: unknown; stored: StoredModels; unreadable?: string }> {
  try {
    const raw: unknown = JSON.parse(await readFile(HUI_SETTINGS_FILE, "utf8"));
    return { raw, stored: storedFallback(raw) };
  } catch (error) {
    // A missing file is a fresh install, not something to report.
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { stored: { primary: "", fallback: "" } };
    return { stored: { primary: "", fallback: "" }, unreadable: message(error) };
  }
}

async function inspect(): Promise<DoctorResult> {
  const { stored, unreadable } = await readRaw();
  return result(stored, unreadable);
}

/** Removes the one stale key from the document as it was read, in the serialisation the gateway writes. */
async function dropStaleFallback(raw: unknown): Promise<void> {
  const document = raw as Record<string, unknown>;
  const models = document["models"] as Record<string, unknown>;
  delete models["fallback"];
  await writeFile(HUI_SETTINGS_FILE, `${JSON.stringify(document, null, 2)}\n`, "utf8");
}

export const fallbackCheck: DoctorCheck = {
  id: ID,
  title: TITLE,
  inspect,
  async fix() {
    const { raw, stored, unreadable } = await readRaw();
    // The file did not parse, so nothing proves what is in it: leave it for the operator rather than write a guess.
    if (!isStale(stored)) return result(stored, unreadable);
    try {
      await dropStaleFallback(raw);
    } catch (error) {
      return {
        ...result(stored),
        summary: `${HUI_SETTINGS_FILE} could not be rewritten`,
        items: [{ id: "models.fallback", label: "models.fallback", status: "failed", detail: message(error) }],
      };
    }
    const after = await inspect();
    // A post-fix read that still reports something is what the file holds now, not a fix: report it as it is.
    if (after.status !== "ok") return after;
    return {
      ...after,
      status: "fixed",
      summary: `removed the stored fallback model, which is derived from the primary`,
      items: [{ id: "models.fallback", label: "models.fallback", status: "fixed", detail: detail(stored) }],
      notes: [...NOTES],
    };
  },
};

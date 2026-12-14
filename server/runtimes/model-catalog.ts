/** HUI's own copy of the pi.dev model catalog: the models of each provider a background refresh fetched, kept in the
 * HUI providers directory so the models an upstream release adds show up without a new HUI release. A read restores
 * that copy only when no pass of this process is running and the file changed since the runtime last restored it, and
 * only for a runtime built with no models.json: pi's refresh reloads models.json and recomposes its providers, which
 * would put a `!command` key added during a session back on the gateway's event loop. */
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { ModelsStore, ModelsStoreEntry } from "@earendil-works/pi-ai";
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { PROVIDERS_DIR } from "../paths.ts";

const FILE = "models-store.json";
/** pi.dev answers a catalog change within hours, not seconds, so a second pass this soon cannot find one. */
const CATALOG_PASS_INTERVAL_MS = 60_000;

type Catalog = Record<string, ModelsStoreEntry>;
let queue: Promise<void> = Promise.resolve();
let running = false;
let lastPass = 0;

/** The store file's generation: its modification time and size, or `none` while it is missing. Any writer changes it,
 * so a catalog another process or the e2e saved is restored like one this process fetched. */
export async function catalogGeneration(dir: string): Promise<string> {
  const info = await stat(join(dir, FILE)).catch(() => undefined);
  return info ? `${info.mtimeMs}:${info.size}` : "none";
}

/** The last parse per file and generation. Pi reads the store once per provider per restore, so a stock install parsed
 * the same file about 42 times; a read now costs one stat unless the file changed. */
const parsed = new Map<string, { generation: string; catalog: Catalog }>();

async function readCatalog(dir: string): Promise<Catalog> {
  const file = join(dir, FILE);
  const generation = await catalogGeneration(dir);
  const cached = parsed.get(file);
  if (cached?.generation === generation) return cached.catalog;
  let catalog: Catalog = {};
  try {
    const value: unknown = JSON.parse(await readFile(file, "utf8"));
    if (value && typeof value === "object" && !Array.isArray(value)) catalog = value as Catalog;
  } catch {
    // A catalog HUI cannot read, parse or find costs the next pass one fetch, and never a failed read.
  }
  parsed.set(file, { generation, catalog });
  return catalog;
}

async function writeCatalog(dir: string, catalog: Catalog) {
  const file = join(dir, FILE);
  parsed.delete(file);
  try {
    await mkdir(dirname(file), { recursive: true, mode: 0o700 });
    const temporary = `${file}.${randomUUID()}.tmp`;
    await writeFile(temporary, JSON.stringify(catalog), { mode: 0o600 });
    await rename(temporary, file);
  } catch {
    // A catalog HUI could not save costs the next start one fetch, and never fails the refresh that wrote it.
  }
}

/** Read-modify-write serialised in this process, so the runtimes sharing a directory keep each other's entries. Two
 * processes fetching at once can lose one of the two entries; this is a cache, and the next pass fetches it again. */
function modify(dir: string, change: (catalog: Catalog) => void): Promise<void> {
  queue = queue.then(async () => {
    const catalog = structuredClone(await readCatalog(dir));
    change(catalog);
    await writeCatalog(dir, catalog);
  });
  return queue;
}

export function catalogStore(dir = PROVIDERS_DIR): ModelsStore {
  return {
    read: async (providerId) => {
      await queue;
      const catalog = await readCatalog(dir);
      return Object.hasOwn(catalog, providerId) ? catalog[providerId] : undefined;
    },
    write: (providerId, entry) => modify(dir, (catalog) => {
      Object.defineProperty(catalog, providerId, { value: entry, enumerable: true, configurable: true, writable: true });
    }),
    delete: (providerId) => modify(dir, (catalog) => { delete catalog[providerId]; }),
  };
}

/** Read on each use: a test or an e2e run points the refresh at its own catalog server. */
export function catalogBaseUrl(): string | undefined {
  return process.env["HUI_MODEL_CATALOG_URL"] || undefined;
}

/** A symbol-keyed property, not a WeakMap entry: Durable reads models through two layers of Proxy, and a proxy is a
 * different identity from the runtime that owns the state. */
const RESTORE = Symbol("hui.catalog-restore");
type RestoreState = { dir: string; generation: string };
/** What a restore asks of a runtime: pi's offline refresh, which is all Durable's models view exposes of it. */
type Restorable = { refresh(options?: { allowNetwork?: boolean }): Promise<unknown>; [RESTORE]?: RestoreState };

/** Marks a runtime built with `modelsPath: null` as one that may restore HUI's catalog. Never a runtime that loads
 * models.json: see the rule in this module's header. */
export function allowCatalogRestore(runtime: ModelRuntime, dir = PROVIDERS_DIR): void {
  Object.defineProperty(runtime, RESTORE, { value: { dir, generation: "" } satisfies RestoreState });
}

/** Restores the catalog a completed pass saved. A no-op for a runtime that may not restore, while a pass is running,
 * or when the store has not changed since this runtime last restored: pi's refresh supersedes the fetch in flight for
 * a provider it touches, so a read must never refresh during a pass. */
export async function restoreModelCatalog(runtime: Restorable): Promise<void> {
  const state = runtime[RESTORE];
  if (!state) return;
  const generation = await catalogGeneration(state.dir);
  // Checked after the stat too: a pass may have started for another runtime meanwhile, and pi's refresh would
  // supersede its fetches.
  if (running || generation === state.generation) return;
  await runtime.refresh({ allowNetwork: false });
  state.generation = generation;
}

/** Fetches the catalog of every provider that holds a credential, without waiting for it. Providers in `skip` are left
 * alone: pi resolves a models.json `!command` key or header synchronously, on the gateway's event loop. */
export function refreshModelCatalog(runtime: ModelRuntime, skip?: ReadonlySet<string>): void {
  const now = Date.now();
  if (running || now - lastPass < CATALOG_PASS_INTERVAL_MS) return;
  running = true;
  lastPass = now;
  const providers = runtime.getProviders().map((provider) => provider.id).filter((id) => !skip?.has(id));
  void runtime.refresh({ providers })
    .catch(() => undefined)
    .finally(() => { running = false; });
}

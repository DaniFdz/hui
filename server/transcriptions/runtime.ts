/**
 * The PI runtime dictation reads providers and auth from. Unlike `createHuiModelRuntime` it also loads PI's own
 * models.json, so a custom OpenAI-compatible provider the operator declared there (a base URL and an API key, a key
 * command) can transcribe. It is rebuilt when models.json changes on disk, so an edit needs no gateway restart; a
 * request pays one `stat`, nothing polls. (The credentials file is not watched: building the runtime itself creates
 * it, which would read as a change.) Its `!command` keys run without blocking the
 * event loop, as session runtimes' do.
 */
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { PROVIDERS_DIR } from "../paths.ts";
import { resolvePiAgentDir } from "../pi/paths.ts";
import { keyCommands, runKeyCommandsAsync } from "../runtimes/hui-models.ts";

/** Builds the runtime over PI's models.json in `agentDir` and HUI's credentials in `providersDir`. No model catalog
 * is fetched, so nothing leaves the machine. */
export async function createTranscriptionRuntime(agentDir = resolvePiAgentDir(), providersDir = PROVIDERS_DIR): Promise<ModelRuntime> {
  const runtime = await ModelRuntime.create({
    authPath: join(providersDir, "auth.json"),
    modelsPath: join(agentDir, "models.json"),
    allowModelNetwork: false,
  });
  return runKeyCommandsAsync(runtime, await keyCommands(agentDir, {}));
}

/** A file's identity as far as a change goes: its size and modification time, or that it is absent. */
async function stamp(path: string): Promise<string> {
  try {
    const { mtimeMs, size } = await stat(path);
    return `${mtimeMs}:${size}`;
  } catch {
    return "absent";
  }
}

/** One cached runtime, replaced when models.json is not the one it was built from. A failed
 * build is not kept, so the next request tries again. */
export function transcriptionRuntimeSource(
  agentDir: () => string = resolvePiAgentDir,
  providersDir: string = PROVIDERS_DIR,
): () => Promise<ModelRuntime> {
  let held: { key: string; runtime: Promise<ModelRuntime> } | undefined;
  return async () => {
    const dir = agentDir();
    const key = `${dir}|${await stamp(join(dir, "models.json"))}`;
    if (held?.key !== key) {
      const entry = { key, runtime: createTranscriptionRuntime(dir, providersDir) };
      entry.runtime.catch(() => { if (held === entry) held = undefined; });
      held = entry;
    }
    return held.runtime;
  };
}

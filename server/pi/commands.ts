/**
 * The commands a directory's PI setup registers, listed before a session exists: the extension commands PI loads for
 * it and its prompt templates. The New Session composer offers them the way a running session's
 * `GET /__hui/sessions/:id/commands` does, through the same policy settings, so a plugin action or template is never
 * only available after the first prompt. Loading extensions runs their module code, so a probe is cached and shared.
 */
import { DefaultResourceLoader } from "@earendil-works/pi-coding-agent";
import type { RuntimeCommand } from "../api/session-events.ts";
import { createPolicySettingsManager } from "../runtimes/resource-policy.ts";

/** How long a directory's commands stand before the next read loads its extensions again. */
const CACHE_MS = 60_000;

const cache = new Map<string, { at: number; commands: readonly RuntimeCommand[] }>();
const pending = new Map<string, Promise<readonly RuntimeCommand[]>>();

async function discover(cwd: string, agentDir: string, disabledIds: ReadonlySet<string>): Promise<readonly RuntimeCommand[]> {
  const settingsManager = createPolicySettingsManager({ cwd, agentDir, disabledIds });
  const loader = new DefaultResourceLoader({
    cwd, agentDir, settingsManager,
    noSkills: true, noContextFiles: true, noThemes: true,
  });
  await loader.reload();
  const commands: RuntimeCommand[] = [];
  const names = new Set<string>();
  for (const extension of loader.getExtensions().extensions) {
    for (const command of extension.commands.values()) {
      if (names.has(command.name)) continue;
      names.add(command.name);
      commands.push({ name: command.name, description: command.description ?? "", source: "extension" });
    }
  }
  for (const prompt of loader.getPrompts().prompts) {
    if (names.has(prompt.name)) continue;
    names.add(prompt.name);
    commands.push({ name: prompt.name, description: prompt.description ?? "", source: "prompt" });
  }
  return commands;
}

/** `cwd`'s extension commands and prompt templates, from PI's settings and the project's own, without a session.
 * `refresh` drops the cached answer, so a resource installed moments ago is listed. */
export function readPiCommandsAt(cwd: string, agentDir: string, disabledIds: ReadonlySet<string> = new Set(), refresh = false): Promise<readonly RuntimeCommand[]> {
  const key = [cwd, agentDir, ...[...disabledIds].sort()].join("\0");
  if (refresh) cache.delete(key);
  const cached = cache.get(key);
  if (cached && Date.now() - cached.at < CACHE_MS) return Promise.resolve(cached.commands);
  const running = pending.get(key);
  if (running) return running;
  // A probe that cannot load still answers: the menu shows what PI could register, not an error over the composer.
  const load = discover(cwd, agentDir, disabledIds).catch((): readonly RuntimeCommand[] => []).then((commands) => {
    cache.set(key, { at: Date.now(), commands });
    return commands;
  }).finally(() => pending.delete(key));
  pending.set(key, load);
  return load;
}

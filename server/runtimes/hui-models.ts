/** HUI connections overlay PI's runtime without writing PI configuration, its models.json `!command` keys run
 * without blocking the process, a request for a local model server waits while a manual start is in progress, and a
 * gateway request says HUI rather than the terminal agent the shared models.json names. */
import { exec } from "node:child_process";
import { readFile, mkdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { ModelsError } from "@earendil-works/pi-ai";
import { ModelRuntime, type ModelRuntimeAuthOverrides } from "@earendil-works/pi-coding-agent";
import { credentialStore, type CredentialStore, ProviderAccounts } from "../pi/provider-accounts.ts";
import { accountRouting } from "./provider-account-routing.ts";
import { PROVIDERS_DIR } from "../paths.ts";
import { localProviders, type LocalModelGate } from "../pi/local-providers.ts";

/** A remote worker points its PI processes at the mirrored HUI providers. */
export { PROVIDERS_DIR };
export type ProviderSelections = Record<string, { models: string[] }>;
export async function readProviderSelections(dir = PROVIDERS_DIR): Promise<ProviderSelections> {
  let raw: unknown;
  try { raw = JSON.parse(await readFile(join(dir, "models.json"), "utf8")); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return {}; throw new Error("HUI provider configuration could not be read."); }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Invalid HUI provider configuration.");
  const result: ProviderSelections = {};
  for (const [id, entry] of Object.entries(raw)) {
    if (!entry || !Array.isArray(entry.models) || !entry.models.every((id: unknown) => typeof id === "string")) throw new Error("Invalid HUI model selection.");
    Object.defineProperty(result, id, { value: { models: entry.models }, enumerable: true, configurable: true, writable: true });
  }
  return result;
}

export async function writeProviderSelections(selections: ProviderSelections, dir = PROVIDERS_DIR) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const temporary = join(dir, `models.${randomUUID()}.tmp`);
  await writeFile(temporary, JSON.stringify(selections, null, 2) + "\n", { mode: 0o600 });
  await rename(temporary, join(dir, "models.json"));
}

const execAsync = promisify(exec);
type AuthTarget = string | Parameters<ModelRuntime["getAuth"]>[0];

/** A key command can wait on a login or a slow credential store, so PI's ten
 * second ceiling killed commands that finish a few seconds later and the run
 * died as an auth error. Give it room for one slow answer, and one more try: a
 * second attempt is what tells a stalled lookup apart from a missing key. */
const KEY_COMMAND_TIMEOUT_MS = 30_000;
const KEY_COMMAND_ATTEMPTS = 2;

async function resolveKeyCommand(command: string, signal?: AbortSignal): Promise<string> {
  for (let attempt = 1; attempt <= KEY_COMMAND_ATTEMPTS; attempt += 1) {
    const run = execAsync(command, { timeout: KEY_COMMAND_TIMEOUT_MS, signal });
    run.child.stdin?.end();
    const apiKey = await run.then(({ stdout }) => stdout.trim(), () => "");
    if (apiKey) return apiKey;
    signal?.throwIfAborted();
  }
  return "";
}

export async function keyCommands(agentDir: string, selections: ProviderSelections): Promise<Map<string, string>> {
  let providers: unknown;
  try { providers = (JSON.parse(await readFile(join(agentDir, "models.json"), "utf8")) as { providers?: unknown }).providers; }
  catch { return new Map(); }
  return new Map(Object.entries(providers ?? {}).flatMap(([id, config]) => {
    const key: unknown = (config as { apiKey?: unknown } | null)?.apiKey;
    return typeof key === "string" && key.startsWith("!") && !Object.hasOwn(selections, id) ? [[id, key.slice(1)] as const] : [];
  }));
}

class KeyCommandError extends ModelsError {}

/** PI runs a models.json `!command` API key with execSync on every request (earendil-works/pi#11186). Durable
 * sessions share the gateway's event loop, so each run froze every session and browser request, for seconds when
 * the command is a token CLI. Run it per request as PI does, without blocking. On Windows PI picks a configured
 * shell, so it keeps its own run there. */
export function runKeyCommandsAsync(runtime: ModelRuntime, commands: ReadonlyMap<string, string>): ModelRuntime {
  if (process.platform === "win32") return runtime;
  const getAuth = runtime.getAuth.bind(runtime) as (target: AuthTarget, overrides?: ModelRuntimeAuthOverrides) => ReturnType<ModelRuntime["getAuth"]>;
  runtime.getAuth = (async (target: AuthTarget, overrides: ModelRuntimeAuthOverrides = {}) => {
    const provider = typeof target === "string" ? target : target.provider;
    const command = commands.get(provider);
    if (command === undefined || overrides.apiKey !== undefined || runtime.getProviderAuthStatus(provider).source === "stored") return getAuth(target, overrides);
    const apiKey = await resolveKeyCommand(command, overrides.signal);
    if (apiKey) return getAuth(target, { ...overrides, apiKey });
    overrides.signal?.throwIfAborted();
    throw new KeyCommandError("auth", `API key auth failed for provider ${provider}`, { cause: new Error(`Failed to resolve API key for provider "${provider}" from shell command: ${command}`) });
  }) as ModelRuntime["getAuth"];
  return runtime;
}

export async function keyCommandFails(runtime: ModelRuntime, provider: string, signal: AbortSignal): Promise<boolean> {
  try {
    await runtime.getAuth(provider, { signal });
    return false;
  } catch (error) {
    signal.throwIfAborted();
    return error instanceof KeyCommandError;
  }
}

/** The AI Gateway names its LLM Observability application after these request tags, and every PI process on the
 * machine shares one models.json that names the terminal agent. A HUI session therefore states who it is itself.
 * Only gateway requests are tagged: no other provider has any use for a Datadog application name. */
const GATEWAY_APP_TAGS: Record<string, string> = { "x-dd-tag-ml_app": "hui", "x-dd-tag-ml_app_id": "aidevx.hui" };
const GATEWAY_HOST = "ai-gateway";

function tagGatewayRequests(runtime: ModelRuntime): ModelRuntime {
  const getAuth = runtime.getAuth.bind(runtime) as (target: AuthTarget, overrides?: ModelRuntimeAuthOverrides) => ReturnType<ModelRuntime["getAuth"]>;
  runtime.getAuth = (async (target: AuthTarget, overrides: ModelRuntimeAuthOverrides = {}) => {
    const result = await getAuth(target, overrides);
    const provider = typeof target === "string" ? target : target.provider;
    if (!result || !runtime.getProvider(provider)?.baseUrl?.includes(GATEWAY_HOST)) return result;
    const tags = Object.keys(GATEWAY_APP_TAGS).map((tag) => tag.toLowerCase());
    const headers = Object.fromEntries(Object.entries(result.auth.headers ?? {}).filter(([name]) => !tags.includes(name.toLowerCase())));
    return { ...result, auth: { ...result.auth, headers: { ...headers, ...GATEWAY_APP_TAGS } } };
  }) as ModelRuntime["getAuth"];
  return runtime;
}

export function createHuiModelRuntime(dir = PROVIDERS_DIR) {
  return ModelRuntime.create({ authPath: join(dir, "auth.json"), modelsPath: null, allowModelNetwork: false });
}

/** Model requests whose options carry `transformHeaders`; the gate uses it because it is awaited before the provider
 * dispatches, while `stream` itself must return synchronously. */
const MODEL_REQUESTS = new Set<PropertyKey>(["stream", "streamSimple", "complete", "completeSimple", "streamDeferred", "fetchDeferred"]);

/** A model request for a provider whose manual start is running waits for that start, then proceeds. Nothing here
 * begins a start: starting is the operator's action in Settings → Models. A failed start rejects with its reason, so
 * the request reports what happened instead of a bare connection error. */
export function withLocalModelGate(runtime: ModelRuntime, gate: LocalModelGate = localProviders): ModelRuntime {
  return new Proxy(runtime, {
    get(target, key) {
      const value: unknown = Reflect.get(target, key, target);
      if (typeof value !== "function") return value;
      if (!MODEL_REQUESTS.has(key)) return value.bind(target);
      return (...args: unknown[]) => {
        const model = args[0] as { provider?: unknown } | undefined;
        const provider = model && typeof model.provider === "string" ? model.provider : undefined;
        if (!provider || !gate.isStarting(provider)) return value.apply(target, args);
        const options = (args[2] ?? {}) as { signal?: AbortSignal; transformHeaders?: (headers: Record<string, string>) => unknown };
        args[2] = {
          ...options,
          transformHeaders: async (headers: Record<string, string>) => {
            await gate.waitWhileStarting(provider, options.signal);
            return options.transformHeaders ? await options.transformHeaders(headers) : headers;
          },
        };
        return value.apply(target, args);
      };
    },
  }) as ModelRuntime;
}

/** Compose the already-resolved PI providers with managed built-ins in a clean
 * registry. Re-registering into PI's original registry would reapply models.json
 * overrides, potentially routing HUI credentials to the wrong endpoint. */
export async function createSessionModelRuntime(
  agentDir: string,
  dir = PROVIDERS_DIR,
  options: { onRetryHint?: (delayMs: number) => void; gate?: LocalModelGate } = {},
) {
  const gate = options.gate ?? localProviders;
  const selections = await readProviderSelections(dir);
  const pi = await ModelRuntime.create({ credentials: credentialStore(join(agentDir, "auth.json")), modelsPath: join(agentDir, "models.json") });
  const commands = await keyCommands(agentDir, selections);
  if (!Object.keys(selections).length) return withLocalModelGate(tagGatewayRequests(runKeyCommandsAsync(pi, commands)), gate);
  const managed = await createHuiModelRuntime(dir);
  const accounts = new ProviderAccounts(dir);
  const routing = await accountRouting(accounts, options);
  const huiStore = routing.credentials;
  const piStore = credentialStore(join(agentDir, "auth.json"));
  const store = (id: string) => Object.hasOwn(selections, id) ? huiStore : piStore;
  const credentials: CredentialStore = {
    read: (id, options) => store(id).read(id, options),
    modify: (id, fn, options) => store(id).modify(id, fn, options),
    delete: (id, options) => store(id).delete(id, options),
    list: async (options) => [
      ...(await huiStore.list(options)).filter((entry) => Object.hasOwn(selections, entry.providerId)),
      ...(await piStore.list(options)).filter((entry) => !Object.hasOwn(selections, entry.providerId)),
    ],
  };
  const combined = await ModelRuntime.create({ credentials, modelsPath: null, refreshOnCreate: false });
  for (const provider of pi.getProviders()) {
    if (!Object.hasOwn(selections, provider.id)) combined.registerNativeProvider(provider);
  }
  for (const id of Object.keys(selections)) {
    const provider = managed.getProvider(id);
    if (!provider) throw new Error(`Unknown HUI provider: ${id}`);
    combined.registerNativeProvider(provider);
  }
  routing.install(combined, new Set(Object.keys(selections)));
  await combined.refresh({ allowNetwork: false });
  return withLocalModelGate(tagGatewayRequests(runKeyCommandsAsync(combined, commands)), gate);
}

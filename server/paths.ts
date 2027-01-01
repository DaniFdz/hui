/** Where HUI keeps its own state, following XDG. `HUI_CONFIG_DIR` replaces
 * the whole directory (a worker host points it at its mirror of the gateway's)
 * without changing `XDG_CONFIG_HOME` for the agent's own shells. */
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const CONFIG_DIR = process.env["HUI_CONFIG_DIR"]
  || (process.env["XDG_CONFIG_HOME"] ? join(process.env["XDG_CONFIG_HOME"], "hui") : join(homedir(), ".config", "hui"));

/** HUI-managed provider connections: credentials, model selections and the local servers HUI can start. PI's own
 * models.json stays in PI's agent directory. */
export const PROVIDERS_DIR = process.env["HUI_PROVIDERS_DIR"] || join(CONFIG_DIR, "providers");

/** Trusted local modules that add JSON routes to the gateway (docs/api.md, "Extension routes"). HUI owns this
 * directory and the enable list beside it; nothing writes there but the operator and the toggle route. */
export const EXTENSIONS_DIR = join(CONFIG_DIR, "extensions");
export const EXTENSIONS_FILE = join(CONFIG_DIR, "extensions.json");

/** Extensions HUI ships inside its package, beside `skills/`; a config extension with the same id wins. */
export const EXTENSIONS_BUNDLED_DIR = fileURLToPath(new URL("../../extensions/", import.meta.url));
/** The packaged ids a fresh config has on until `extensions.json` exists. */
export const EXTENSIONS_DEFAULTS_FILE = join(EXTENSIONS_BUNDLED_DIR, "defaults.json");

export const USER_THEME_DIR = join(CONFIG_DIR, "themes");

/** Custom marks for tool rows (`chat.toolIcons` maps a CLI or tool to one of
 * these files). HUI serves them read-only; nothing writes an icon here. */
export const USER_TOOL_ICON_DIR = join(CONFIG_DIR, "tool-icons");

/** Uploaded files are stored here and handed to the agent as paths, so an
 * upload never has to be inlined into a prompt or written into the user's
 * working directory. */
export const ATTACHMENTS_DIR = join(CONFIG_DIR, "attachments");

/** Immutable, opaque media artifacts explicitly published by an agent for the
 * current conversation. The random directory name is also the browser-facing
 * capability token; no local filesystem path is exposed to the browser. */
export const PRESENTED_MEDIA_DIR = join(CONFIG_DIR, "presented-media");

/** Git worktrees explicitly created from New Session. Their repositories and
 * branches remain user-owned; HUI only chooses an isolated checkout path. */
export const WORKTREES_DIR = join(CONFIG_DIR, "worktrees");

/** The managed browser's own Chromium user-data directory. Agents' cookies and
 * logins persist here; it is never the operator's personal browser profile. */
export const BROWSER_PROFILE_DIR = join(CONFIG_DIR, "browser", "profile");

/** Cookies an import parked while the managed browser was stopped: mode 0600, deleted once the browser has taken
 * them, and never inside the Chromium profile directory, whose format HUI does not touch. */
export const BROWSER_PENDING_IMPORT_FILE = join(CONFIG_DIR, "browser", "pending-import.json");

/** The operator's site secrets (mode 0600): values an agent may type into a
 * login form without ever seeing them. Never part of the synced settings file. */
export const BROWSER_SECRETS_FILE = join(CONFIG_DIR, "browser-secrets.json");

/** The VS Code view's openvscode-server: its server data, user data and
 * extensions, the connection-token file of the running server and its pid. */
export const VSCODE_DIR = join(CONFIG_DIR, "vscode");

/** openvscode-server releases HUI downloaded for the VS Code view on a Linux machine with no VS Code: one directory
 * per version and architecture, removable from Settings → Tools → VS Code. */
export const VSCODE_SERVER_DIR = join(CONFIG_DIR, "vscode-server");

/** HUI owns scheduled task definitions and their bounded run history. */
export const AUTOMATION_FILE = join(CONFIG_DIR, "automation.json");

/** HUI-owned background watchers: one registry, and one log and exit record
 * per watcher under the watchers directory. */
export const WATCHERS_FILE = join(CONFIG_DIR, "watchers.json");
export const WATCHER_LOG_DIR = join(CONFIG_DIR, "watchers");

/** Persisted per-conversation artifacts published and updated by agents via the `artifact` tool. */
export const ARTIFACTS_FILE = join(CONFIG_DIR, "artifacts.json");

/** The Software Factory's own state root: lanes, decisions, follow-ups, pipeline definitions, node artifacts and node
 * memory. It is deliberately its own directory rather than a `CONFIG_DIR` child, because it holds work data and not
 * settings; `HUI_FACTORY_DIR` replaces it whole, the way a worker host points it at its mirror of the gateway's. */
export const FACTORY_DIR = process.env["HUI_FACTORY_DIR"] || join(homedir(), ".hui", "factory");
/** Every lane, decision, follow-up, artifact record and group binding the factory keeps, written atomically by
 * `factory/store.ts`. */
export const FACTORY_STATE_FILE = join(FACTORY_DIR, "factory.json");
/** The Software Factory's settle-guardrail control state: per-session episodes, worker engagements, persisted terminal
 * signals and safety-net baselines (`factory/guard-store.ts`). */
export const FACTORY_GUARD_FILE = join(FACTORY_DIR, "guard.json");
/** The worker pools the factory selects a worker from, edited by the operator (`factory/worker-pools.ts`). */
export const FACTORY_WORKERS_FILE = join(FACTORY_DIR, "workers.yaml");
/** User pipeline definitions: one `*.yaml` file per pipeline, overriding a built-in of the same name. */
export const FACTORY_PIPELINES_DIR = join(FACTORY_DIR, "pipelines");
/** Where a node's own evidence lives: the logs, screenshots and diffs a lane's stage recorded, one lane directory
 * each. The state document keeps the record of an artifact, never its body. */
export const FACTORY_ARTIFACTS_DIR = join(FACTORY_DIR, "artifacts");
/** What a node learned and the next node should inherit, one file per node and lane. */
export const FACTORY_MEMORY_DIR = join(FACTORY_DIR, "memory");
/** One directory per lane run: the brief the Leader composed, the node's `report.md` and `state.yaml`. */
export const FACTORY_RUNS_DIR = join(FACTORY_DIR, "runs");
/** General Chief's conversation record: the one HUI session that is the factory's concierge (`factory/chief.ts`). */
export const FACTORY_CHIEF_FILE = join(FACTORY_RUNS_DIR, "chief.json");

/** How many images each model takes per request, as its provider's rejections taught the image limits. */
export const IMAGE_CAPS_FILE = join(CONFIG_DIR, "image-caps.json");

/** HUI-owned MCP connectors: definitions, private header/env secrets (0600), and OAuth 2.1 tokens (0600). */
export const CONNECTORS_FILE = join(CONFIG_DIR, "connectors.json");
export const CONNECTORS_SECRETS_FILE = join(CONFIG_DIR, "connectors-secrets.json");
export const CONNECTORS_AUTH_FILE = join(CONFIG_DIR, "connectors-auth.json");

/** HUI's cache directory, following XDG: downloads that can be fetched again. */
export const CACHE_DIR = process.env["HUI_CACHE_DIR"]
  || (process.env["XDG_CACHE_HOME"] ? join(process.env["XDG_CACHE_HOME"], "hui") : join(homedir(), ".cache", "hui"));

/** Voice mode's speech server and its models: the executable HUI runs on this machine, the downloaded model files,
 * and the record that the voices' licence was accepted for them. */
export const SPEECH_DIR = join(CACHE_DIR, "pi-speech");
export const SPEECH_ACCEPTED_FILE = join(SPEECH_DIR, "accepted.json");

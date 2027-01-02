/**
 * The session list and its groups: `/__hui/session-groups` (create, reorder) and `/__hui/session-groups/:label`
 * (rename or change defaults, delete), `GET/POST /__hui/sessions` (the list, a new session or a worktree launch),
 * `GET /__hui/sessions/search` (transcript search) and `PATCH/DELETE /__hui/sessions/:id` (change or remove one
 * session), over `sessions.ts`, `sessions/lifecycle.ts` and `sessions/search.ts`.
 * `hui.ts` applies the `x-hui` guard before dispatching here and keeps the `/__hui/sessions/events` stream. Creating a
group also seeds its Captain (`staff/service.ts`), which the gateway answers for, so a new project group has one from
the start and no menu has to create it.
 */
import type { BotService } from "../bots/service.ts";
import { reply, type JsonResult, type RouteRequest } from "../http/route.ts";
import type { RouteSchema } from "../api/index.ts";
import {
  isAutonomousMode, isGroupSupervisorMode, SessionError, SessionList, SessionOk, SessionResponse, SessionSearchResult,
  sessionRouteSchemas,
} from "../api/sessions.ts";
import { liveSessions } from "../sessions/live-sessions.ts";
import { searchSessions } from "../sessions/search.ts";
import {
  createSessionGroup,
  deleteSessionGroup,
  readRegistry,
  readSessionGroups,
  reorderSessionGroups,
  SessionNotFoundError,
  SessionRegistryError,
  type SessionGroupDefaults,
  updateSessionGroup,
} from "../sessions/sessions.ts";
import type { WorkerService } from "../workers.ts";
import { type createSessionLifecycle, SESSION_GROUP_MAX, SESSION_TITLE_MAX, sessionText } from "../sessions/lifecycle.ts";
import { type createSessionViews, pendingSessions } from "../sessions/views.ts";
import { existingDirectory } from "../git/working-directories.ts";

export const routeSchemas: RouteSchema[] = sessionRouteSchemas;

const SESSIONS_ROUTE = "/__hui/sessions";
const SESSIONS_SEARCH_ROUTE = "/__hui/sessions/search";
const SEARCH_QUERY_MAX = 200;
const SESSION_GROUPS_ROUTE = "/__hui/session-groups";
const SESSION_GROUP_ONE = /^\/__hui\/session-groups\/([^/]+)$/;
const SESSION_GROUP_ORDER_MAX = 1_000;
/** The session itself, for changing it rather than acting on it. */
const SESSION_ONE = /^\/__hui\/sessions\/([^/]+)$/;
/** Characters no group label may carry: a label reaches bot names, menus and prompts. */
const CONTROL = /[\p{Cc}]/u;

/** Prompts may carry images inline, so they get their own, larger ceiling. */
export const MAX_PROMPT_BYTES = 24 * 1024 * 1024;

/** Why a bot's chat refuses an operation that would shorten, fork or delete it (409). A clear and a rewind are allowed:
 * they keep the bot's memory to what the chat still holds. Without a handle (an unreadable bot registry), the record's
 * `bot` field alone refuses. */
export function foreverChatRefusal(handle: string | undefined, operation: "compact" | "fork" | "delete"): string {
  const chat = handle ? `@${handle}'s` : "a bot's";
  return {
    compact: `This is ${chat} forever chat: its memory condenses it by itself, so it is not compacted by hand.`,
    fork: `This is ${chat} forever chat: it cannot be forked. Rewind to a message instead.`,
    delete: `This is ${chat} forever chat: archive the bot instead${handle ? ` (hui bot remove ${handle})` : ""}, which keeps its chat and memory, or delete the bot${handle ? ` (hui bot delete ${handle})` : ""} with its chat, memory and folder.`,
  }[operation];
}

/** A group's label, normalised the one way every route reads one: trimmed, 1-`SESSION_GROUP_MAX` characters, without
 * control characters, and never the reserved `ungrouped`. Every group route calls this, so a
 * group created here can always be named there. */
export function sessionGroupName(body: Record<string, unknown>, key = "name"): string {
  if (typeof body[key] !== "string") throw new Error("A group name is required.");
  const value = body[key].trim();
  if (!value || value.length > SESSION_GROUP_MAX || CONTROL.test(value)) {
    throw new Error(`A group name must be 1-${SESSION_GROUP_MAX} characters, without control characters.`);
  }
  if (value.toLocaleLowerCase() === "ungrouped") {
    throw new Error('"ungrouped" is reserved for sessions without a group.');
  }
  return value;
}

/** The complete catalog order; registry validation rejects stale lists. */
function sessionGroupOrder(body: Record<string, unknown>): string[] {
  const order = body["order"];
  if (!Array.isArray(order) || order.length > SESSION_GROUP_ORDER_MAX) {
    throw new Error(`A group order must list at most ${SESSION_GROUP_ORDER_MAX} groups.`);
  }
  return order.map((label) => {
    if (typeof label !== "string" || !label || label.length > SESSION_GROUP_MAX) {
      throw new Error(`Group names must be 1-${SESSION_GROUP_MAX} characters.`);
    }
    return label;
  });
}

/** A group's directory as a request states it: trimmed and, on this machine, resolved and required to be an existing
 * directory; on a remote worker only its shape is checked here, because the directory is on that machine. */
async function groupCwd(raw: unknown, worker: string | undefined): Promise<string> {
  if (typeof raw !== "string") throw new Error("Working directory must be text.");
  const entered = raw.trim();
  if (!entered) return "";
  // A worker's directory is on that machine: HUI can only check its shape here.
  if (worker) {
    if (!entered.startsWith("/") && entered !== "~" && !entered.startsWith("~/")) throw new Error("A remote directory must be absolute or start with ~/.");
    return entered;
  }
  return existingDirectory(entered);
}

/** A group's New session defaults from a request body, validated the one way
 * creation and PATCH both define them: an absent key is left alone and an
 * empty string clears it. */
async function sessionGroupDefaults(body: Record<string, unknown>, options: {
  /** The worker the group runs on now; a patch that names none keeps it. */
  currentWorker?: string;
  hasWorker: (id: string) => Promise<boolean>;
}): Promise<SessionGroupDefaults> {
  const defaults: SessionGroupDefaults = {};
  let worker = options.currentWorker;
  if ("worker" in body) {
    if (typeof body["worker"] !== "string") throw new Error("Worker must be a worker id.");
    const value = body["worker"].trim();
    if (value && !(await options.hasWorker(value))) throw new Error(`No worker named ${value}. See Settings → Workers.`);
    defaults.worker = value;
    worker = value || undefined;
  }
  if ("cwd" in body) defaults.cwd = await groupCwd(body["cwd"], worker);
  if ("workspaceMode" in body) {
    const mode = body["workspaceMode"];
    if (mode !== "" && mode !== "branch" && mode !== "worktree") throw new Error("Environment must be branch or worktree.");
    defaults.workspaceMode = mode;
  }
  if ("baseRef" in body) defaults.baseRef = sessionText(body, "baseRef", SESSION_TITLE_MAX, { optional: false, allowEmpty: true })!;
  if ("connectors" in body) {
    const raw = body["connectors"];
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Group connectors must be a map of connector id to boolean.");
    const connectors: Record<string, boolean> = {};
    for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
      if (!/^[a-z0-9][a-z0-9_-]{0,63}$/u.test(key) || typeof value !== "boolean") {
        throw new Error(`Invalid connector override for "${key}".`);
      }
      connectors[key] = value;
    }
    defaults.connectors = connectors;
  }
  // A mode the request states is stored, and an empty string or null clears the group's own answer so it inherits
  // Settings' default again.
  if ("autonomousMode" in body) {
    const mode = body["autonomousMode"];
    if (mode !== "" && mode !== null && !isAutonomousMode(mode)) throw new Error("Default autonomy must be off or autonomous.");
    defaults.autonomousMode = mode === "" || mode === null ? "" : mode;
  }
  if ("supervisorMode" in body) {
    const mode = body["supervisorMode"];
    if (mode !== "" && mode !== null && !isGroupSupervisorMode(mode)) throw new Error("Supervisor must be auto, rules-only or off.");
    defaults.supervisorMode = mode === "" || mode === null ? "" : mode;
  }
  // Factory defaults are one object: each field is optional, and an empty string or null clears that field while an
  // absent key leaves it alone.
  if ("factory" in body) {
    const raw = body["factory"];
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Factory defaults must be an object.");
    const values = raw as Record<string, unknown>;
    const factory: NonNullable<SessionGroupDefaults["factory"]> = {};
    if ("cwd" in values) factory.cwd = values["cwd"] === null ? "" : await groupCwd(values["cwd"], worker);
    for (const key of ["pipeline", "pool"] as const) {
      if (!(key in values)) continue;
      const value = values[key];
      if (value === null) { factory[key] = ""; continue; }
      if (typeof value !== "string") throw new Error(`Factory ${key} must be text.`);
      const text = value.trim();
      if (text.length > SESSION_TITLE_MAX || CONTROL.test(text)) {
        throw new Error(`Factory ${key} must be at most ${SESSION_TITLE_MAX} characters, without control characters.`);
      }
      factory[key] = text;
    }
    if ("worktree" in values) {
      const value = values["worktree"];
      if (value === null) factory.worktree = null;
      else if (typeof value !== "boolean") throw new Error("Factory worktree must be true or false.");
      else factory.worktree = value;
    }
    defaults.factory = factory;
  }
  return defaults;
}

export async function sessionGroupPatch(body: Record<string, unknown>, options: {
  /** The worker the group runs on now; a patch that names none keeps it. */
  currentWorker?: string;
  hasWorker: (id: string) => Promise<boolean>;
}): Promise<SessionGroupDefaults & { label?: string }> {
  const patch = {
    ...("name" in body ? { label: sessionGroupName(body) } : {}),
    ...(await sessionGroupDefaults(body, options)),
  };
  if (Object.keys(patch).length === 0) throw new Error("Nothing to change.");
  return patch;
}

/** Input/import-source failures are client-visible 400s; registry integrity or
 * storage failures are backend failures and must never be misreported as bad
 * user input. */
export function sessionMutationErrorStatus(error: unknown): 400 | 500 {
  return error instanceof SessionRegistryError ? 500 : 400;
}

export function createSessionRoutes(deps: {
  sessionList: { refresh(): Promise<SessionList>; snapshot(): Promise<SessionList> };
  lifecycle: Pick<ReturnType<typeof createSessionLifecycle>, "createSession" | "sendInitialPrompt" | "startWorktreeSession" | "deleteSession" | "updateSession">;
  views: Pick<ReturnType<typeof createSessionViews>, "toView">;
  bots: Pick<BotService, "botForSession">;
  workers: Pick<WorkerService, "list">;
  /** Seeds a new group's Captain (`staff/service.ts`); absent where no bot is seeded (a route test's own deps). */
  captains?: {
    ensure: (group: { label: string; worker?: string; cwd?: string }) => Promise<string | undefined>;
    /** Moves a renamed group's Captain to the new label before `ensure` runs for it. */
    rename?: (from: string, to: string) => Promise<void>;
  };
}) {
  async function handle(request: RouteRequest): Promise<JsonResult | undefined> {
    const { method, path } = request;
    const { sessionList, bots } = deps;
    const { createSession, sendInitialPrompt, startWorktreeSession, deleteSession, updateSession } = deps.lifecycle;
    const { toView } = deps.views;
    const hasWorker = async (id: string) => (await deps.workers.list()).some((worker) => worker.id === id);

    if (path === SESSION_GROUPS_ROUTE && method === "POST") {
      try {
        const body = (await request.json()) as Record<string, unknown>;
        const label = sessionGroupName(body);
        const defaults = await sessionGroupDefaults(body, { hasWorker });
        await createSessionGroup(label, defaults);
        // The group's Captain is created with the group, so a new project group has its own from the start. A group that
        // names no project directory, or whose machine is a worker that is not connected, gets none: the group is created
        // either way, and `hui doctor` reports a group still without one.
        await deps.captains?.ensure({
          label,
          ...(defaults.worker ? { worker: defaults.worker } : {}),
          ...(defaults.cwd ? { cwd: defaults.cwd } : {}),
        }).catch(() => undefined);
        return reply(SessionList, await sessionList.refresh());
      } catch (error) {
        return reply(SessionError, {
          error: error instanceof Error ? error.message : "Could not create that group.",
        }, sessionMutationErrorStatus(error));
      }
    }

    if (path === SESSION_GROUPS_ROUTE && method === "PUT") {
      try {
        const body = (await request.json()) as Record<string, unknown>;
        await reorderSessionGroups(sessionGroupOrder(body));
        return reply(SessionList, await sessionList.refresh());
      } catch (error) {
        return reply(SessionError, {
          error: error instanceof Error ? error.message : "Could not reorder the groups.",
        }, sessionMutationErrorStatus(error));
      }
    }

    const groupOne = path.match(SESSION_GROUP_ONE);
    if (groupOne && (method === "PATCH" || method === "DELETE")) {
      const label = decodeURIComponent(groupOne[1] ?? "");
      try {
        if (method === "DELETE") {
          await deleteSessionGroup(label);
        } else {
          const body = (await request.json()) as Record<string, unknown>;
          const current = (await readSessionGroups()).find((group) => group.label === label);
          const patch = await sessionGroupPatch(body, {
            ...(current?.worker ? { currentWorker: current.worker } : {}),
            hasWorker,
          });
          await updateSessionGroup(label, patch);
          const named = patch.label ?? label;
          // A renamed group keeps its Captain: its record and bot move to the new label before `ensure` looks for one.
          if (patch.label !== undefined && patch.label !== label) {
            await deps.captains?.rename?.(label, patch.label).catch(() => undefined);
          }
          if (patch.connectors !== undefined) await liveSessions.syncGroupConnectors(named);
          // A group that has just named its project directory gets its Captain now, as a group created with one does:
          // that directory is where its Captain's sessions run. A group still without one, or whose machine is a worker
          // that is not connected, gets none, and the gateway's next start tries again.
          const stated = (await readSessionGroups()).find((group) => group.label === named);
          if ((patch.cwd !== undefined || patch.label !== undefined) && stated?.cwd) {
            await deps.captains?.ensure({
              label: stated.label,
              ...(stated.worker ? { worker: stated.worker } : {}),
              cwd: stated.cwd,
            }).catch(() => undefined);
          }
        }
        return reply(SessionList, await sessionList.refresh());
      } catch (error) {
        return reply(SessionError, {
          error: error instanceof Error ? error.message : "Could not update that group.",
        }, sessionMutationErrorStatus(error));
      }
    }

    if (path === SESSIONS_SEARCH_ROUTE && method === "GET") {
      const query = request.query.get("q")?.trim() ?? "";
      if (query.length < 2 || query.length > SEARCH_QUERY_MAX) {
        return reply(SessionError, { error: `Search for 2-${SEARCH_QUERY_MAX} characters.` }, 400);
      }
      return reply(SessionSearchResult, await searchSessions(query, request.signal));
    }

    if (path === SESSIONS_ROUTE) {
      if (method === "GET") {
        return reply(SessionList, await sessionList.snapshot());
      }
      if (method === "POST") {
        let body: Record<string, unknown>;
        try {
          // A launch may carry its first prompt's attachments, worktree or not.
          body = (await request.json(MAX_PROMPT_BYTES)) as Record<string, unknown>;
        } catch (error) {
          return reply(SessionError, {
            error: error instanceof Error ? error.message : "Could not read that session request.",
          }, sessionMutationErrorStatus(error));
        }
        if (body["worktree"] === true) {
          try {
            return reply(SessionResponse, { session: await startWorktreeSession(body) });
          } catch (error) {
            return reply(SessionError, {
              error: error instanceof Error ? error.message : "Could not start that session.",
            }, sessionMutationErrorStatus(error));
          }
        }
        try {
          const record = await createSession(body);
          // The gateway sends the first prompt itself once the runtime is idle: closing or
          // reloading the page loses nothing, whichever mode started the session.
          sendInitialPrompt(record, body);
          return reply(SessionResponse, { session: toView(record, liveSessions.status(record.id)) });
        } catch (error) {
          return reply(SessionError, {
            error: error instanceof Error ? error.message : "Could not start that session.",
          }, sessionMutationErrorStatus(error));
        }
      }
      return reply(SessionError, { error: "method not allowed" }, 405);
    }

    const one = path.match(SESSION_ONE);
    if (one && (method === "PATCH" || method === "DELETE")) {
      const id = decodeURIComponent(one[1] ?? "");

      const pending = pendingSessions.get(id);
      if (pending) {
        if (method === "DELETE" && pending.error) {
          pendingSessions.delete(id);
          return reply(SessionOk, { ok: true });
        }
        return reply(SessionError, { error: pending.error ?? "The Git worktree is still being created." }, 409);
      }

      const owned = (await readRegistry()).find((session) => session.id === id);

      if (method === "DELETE") {
        // A bot owns its chat: deleting the row would orphan the bot. Archiving keeps both.
        const owner = await bots.botForSession(id).then((bot) => bot ? { handle: bot.handle } : undefined, () => owned?.bot ? { handle: undefined } : undefined);
        if (owner) {
          return reply(SessionError, { error: foreverChatRefusal(owner.handle, "delete") }, 409);
        }
        // Block stale opens first, but keep the runtime and streams alive until
        // registry removal commits. A storage failure rolls the tombstone back.
        try {
          await deleteSession(id);
        } catch (error) {
          return reply(SessionError, {
            error: error instanceof Error ? error.message : "Could not remove that session.",
          }, error instanceof SessionNotFoundError ? 404 : 500);
        }
        // The conversation file under ~/.pi is pi's and is deliberately left
        // alone; losing a transcript because you tidied a list is unforgivable.
        return reply(SessionOk, { ok: true });
      }

      const body = (await request.json()) as Record<string, unknown>;
      try {
        const next = await updateSession(id, body);
        return reply(SessionResponse, { session: toView(next, liveSessions.status(id)) });
      } catch (error) {
        return reply(SessionError, { error: error instanceof Error ? error.message : "Could not update that session." }, error instanceof SessionNotFoundError
          ? 404
          : error instanceof SessionRegistryError
            ? 500
            : 400);
      }
    }

    return undefined;
  }

  return { handle };
}

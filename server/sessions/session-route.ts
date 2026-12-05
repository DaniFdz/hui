/**
 * How a session's model and reasoning are chosen from HUI's Settings, with no I/O of its own: a named route from
 * Settings → Models → Subagent routes, or the raw model only when Settings selects it, never a caller's own level.
 * `sessions_spawn` resolves a child this way, and `create_session` starts a lead on the same terms, so a chat can name
 * neither a model the operator never chose nor one the catalog does not hold.
 */
import type { Settings } from "../api/settings.ts";
import { AgentToolInputError } from "./session-tree.ts";
import { isThinkingLevel } from "./thinking.ts";

/** `provider/id`, the one shape a model name takes. */
const MODEL_ID = /^[^/\s]+\/\S+$/;

/** The stored route a call names, by its exact name. A name no route carries is refused with the configured ones. */
export function resolveSubagentRoute(
  routes: Settings["models"]["routes"],
  name: string,
): Settings["models"]["routes"][number] {
  const match = routes.find((entry) => entry.name === name);
  if (match) return match;
  if (!routes.length) {
    throw new AgentToolInputError(
      `Unknown route: ${name}. No subagent routes are configured yet; add one in HUI's Settings → Models → Subagent routes.`,
    );
  }
  throw new AgentToolInputError(`Unknown route: ${name}. Configured routes are ${routes.map((entry) => entry.name).join(", ")}.`);
}

/** Reject a model the catalog does not hold, before a session exists, so the caller can retry in the same turn.
 * An unavailable or empty catalog is not a reason to block. */
export function assertModelAvailable(available: readonly string[], model: string, route?: string): void {
  if (!available.length || available.includes(model)) return;
  if (route) throw new AgentToolInputError(`Route ${route} names an unavailable model; update it in HUI's Settings → Models → Subagent routes.`);
  const id = model.slice(model.lastIndexOf("/") + 1);
  const similar = available.filter((name) => name.endsWith(`/${id}`)).slice(0, 5);
  throw new AgentToolInputError(similar.length
    ? `Unknown model: ${model}. Did you mean ${similar.join(" or ")}?`
    : `Unknown model: ${model}. Available models include ${available.slice(0, 10).join(", ")}.`);
}

/** The models HUI's Settings select, in the order the refusal names them. Empty values are not a selection. */
function selectedModels(models: Settings["models"]): string[] {
  const values = [models.primary, models.fallback, models.utility, ...models.routes.map((entry) => entry.model)];
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))];
}

/** The routes a refusal offers beside the selected models: the configured ones in their own order, so an agent is never
 * sent to a route that does not exist, and no clause at all while none is configured. */
function routeHint(routes: Settings["models"]["routes"]): string {
  return routes.length ? `, or a route (${routes.map((entry) => entry.name).join(", ")})` : "";
}

/** A level a call may hand a lead: PI's levels through Maximum. Ultra is the operator's own per-session choice, so no
 * call, saved default or route delegates it. */
function isCallThinkingLevel(level: string): boolean {
  return isThinkingLevel(level) && level !== "ultra";
}

/**
 * What a lead or a child starts on: the route a call names (its model and thinking level), or a raw model only when
 * Settings selects it — the primary, the fallback, the utility or a configured route's model — else the primary. The
 * reasoning comes from the call, then the route's pinned level, then the saved default — never the calling chat's, so no
 * session inherits a level the operator did not choose for it.
 */
export function leadRouting(input: {
  models: Settings["models"];
  route?: string;
  model?: string;
  thinking?: string;
  available?: readonly string[];
}): { model?: string; thinking?: string } {
  const { models, route, model, thinking } = input;
  if (route && model) {
    throw new AgentToolInputError("Pass route or model, not both: a route already names a model.");
  }
  if (model && !MODEL_ID.test(model)) {
    throw new AgentToolInputError("model must use provider/id format.");
  }
  if (model) {
    const selected = selectedModels(models);
    if (!selected.includes(model)) {
      throw new AgentToolInputError(
        `The lead runs on a model selected in HUI's Settings → Models. Selected: ${selected.length ? selected.join(", ") : "none yet"}${routeHint(models.routes)}.`,
      );
    }
  }
  if (thinking && !isCallThinkingLevel(thinking)) {
    throw new AgentToolInputError(`Unsupported thinking level: ${thinking}`);
  }
  const picked = route ? resolveSubagentRoute(models.routes, route) : undefined;
  const chosen = picked?.model || model || models.primary || undefined;
  // Only a model the route supplied is the route's to fix: one inherited from the primary is the primary's.
  if (chosen) assertModelAvailable(input.available ?? [], chosen, picked?.model ? route : undefined);
  const level = thinking || picked?.thinking || models.thinking || undefined;
  return {
    ...(chosen ? { model: chosen } : {}),
    ...(level ? { thinking: level } : {}),
  };
}

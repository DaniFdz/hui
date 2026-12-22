/**
 * The Software Factory's five agent tools: the four validated lane tools a Factory lane leader's conversation calls
 * (`factory_advance`, `factory_loop_back`, `factory_record_artifact`, `factory_escalate`) and `factory_dispatch`, the
 * pending-draft tool any session's model calls to hand the operator a spec.
 *
 * This module is the gateway's dispatch boundary for them: it refuses every one of the five while Settings → Labs
 * holds `labs.factory` off, before the engine or the store is touched, validates that the arguments are an object
 * carrying the lane and stage strings, and forwards the four lane calls to the engine's handlers with the calling
 * conversation's id, whose settled results (`ok: true` or a refusal code) reach the model. Nothing here starts a
 * lane or reads a provider: a draft is recorded through the store and waits for the operator's confirmation, and the
 * engine owns every lane transition and refusal code.
 */
import type { FactoryEngine, FactoryToolResult } from "../factory/engine.ts";
import {
  FACTORY_DRAFT_FIELD_LIMIT,
  FACTORY_DRAFT_SPEC_LIMIT,
  FACTORY_DRAFT_TITLE_LIMIT,
} from "../factory/state-machine.ts";
import type { FactoryStore } from "../factory/store.ts";
import type { Settings } from "../hui-settings.ts";

/** The four validated tools a Factory lane leader's conversation calls. */
export const FACTORY_LEADER_TOOLS = [
  "factory_advance",
  "factory_loop_back",
  "factory_record_artifact",
  "factory_escalate",
] as const;

/** The validated completion tool a Factory node worker's conversation calls (alongside `factory_escalate`). */
export const FACTORY_NODE_TOOLS = [
  "factory_node_done",
] as const;

/** Every validated Factory lane/node tool (leader + node); offered selectively by `factoryLaneToolRemovals`. */
export const FACTORY_LANE_TOOLS = [
  ...FACTORY_LEADER_TOOLS,
  ...FACTORY_NODE_TOOLS,
] as const;

/** Role → offered Factory lane/node tools (`factory_dispatch` is always offered everywhere). */
export const FACTORY_TOOLS_BY_ROLE = {
  leader: FACTORY_LEADER_TOOLS,
  node: ["factory_node_done", "factory_escalate"] as const,
  none: [] as const,
} as const;

/** The pending-draft tool: offered everywhere, refused while `labs.factory` is off. */
export const FACTORY_DISPATCH_TOOL = "factory_dispatch";

export type FactoryLaneTool = (typeof FACTORY_LANE_TOOLS)[number];

export type FactoryToolDeps = {
  engine: Pick<FactoryEngine, "advanceStage" | "loopBack" | "recordArtifact" | "escalate" | "nodeDone">;
  store: Pick<FactoryStore, "createDraft">;
  settings: () => Promise<Pick<Settings, "labs">>;
};

export type FactoryToolHandler = (callerSessionId: string, action: string, params: unknown) => Promise<FactoryToolResult>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const refused = (code: string, error: string): FactoryToolResult => ({ ok: false, code, error });

const textField = (params: Record<string, unknown>, key: string): string | undefined => {
  const raw = params[key];
  if (typeof raw !== "string") return undefined;
  const value = raw.trim();
  return value === "" ? undefined : value;
};

/** The message every Factory tool answers while `labs.factory` is off, naming the setting the operator turns on. */
const FACTORY_DISABLED_MESSAGE = "Software Factory is off: turn on Settings → Labs → labs.factory before any Factory tool acts.";

/** Record one pending draft; never a lane. Enforces the draft's bounds. */
async function dispatchDraft(deps: FactoryToolDeps, callerSessionId: string, params: unknown): Promise<FactoryToolResult> {
  if (!isRecord(params)) return refused("invalid_request", "Factory tool arguments must be an object.");
  const title = textField(params, "title");
  if (!title) return refused("invalid_request", "title is required.");
  if (title.length > FACTORY_DRAFT_TITLE_LIMIT) {
    return refused("invalid_request", `title must be at most ${FACTORY_DRAFT_TITLE_LIMIT} characters.`);
  }
  const spec = textField(params, "spec");
  if (!spec) return refused("invalid_request", "spec is required.");
  if (spec.length > FACTORY_DRAFT_SPEC_LIMIT) {
    return refused("invalid_request", `spec must be at most ${FACTORY_DRAFT_SPEC_LIMIT} characters.`);
  }
  const optional: Record<"group" | "pipeline" | "pool", string | undefined> = { group: undefined, pipeline: undefined, pool: undefined };
  for (const key of ["group", "pipeline", "pool"] as const) {
    const raw = params[key];
    if (raw === undefined || raw === null) continue;
    if (typeof raw !== "string") return refused("invalid_request", `${key} must be text.`);
    const value = raw.trim();
    if (value === "") continue;
    if (value.length > FACTORY_DRAFT_FIELD_LIMIT) {
      return refused("invalid_request", `${key} must be at most ${FACTORY_DRAFT_FIELD_LIMIT} characters.`);
    }
    optional[key] = value;
  }
  const sourceSessionId = callerSessionId.trim();
  const draft = await deps.store.createDraft({
    title,
    spec,
    ...(optional.group !== undefined ? { group: optional.group } : {}),
    ...(optional.pipeline !== undefined ? { pipeline: optional.pipeline } : {}),
    ...(optional.pool !== undefined ? { pool: optional.pool } : {}),
    ...(sourceSessionId !== "" ? { sourceSessionId } : {}),
  });
  return {
    ok: true,
    draftId: draft.id,
    title: draft.title,
    group: draft.group,
    ...(draft.pipeline !== undefined ? { pipeline: draft.pipeline } : {}),
    ...(draft.pool !== undefined ? { pool: draft.pool } : {}),
    status: draft.status,
    message: "Draft recorded; nothing has started. Tell the operator the draft waits for their confirmation before any lane runs.",
  };
}

/**
 * Build the gateway's dispatcher for the five Factory tools. Every action is refused `factory_disabled` while
 * `labs.factory` is off, before the engine or the store is touched. The four lane tools forward the calling
 * conversation's id and the validated arguments to the engine's handlers; `factory_dispatch` writes a pending draft
 * through the store. A malformed call answers the engine's settled refusal shape without touching the engine or the
 * store.
 */
export function dispatchFactoryTool(deps: FactoryToolDeps): FactoryToolHandler {
  return async (callerSessionId, action, params) => {
    if (action !== FACTORY_DISPATCH_TOOL && !(FACTORY_LANE_TOOLS as readonly string[]).includes(action)) {
      return refused("unknown_action", `Unknown Factory tool: ${action}`);
    }
    const settings = await deps.settings();
    if (settings.labs.factory !== true) return refused("factory_disabled", FACTORY_DISABLED_MESSAGE);
    if (action === FACTORY_DISPATCH_TOOL) return dispatchDraft(deps, callerSessionId, params);
    if (!isRecord(params)) return refused("invalid_request", "Factory tool arguments must be an object.");
    if (textField(params, "lane") === undefined) return refused("invalid_request", "lane is required.");
    if (textField(params, "stage") === undefined) return refused("invalid_request", "stage is required.");
    switch (action as FactoryLaneTool) {
      case "factory_advance":
        return deps.engine.advanceStage(callerSessionId, params);
      case "factory_loop_back":
        return deps.engine.loopBack(callerSessionId, params);
      case "factory_record_artifact":
        return deps.engine.recordArtifact(callerSessionId, params);
      case "factory_node_done":
        return deps.engine.nodeDone(callerSessionId, params);
      default:
        return deps.engine.escalate(callerSessionId, params);
    }
  };
}

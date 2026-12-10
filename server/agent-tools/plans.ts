/**
 * The `submit_plan` agent tool: one session states the plan for its task, and that plan becomes a durable card on the
 * operator's dashboard.
 *
 * The card lives in `coordination.json` (`server/coordination/store.ts`), never in the session's process, so a plan
 * survives a restart, a compaction and a closed browser tab. In `plan-first` (and in a session that is not Autonomous at
 * all) the call raises the card and returns at once; the operator's answer arrives later as a message. In `full-auto`
 * the plan is recorded with no card to wait on, and the session carries on. `answerPlanAsk` in
 * `server/routes/coordination.ts` is what an answer does to the session that submitted it.
 */
import { createHash } from "node:crypto";

import type { AskOption, CoordinationSessionRow, DurableAsk } from "../api/coordination.ts";
import type { AutonomousMode } from "../api/sessions.ts";
import type { CoordinationStore } from "../coordination/store.ts";

/** A plan is Markdown a person reads: bounded, so one card cannot fill the coordination file. */
export const PLAN_LIMITS = { title: 200, summary: 2_000, plan: 32 * 1_024, risks: 20, files: 40, dependsOn: 40 } as const;

/** The three answers a plan card offers, the handoff first because it is the one that hands the driving over. Neither
 * answer hides the work from the group's chief: both leave a row with the plan on the board, and its `driver` says who
 * keeps it moving. */
export const PLAN_OPTIONS: readonly AskOption[] = [
  {
    id: "approve-handoff",
    label: "Approve & let the Chief drive",
    description: "Starts it as an Autonomous plan-first lead: HUI's supervisor continues it when it stops, and the Chief reads it as its own.",
    recommended: true,
  },
  {
    id: "approve",
    label: "Approve, I'll drive it",
    description: "Starts the work in this chat. The Chief still sees the row on the board; nothing resumes it when it stops.",
  },
  {
    id: "changes",
    label: "Request changes",
    description: "Send feedback in the text box below.",
  },
];

export class PlanInputError extends Error {
  override name = "PlanInputError";
}

/** The session a plan belongs to, as this module needs it. */
export type PlanSession = {
  id: string;
  title: string;
  group: string;
  autonomousMode: AutonomousMode;
  initialPrompt?: string;
  updatedAt?: string;
};

export type PlanDeps = {
  store: CoordinationStore;
  /** The registry record of the calling session, read on every call so a handoff made a moment ago is visible. */
  session: (sessionId: string) => Promise<PlanSession | undefined>;
  /** The group's current requirement revision, which the plan is written against. */
  groupRevision: (group: string) => Promise<number>;
  now?: () => Date;
};

/** A plan's identity: the text and the connections it was written with, so an answer that names another one is stale. */
export function planDigest(input: { title: string; plan: string; files: readonly string[]; dependsOn: readonly string[] }): string {
  return createHash("sha256")
    .update([input.title, input.plan, [...input.files].sort().join(","), [...input.dependsOn].sort().join(",")].join("\n"), "utf8")
    .digest("hex");
}

function text(params: Record<string, unknown>, key: string, maximum: number, required = true): string {
  const raw = params[key];
  if (raw === undefined || raw === null) {
    if (required) throw new PlanInputError(`${key} is required.`);
    return "";
  }
  if (typeof raw !== "string") throw new PlanInputError(`${key} must be text.`);
  const value = raw.trim();
  if (!value && required) throw new PlanInputError(`${key} must not be empty.`);
  if (value.length > maximum) throw new PlanInputError(`${key} must be at most ${maximum} characters.`);
  return value;
}

/** A list of short names, deduplicated, in the order they were given. */
function names(params: Record<string, unknown>, key: string, maximum: number): string[] {
  const raw = params[key];
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new PlanInputError(`${key} must be a list.`);
  if (raw.length > maximum) throw new PlanInputError(`${key} must hold at most ${maximum} entries.`);
  const seen = new Set<string>();
  for (const entry of raw) {
    if (typeof entry !== "string" || !entry.trim()) throw new PlanInputError(`${key} must hold non-empty text.`);
    if (entry.trim().length > 400) throw new PlanInputError(`${key} entries must be at most 400 characters.`);
    seen.add(entry.trim());
  }
  return [...seen];
}

/** The row a plan writes, merged over whatever the group already knows about the session. */
export function planRowPatch(input: {
  planSummary: string;
  planDigest: string;
  files: readonly string[];
  dependsOn: readonly string[];
  contractRev: number;
  at: string;
}): Partial<CoordinationSessionRow> {
  return {
    planSummary: input.planSummary,
    planDigest: input.planDigest,
    files: [...input.files],
    dependsOn: [...input.dependsOn],
    contractRev: input.contractRev,
    updatedAt: input.at,
  };
}

/** The session's row as this module states it when the group has none: absent fields keep the stored ones. */
function baseRow(session: PlanSession, at: string, state: CoordinationSessionRow["state"]): CoordinationSessionRow {
  return {
    sessionId: session.id,
    title: session.title,
    group: session.group,
    state,
    dependsOn: [],
    files: [],
    contractRev: 0,
    appliedRev: 0,
    supervisorAttempts: 0,
    supervisorBudget: 0,
    autoAnsweredCount: 0,
    driver: session.autonomousMode === "off" ? "operator" : "supervisor",
    updatedAt: session.updatedAt ?? at,
  };
}

/** What the model reads back, and what the card's answer later refers to. */
export type PlanResult = {
  status: "awaiting-approval" | "recorded";
  planDigest: string;
  /** Present when the plan raised a card: the dashboard's id for it. */
  askId?: string;
  message: string;
};

export class Plans {
  readonly #store: CoordinationStore;
  readonly #session: PlanDeps["session"];
  readonly #groupRevision: PlanDeps["groupRevision"];
  readonly #now: () => Date;

  constructor(deps: PlanDeps) {
    this.#store = deps.store;
    this.#session = deps.session;
    this.#groupRevision = deps.groupRevision;
    this.#now = deps.now ?? (() => new Date());
  }

  /** `submit_plan`: record the plan, then either raise the card that approves it or say it is recorded. */
  async submit(callerSessionId: string, params: Record<string, unknown>): Promise<PlanResult> {
    const session = await this.#session(callerSessionId);
    if (!session) throw new PlanInputError("Conversation no longer exists.");
    if (!session.group) {
      throw new PlanInputError("A plan needs a session group: this session belongs to none, so no chief or board can see the plan.");
    }
    const title = text(params, "title", PLAN_LIMITS.title);
    const plan = text(params, "plan", PLAN_LIMITS.plan);
    const summary = text(params, "summary", PLAN_LIMITS.summary, false) || title;
    const risks = names(params, "risks", PLAN_LIMITS.risks);
    const files = names(params, "files", PLAN_LIMITS.files);
    const dependsOn = names(params, "dependsOn", PLAN_LIMITS.dependsOn);
    const digest = planDigest({ title, plan, files, dependsOn });
    const at = this.#now().toISOString();
    const contractRev = await this.#groupRevision(session.group);
    const planSummary = summary.split("\n").map((line) => line.trim()).find((line) => line.length > 0) ?? title;
    await this.#store.patchSessionRow(
      session.group,
      baseRow(session, at, session.autonomousMode === "off" ? "planning" : "executing"),
      planRowPatch({ planSummary: planSummary.slice(0, 500), planDigest: digest, files, dependsOn, contractRev, at }),
    );
    if (session.autonomousMode === "full-auto") {
      return {
        status: "recorded",
        planDigest: digest,
        message: "Plan recorded on the operator's dashboard. Autonomous mode is full-auto: carry on with the plan you just submitted and do not wait for an answer.",
      };
    }
    // The same plan submitted twice is one card, and a changed one is a new card the operator can tell apart.
    const ask: DurableAsk = {
      id: `plan-${session.id}-${digest.slice(0, 16)}`,
      sessionId: session.id,
      sessionTitle: session.title,
      group: session.group,
      kind: "plan",
      title: title,
      question: summary,
      ...(risks.length ? { why: `Risks: ${risks.join("; ")}` } : {}),
      ...(session.initialPrompt ? { originRequest: session.initialPrompt.split("\n")[0]!.slice(0, 200) } : {}),
      planMarkdown: plan,
      planDigest: digest,
      options: PLAN_OPTIONS.map((option) => ({ ...option })),
      freeText: true,
      evidence: files.length ? [{ label: "Files this plan touches", detail: files.join(", ") }] : [],
      state: "open",
      createdAt: at,
      fingerprint: digest,
    };
    const raised = await this.#store.raiseAsk(ask);
    return {
      status: "awaiting-approval",
      planDigest: digest,
      askId: raised.id,
      message: [
        "Plan submitted. It is on the operator's dashboard now, and the answer arrives as a message in this conversation.",
        "End your turn with nothing else implemented: a subagent's result or the passing of time is not approval.",
      ].join(" "),
    };
  }
}

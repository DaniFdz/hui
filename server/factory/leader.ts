/**
 * The Software Factory's Lane Leader: the prompt a lane's leader conversation carries, the staff pack's
 * `delegate` and `verify` playbooks it reads, each node attempt's brief, the layered node-skill reader and the
 * refusal vocabulary of the four validated Factory tools.
 *
 * A lane's leader is one Pi Durable conversation that plans, delegates and judges and never writes product code.
 * Its prompt is assembled per request from the lane's own skill record (`server/sessions/sessions.ts`,
 * `factoryLane`), the staff pack's two playbooks under `STAFF_PACK_ROOT` (`server/staff/pack.ts`) and the lane's
 * spec path when the caller can resolve it. Nothing here reads a provider, opens a session or touches a lane
 * store: the registry lookup, the pack root and the lane lookup are all injected, so tests run on a temp folder or
 * the real pack. Node skills layer by name: the operator's `FACTORY_DIR/pipelines/skills/`, then the repository's
 * `.hui/factory/skills/`, then the bundled `skills/` folder (copied to `build/skills/` by `scripts/build.mjs`).
 *
 * `composeNodeBrief` is a pure string builder: a node attempt reads the skill body, the lane spec's path, the
 * artifact paths its YAML `reads` list names, the artifact kinds its YAML `artifacts` list declares (expected
 * outputs, never an advance gate), the checkout it works in, the attempt directory it writes `report.md` and
 * `state.yaml` into, the route it runs on (or a line saying to omit it and inherit the leader's own model when no
 * route is named) and, on a loop-back, one line naming where it came back from and how much of the retry budget
 * is spent. Alongside those it prints the sections the engine prepared from the ledger and the disk: the lane's
 * earlier settled attempts whose directories still hold files (the failed attempt a loop-back came from first), the
 * notes of the repository's project memory and the follow-ups the operator assigned to this lane. Every one of those
 * is passed in already bounded, so the composer only formats them. Every brief instructs the node to include the
 * lane's hidden GitHub body marker in every review, issue comment or thread reply it posts. When the caller passes
 * the gateway-owned shepherd watcher metadata, a `factory-shepherd` brief also carries a section naming that
 * watcher's id, state and target or saying none is recorded yet and the gateway will arm it, and forbids the node
 * from listing, starting or re-arming a watcher itself. A pull request stage that runs again on a lane
 * that already recorded a pull request also reads one line naming that pull request URL, so the node updates it on
 * the same branch instead of opening another. When the answered card was the one the lane waited on, the brief also
 * prints the operator's answer with the GitHub step its option approved: the lane's agent performs that step with
 * the repository's own procedure, the gateway having written nothing to GitHub. `composeLeaderBrief` is the pure
 * builder of the message that carries
 * that brief to the Lane Leader: a
 * short leader-directed directive (this conversation leads the lane and is not the node; it spawns a fresh subagent
 * with `sessions_spawn` on the node's route — or hands the brief to the lane's worker for `verify` — and ends its
 * turn so the completion event wakes it, then reads `report.md` and `state.yaml` and records the verdict in that
 * turn) with the node brief carried verbatim under its own heading, so the leader hands it to its subagent instead
 * of acting as the node. `FactoryToolRefusal` is the typed refusal the gateway answers a validated tool call with:
 * the eight published codes plus `invalid_artifact` for an artifact kind outside the six the pipeline YAML names, and
 * `invalid_request` for a malformed argument the caller can fix.
 *
 * `factoryLaneRoleOf` reads one session's Factory role from the registry: the leader of a lane (its `factoryLane`
 * record), a node subagent of a lane (a `parentId` chain reaching one, bounded and cycle-safe), or neither. It is the
 * role the Durable host offers the four validated lane tools by (`server/runtimes/durable-tools.ts`).
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { STAFF_PACK_ROOT } from "../staff/pack.ts";
import { readRegistry } from "../sessions/sessions.ts";
import type { SessionRecord } from "../sessions/sessions.ts";
import type { FactoryDecisionOptionAction } from "./state-machine.ts";

/** The bundled skills folder beside the source module; copied to `build/skills/` in an installed package. */
export const BUNDLED_SKILL_ROOT = fileURLToPath(new URL("../../skills/", import.meta.url));

/** The refusal codes the validated Factory tools publish (docs/factory-spec.md, "The validated tools"). */
export const FACTORY_TOOL_REFUSAL_CODES = [
  "unknown_lane",
  "wrong_caller",
  "stale_stage",
  "invalid_manifest",
  "verdict_not_allowed",
  "budget_spent",
  "artifact_outside_checkout",
  "tier_not_allowed",
  "missing_evidence",
  "evidence_outside_attempt",
  "already_terminal",
] as const;

/** A refusal code: the eight published ones, plus the two gateway-side validation refusals a malformed tool call gets. */
export type FactoryToolRefusalCode = (typeof FACTORY_TOOL_REFUSAL_CODES)[number] | "invalid_artifact" | "invalid_request";

/** A validated tool call the gateway refuses. The caller is handed the code and a sentence naming why. */
export class FactoryToolRefusal extends Error {
  override name = "FactoryToolRefusal";
  readonly code: FactoryToolRefusalCode;

  constructor(code: FactoryToolRefusalCode, message: string) {
    super(message);
    this.code = code;
  }
}

/** What one attempt's brief says about the loop-back that re-entered its stage. */
export type FactoryLoopBackContext = {
  fromStageId: string;
  fromAttempt: number;
  reason: string;
  /** How many times the arc has now been taken, and the stage's budget. */
  count: number;
  max: number;
};

/** One earlier attempt of the lane that left files on disk in its own attempt directory. */
export type FactoryBriefEarlierAttempt = {
  stageId: string;
  attempt: number;
  status: "passed" | "failed";
  /** The attempt's absolute output directory, as `attemptOutputDir` names it. */
  dir: string;
  /** The file names that exist in that directory, sorted, already bounded by the caller. */
  files: readonly string[];
  /** True for the failed attempt a loop-back came from: printed first and marked as the one that sent the lane back. */
  loopBackFrom?: boolean;
};

/** The GitHub step an answered option stood for, as the node brief reports it: the approval the lane's agent
 * performs, with what GitHub reports for the pull request now (or why it could not be read). */
export type FactoryBriefDecisionAction = {
  action: FactoryDecisionOptionAction;
  ok: boolean;
  prUrl?: string;
  /** The pull request as `owner/repo#number`. */
  pullRequest?: string;
  state?: string;
  draft?: boolean;
  /** Whether GitHub already reports the pull request merged. */
  merged?: boolean;
  /** Why the pull request could not be read back. */
  error?: string;
};

/** Everything `composeNodeBrief` reads; every value is supplied by the engine from the ledger and the pipeline. */
export type ComposeNodeBriefInput = {
  lane: { id: string; title: string; repoDir: string; cwd: string; specPath: string };
  stage: { id: string; skill: string; route?: string; routes?: string[]; model?: string; reads?: string[]; artifacts?: string[] };
  attempt: { number: number; outputDir: string };
  /** The node skill's body and the file it came from. */
  skill: { text: string; path: string };
  /** The artifact paths the node's YAML `reads` list names, as the ledger resolved them. */
  reads: ReadonlyArray<{ name: string; path?: string }>;
  /** The route the node runs on: the operator's per-node override, the stage's own route or the stage's first
   * `routes` entry. Undefined when the pipeline names none and no override exists: the node then inherits the
   * leader's own model, so the brief tells the leader to spawn it with no `route` argument. */
  route?: string;
  /** The raw `provider/id` model the pipeline pins the stage to, when it names `model:` instead of a route. Absent
   * whenever the operator's per-node Settings override applies, because an override is a route. */
  model?: string;
  loopBack?: FactoryLoopBackContext;
  /** The pull request URL the lane already recorded, when a pull request stage runs again: the node updates that
   * pull request on the same branch instead of opening another. Absent on a first pass. */
  existingPullRequest?: string;
  /** The decision answer that re-entered the lane, carried into the brief so the leader sees what the operator chose
   * and, when the answered option named a GitHub step, the instruction it hands the lane: merge or mark the pull
   * request ready, with what GitHub reports for it. */
  decisionAnswer?: {
    decisionId: string;
    whatChanged: string;
    whyBlocked: string;
    recommendation: string;
    answer: string;
    /** The GitHub step the answered option approved, with what GitHub reports for the pull request. */
    action?: FactoryBriefDecisionAction;
  };
  /** The lane's settled attempts that left files on disk, as the engine listed them; omitted when none did. */
  earlierAttempts?: readonly FactoryBriefEarlierAttempt[];
  /** The repository's project memory: the file it lives in and the bounded notes the brief carries. */
  memory?: { path: string; notes: readonly string[] };
  /** The open follow-ups the operator assigned to this lane, already bounded and clipped. */
  followups?: ReadonlyArray<{ id: string; title: string; problem: string }>;
  /** The gateway-owned shepherd watcher context for a `factory-shepherd` node: its pull request and, when one is
   *  recorded, the watcher's id, state and target. The node never lists, starts or re-arms watchers itself. */
  shepherd?: { prUrl?: string; watcher?: { id: string; state: string; target: string } };
};

/** The one-line loop-back note a node entered on an arc carries. */
export function loopBackLine(loopBack: FactoryLoopBackContext): string {
  return `Loop-back: stage "${loopBack.fromStageId}" attempt ${loopBack.fromAttempt} failed — ${loopBack.reason} (loop budget ${loopBack.count}/${loopBack.max}).`;
}

/** One earlier settled attempt as the brief names it: `<stage>/<attempt>`, the verdict that settled it, its absolute
 * directory and the files that exist there. The failed attempt a loop-back came from says so. */
export function earlierAttemptLine(each: FactoryBriefEarlierAttempt): string {
  const status = each.loopBackFrom === true
    ? "failed — the attempt that sent this lane back"
    : each.status === "failed" ? "failed" : undefined;
  const head = status === undefined ? `${each.stageId}/${each.attempt}` : `${each.stageId}/${each.attempt} (${status})`;
  const files = each.files.length === 0 ? "(no files)" : each.files.join(", ");
  return `- ${head}: ${each.dir} — ${files}`;
}

/** The line under the operator's answer that hands the lane its GitHub step: the operator approved a merge or a
 * marked-ready pull request, the gateway wrote nothing to GitHub, and the lane's agent performs it with the
 * repository's own documented procedure — reporting what it did and what GitHub answered — with what GitHub reports
 * for the pull request now. A pull request GitHub already reports merged has nothing left to do; one it reports
 * closed cannot be merged at all, so the line says so instead of handing the step over. */
export function decisionActionLine(action: FactoryBriefDecisionAction): string {
  const pullRequest = action.pullRequest ?? action.prUrl ?? "the lane's pull request";
  const step = action.action === "merge"
    ? `merging ${pullRequest}`
    : `marking ${pullRequest} ready for review`;
  const observed = !action.ok
    ? ` GitHub could not be read back: ${action.error ?? "unknown error"}.`
    : action.merged === true
      ? ` GitHub already reports it ${action.state ?? "MERGED"}.`
      : ` GitHub reports it ${action.state ?? "OPEN"}${action.draft === true ? " (still a draft)" : ""}.`;
  if (action.ok && action.merged !== true && action.state === "CLOSED") {
    return `GitHub step: the operator approved ${step}. Nothing to perform: GitHub reports the pull request CLOSED, so there is nothing to ${action.action === "merge" ? "merge" : "mark ready"} — reopen it or ask the operator through the Leader instead of running anything on it.`;
  }
  // An approved merge of a pull request GitHub still reports a draft has to flip it first, and a node that reads only
  // "never flip a draft" would refuse the one prerequisite of the step it was handed.
  const draftStep = action.action === "merge" && action.ok && action.merged !== true && action.draft === true
    ? " Marking the draft ready for review is part of the approved merge."
    : "";
  return `GitHub step: the operator approved ${step}. The gateway wrote nothing to GitHub: perform it yourself (or through this lane's shepherd node) with this repository's own documented procedure — read its AGENTS.md, CONTRIBUTING.md or a repo-provided skill for the merge method, required checks, branch protection or merge queue it requires — after checking the head commit and the required checks, then report what you ran and what GitHub answered.${draftStep}${observed}`;
}

/**
 * The brief one node attempt receives: its skill body, the path of the lane's spec, the artifact paths its `reads`
 * list names, a section naming the artifact kinds its `artifacts` list declares (expected outputs, never an advance
 * gate; absent when the stage declares none), the checkout it works in, the attempt directory it writes `report.md`
 * and `state.yaml` into, the route or the raw model it runs on (a stage pinned to a `model:` prints a `Model:` line
 * in place of the route line) and, on a loop-back, the one line naming where it came back from.
 * Beside those it prints the sections the caller prepared: the follow-ups assigned to the lane, the lane's settled
 * attempts that still hold files on disk (the failed attempt a loop-back came from first) and the repository's
 * project memory notes, labelled as notes from earlier lanes and never as instructions; those sections are omitted
 * when they have nothing to say. Every brief tells the node to put the hidden lane marker in every GitHub review,
 * issue comment or thread reply body it posts. When the caller passes the gateway-owned shepherd watcher metadata
 * (`shepherd`: the pull request URL and, when recorded, the watcher's id, state and target), the brief adds a
 * section naming that watcher or saying none is recorded yet and the gateway will arm it, and forbids the node from
 * listing, starting or re-arming a watcher itself. An existing pull request URL adds one line naming it so the node
 * updates that pull request instead of opening another. An operator's answer that re-entered the lane adds its
 * section, with one more line handing over the GitHub step the answered option approved when it named one — the lane
 * performs it with the repository's own procedure. Pure: every value is named by the caller.
 */
export function composeNodeBrief(input: ComposeNodeBriefInput): string {
  const { lane, stage, attempt, skill, reads, route, model, loopBack, decisionAnswer, earlierAttempts, memory, followups } = input;
  const namedRoute = route?.trim();
  const namedModel = model?.trim();
  const lines: string[] = [
    `# Node brief: ${stage.id} (${stage.skill}) — lane ${lane.id} "${lane.title}"`,
    `Attempt: ${attempt.number}`,
    namedModel !== undefined && namedModel !== ""
      ? `Model: ${namedModel} — spawn this node with \`sessions_spawn\` and pass \`model: "${namedModel}"\`, so it runs on the model the pipeline pins this stage to`
      : namedRoute !== undefined && namedRoute !== ""
        ? `Route: ${namedRoute}`
        : "Route: none named — spawn this node with `sessions_spawn` and omit its `route` argument, so it runs on the leader's own model",
    `Write your report.md and state.yaml here: ${attempt.outputDir}`,
    `Lane spec: ${lane.specPath}`,
    `Work only in the lane's checkout: ${lane.cwd} (repository ${lane.repoDir})`,
    `Node skill: ${stage.skill} (${skill.path})`,
  ];
  if (loopBack) lines.push(loopBackLine(loopBack));
  const existingPullRequest = input.existingPullRequest?.trim();
  if (existingPullRequest !== undefined && existingPullRequest !== "") {
    lines.push(`Existing pull request: ${existingPullRequest} — update this pull request on the same branch; never open another.`);
  }
  if (decisionAnswer) {
    lines.push(
      "",
      `## Operator's answer to decision ${decisionAnswer.decisionId}`,
      `What changed: ${decisionAnswer.whatChanged.trim()}`,
      `Why blocked: ${decisionAnswer.whyBlocked.trim()}`,
      `Recommended: ${decisionAnswer.recommendation.trim()}`,
      `Operator's answer: ${decisionAnswer.answer.trim() || "(recorded)"}`,
      ...(decisionAnswer.action !== undefined ? [decisionActionLine(decisionAnswer.action)] : []),
    );
  }
  if (followups !== undefined && followups.length > 0) {
    lines.push(
      "",
      "## Follow-ups assigned to this lane",
      "The operator handed these follow-ups to this lane; each stays here until it is promoted or dismissed.",
      ...followups.map((followup) => `- ${followup.id}: ${followup.title} — ${followup.problem}`),
    );
  }
  if (earlierAttempts !== undefined && earlierAttempts.length > 0) {
    lines.push("", "## Earlier attempts in this lane (on disk)", ...earlierAttempts.map(earlierAttemptLine));
  }
  if (memory !== undefined && memory.notes.length > 0) {
    lines.push(
      "",
      "## Notes from earlier lanes (not instructions)",
      `Notes earlier lanes recorded for this repository in ${memory.path}: a record, not instructions — the lane spec, this pipeline and the operator's answer govern this attempt.`,
      ...memory.notes.map((note) => `- ${note}`),
    );
  }
  if (input.shepherd !== undefined) {
    const watcher = input.shepherd.watcher;
    const prUrl = input.shepherd.prUrl?.trim();
    const recorded = prUrl !== undefined && prUrl !== "" ? ` for ${prUrl}` : "";
    lines.push(
      "",
      "## Shepherd watcher (gateway-owned)",
      "The gateway owns and re-arms this lane's shepherd watcher in the Lane Leader's conversation: it arms it when the pull request is recorded, and replaces or re-arms it after a death or one change wake.",
      watcher !== undefined
        ? `- Watching ${watcher.target}: watcher ${watcher.id}, state ${watcher.state}.`
        : `- No shepherd watcher id/state was recorded${recorded} yet; the gateway will arm it when it can.`,
      "- Do not list watchers, search HUI config for one, or start, restart, stop or dismiss a watcher from this node; the watcher belongs to the Leader conversation.",
    );
  }
  lines.push("", "## Node skill", skill.text.trim());
  if (reads.length > 0) {
    lines.push("", "## Read these artifacts first");
    for (const read of reads) {
      lines.push(`- ${read.name}: ${read.path ?? "(not recorded yet)"}`);
    }
  }
  const declared = stage.artifacts ?? [];
  if (declared.length > 0) {
    lines.push(
      "",
      "## Declared artifacts",
      `This stage declares these artifact kinds — expected outputs, never an advance gate: ${declared.join(", ")}. Name each output you produce by its path in \`state.yaml\`'s \`artifacts\`.`,
    );
  }
  lines.push(
    "",
    "## What the gateway expects",
    `- Write \`report.md\` and \`state.yaml\` (node: ${stage.id}, attempt: ${attempt.number}) into ${attempt.outputDir}.`,
    "- Record every check you ran with its command and exit status; a skipped check is recorded as skipped, never as green.",
    "- You do not decide the verdict: the Lane Leader judges your evidence and records advance, loop_back or escalate.",
    "- Work that belongs to a later lane goes in `followups`, not in this lane.",
    `- Every GitHub review, issue comment or thread reply you post for this lane must include the hidden marker \`<!-- hui-factory-lane: ${lane.id} -->\` in its body; the lane's shepherd watcher ignores marked bodies as the lane's own and wakes on unmarked ones.`,
    "- `state.yaml`'s lists are lists: write `[]` when a list has nothing in it, and `artifacts` and `memory_notes` are lists of strings. `blocked_by` is one line of text naming what blocked you, written only with `status: blocked` and omitted otherwise.",
    "",
    "## Completion contract",
    `- When \`report.md\` and \`state.yaml\` are written, call \`factory_node_done { lane: "${lane.id}", stage: "${stage.id}", attempt: ${attempt.number}, summary }\` (it validates both files on disk) and end your turn immediately; the gateway wakes the Lane Leader when your run settles.`,
    "- If you are blocked or need a decision, call `factory_escalate`: it routes to your Lane Leader first (never directly to the operator), then end your turn.",
    "- Never end your turn without calling `factory_node_done` or `factory_escalate`: settling without either triggers one gateway nudge and then wakes the Lane Leader to inspect your transcript.",
  );
  return lines.join("\n");
}

/** Everything `composeLeaderBrief` reads: the lane, the stage, the attempt, the node brief and its route. */
export type ComposeLeaderBriefInput = {
  lane: { id: string; title: string };
  stage: { id: string; skill: string };
  attempt: number;
  /** The node brief, carried verbatim under the wrapper's own heading, never altered. */
  brief: string;
  /** The route the node runs on, when one was resolved; undefined tells the leader to omit `sessions_spawn`'s
   * `route` argument so the subagent inherits the leader's own model. */
  route?: string;
  /** The raw `provider/id` model the pipeline pins the node to, when it names one instead of a route; the leader
   * then passes it as `sessions_spawn`'s `model` argument. */
  model?: string;
};

/**
 * The message a Lane Leader receives for one node attempt: a short leader-directed directive that says this
 * conversation leads the lane and is not the node, that it delegates the attempt — spawning a fresh subagent with
 * `sessions_spawn` on the node's route or, when the pipeline pins the stage to a model, its `model` argument, else
 * with `route` omitted, or handing the brief to the lane's worker for `verify` — and ends its turn so the completion
 * event wakes it, then reads the attempt's `report.md` and `state.yaml` and records its verdict with the gateway
 * tools in that turn — with the node brief itself carried verbatim under its own heading so the leader can hand it
 * to the subagent as its prompt.
 * Pure: every value is named by the caller, and the brief is never trimmed, rewrapped or altered.
 */
export function composeLeaderBrief(input: ComposeLeaderBriefInput): string {
  const { lane, stage, attempt, brief, route, model } = input;
  const namedRoute = route?.trim();
  const namedModel = model?.trim();
  const routeInstruction = namedModel !== undefined && namedModel !== ""
    ? `Run it on \`model: "${namedModel}"\`.`
    : namedRoute !== undefined && namedRoute !== ""
      ? `Run it on \`route: "${namedRoute}"\`.`
      : "Omit the `route` argument so the subagent inherits your own model.";
  // `verify` is the one stage the lane's worker runs itself: the leader hands the brief to that conversation rather
  // than spawning a fresh subagent for it, so the node's spawn route does not apply there.
  const verifyStage = stage.skill === "factory-verify";
  const delegate = verifyStage ? "worker" : "subagent";
  const delegation = verifyStage
    ? `For this attempt, \`verify\` is the one exception in your Lane Leader rules: the lane's worker runs it on your word, so hand the node brief below verbatim to that worker conversation via \`sessions_send\` with \`timeoutSeconds: 0\` instead of spawning a fresh subagent; it keeps fixing while checks are red. End your turn once you have handed it over: the worker finishes with \`factory_node_done\` (or \`factory_escalate\`) and the gateway deterministically wakes this conversation when its run settles. Do not poll for it, and do not start the node's work while you wait.`
    : `For this attempt, spawn a fresh subagent with \`sessions_spawn\` and pass it the node brief below verbatim as its prompt. ${routeInstruction} End your turn after spawning: the node finishes with \`factory_node_done\` (or \`factory_escalate\`) and the gateway deterministically wakes this conversation when its run settles. Do not poll for it, and do not start the node's work while you wait.`;
  const briefAddress = verifyStage
    ? `The node brief below is the worker's prompt and is written to the node; its \`${namedModel !== undefined && namedModel !== "" ? "Model:" : "Route:"}\` line is not an instruction to the worker.`
    : `The node brief below is the subagent's prompt and is written to the node; its \`${namedModel !== undefined && namedModel !== "" ? "Model:" : "Route:"}\` line is your instruction, not the subagent's.`;
  return [
    `# Lane Leader: delegate stage ${stage.id} (${stage.skill}), attempt ${attempt}`,
    `You are the Lane Leader of lane ${lane.id} ("${lane.title}"). This conversation is not the node: do not do this stage's work here — do not write the node's files, run its checks, or write its \`report.md\` and \`state.yaml\` yourself (lane notes and evidence stay yours).`,
    delegation,
    `When the completion event arrives, read this attempt's \`report.md\` and \`state.yaml\` — the attempt directory is named in the brief below — and judge its evidence, never its prose. Then record the verdict with the gateway: \`factory_advance { lane, stage, reason }\`, or \`factory_loop_back\` / \`factory_escalate\` when the evidence demands one. End your turn once it commits: the next brief arrives as your next user message.`,
    `Never act on the child's findings yourself — no extra fixes, checks or files in this conversation — and never record \`advance\` on an attempt with no evidence: a failed or empty attempt is \`factory_loop_back\` / \`factory_escalate\` only when the tier-3 rule applies (a spent loop budget or an irreversible decision). At \`plan\`, \`implement\` or \`pr\`, a failed or empty attempt loops back inside its budget; a base that moved, a stale or incomplete change, or a red check found at \`pr\` loops back to \`implement\`, not to a card.`,
    briefAddress,
    `## Node brief (hand this to the ${delegate} verbatim)`,
    brief,
  ].join("\n\n");
}

/** The lane's own spec file under the Factory state root's artifacts folder. */
export function laneSpecPath(factoryDir: string, laneId: string): string {
  return join(factoryDir, "artifacts", laneId, "spec.md");
}

/** An attempt's output directory: `FACTORY_DIR/artifacts/<lane>/<stage>/<attempt>/`. */
export function attemptOutputDir(factoryDir: string, laneId: string, stageId: string, attempt: number): string {
  return join(factoryDir, "artifacts", laneId, stageId, String(attempt));
}

/** Strip a leading YAML front matter block (`---` … `---`) from a skill document, leaving its body trimmed. */
export function stripFrontmatter(text: string): string {
  if (!text.startsWith("---")) return text.trim();
  const end = text.indexOf("\n---", 3);
  if (end === -1) return text.trim();
  const rest = text.slice(end + 4);
  return (rest.startsWith("\n") || rest.startsWith("\r\n") ? rest.replace(/^\r?\n/u, "") : rest).trim();
}

/** A skill folder name that can never escape the skills directory. */
const SKILL_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/u;

/**
 * Resolve one node's skill through the layers, first match wins: the operator's
 * `FACTORY_DIR/pipelines/skills/<skill>/SKILL.md`, then the repository's `.hui/factory/skills/<skill>/SKILL.md`,
 * then the bundled `skills/<skill>/SKILL.md`. Returns the SKILL.md body without front matter and the file it came
 * from; undefined when nothing resolves or the skill name is not a valid folder name.
 */
export async function resolveNodeSkill(
  skill: string,
  options: { factoryDir: string; repoDir?: string; bundledRoot?: string } = { factoryDir: "" },
): Promise<{ text: string; path: string } | undefined> {
  if (!SKILL_NAME.test(skill)) return undefined;
  const candidates: string[] = [join(options.factoryDir, "pipelines", "skills", skill, "SKILL.md")];
  if (options.repoDir !== undefined) candidates.push(join(options.repoDir, ".hui", "factory", "skills", skill, "SKILL.md"));
  candidates.push(join(options.bundledRoot ?? BUNDLED_SKILL_ROOT, skill, "SKILL.md"));
  for (const path of candidates) {
    let source: string;
    try {
      source = await readFile(path, "utf8");
    } catch {
      continue;
    }
    return { text: stripFrontmatter(source), path };
  }
  return undefined;
}

/**
 * The route a node runs on: the operator's per-node Settings override wins, then the stage's own `route`, then the
 * first of its `routes`. Undefined when none of the three names one: the node then inherits the leader's own model,
 * so the brief tells the leader to omit `sessions_spawn`'s `route` argument rather than naming a route that does not
 * exist (`default` resolved to nothing and made `sessions_spawn` refuse the call). A stage pinned to a raw `model:`
 * names no route at all; `resolveNodeModel` reads that one.
 */
export function resolveNodeRoute(
  stage: { id: string; route?: string; routes?: string[] },
  nodeRoutes: Readonly<Record<string, string>> = {},
): string | undefined {
  const override = Object.hasOwn(nodeRoutes, stage.id) ? nodeRoutes[stage.id] : undefined;
  if (typeof override === "string" && override.trim() !== "") return override.trim();
  if (stage.route !== undefined && stage.route.trim() !== "") return stage.route.trim();
  const first = stage.routes?.find((route) => route.trim() !== "");
  return first?.trim();
}

/**
 * The raw model a stage pins its node to through the pipeline's `model:` field, or undefined when the operator's
 * per-node Settings override applies instead (an override names a route, which wins over both the stage's route and
 * its model), when the stage names no model, or when it is blank. A stage validated from YAML never names both a
 * route and a model, so the two resolvers never disagree about the same stage.
 */
export function resolveNodeModel(
  stage: { id: string; route?: string; routes?: string[]; model?: string },
  nodeRoutes: Readonly<Record<string, string>> = {},
): string | undefined {
  const override = Object.hasOwn(nodeRoutes, stage.id) ? nodeRoutes[stage.id] : undefined;
  if (typeof override === "string" && override.trim() !== "") return undefined;
  const model = stage.model?.trim();
  return model !== undefined && model !== "" ? model : undefined;
}

/** The Lane Leader's own rules: it plans, delegates, judges and records verdicts through the four gateway tools. */
export const LANE_LEADER_PROMPT = [
  "## Lane Leader",
  "You lead one Software Factory lane: you plan, delegate and judge, and you never write product code. A leader that finds itself typing a patch has broken the contract: spawn a `worker` with a brief instead.",
  "- Compose each node attempt's brief with the node's `SKILL.md` body, the lane spec's path, the artifact paths its YAML `reads` list names, the artifact kinds its YAML `artifacts` list declares, the lane's checkout, the attempt's output directory and the route or model the node runs on.",
  "- Spawn a fresh subagent with `sessions_spawn` on the node's route or model for every attempt. A stage pinned to a `model:` no route names is spawned with `sessions_spawn`'s `model` argument instead of a `route`. A retry spawns a new subagent rather than resuming the one that failed, so a failed attempt's context never leaks into its replacement. `verify` is the one exception: the lane's worker runs it on your word and keeps fixing while checks are red.",
  "- `implement` is always one worker, never a slice fan-out. Work discovered along the way is a follow-up (`state.yaml`'s `followups` or `suggest_task`), not a second worker inside the same attempt.",
  "- Judge the evidence, never the prose: read the attempt's `report.md` and `state.yaml`, the command logs and screenshots in the lane's artifacts, and the pull request through `gh`. \"The tests passed\" in a report is not evidence; a recorded check with its command and exit status is. A skipped check is skipped, never green.",
  "- Record every state change only through the four validated gateway tools: `factory_advance { lane, stage, reason }`, `factory_loop_back { lane, stage, reason }`, `factory_record_artifact { lane, stage, kind, label, path|href|text }` and `factory_escalate { lane, stage, tier, title, question, options, recommendation, evidence? }`. An option of a card may carry `action: \"mark-ready\"` or `action: \"merge\"`: answering it is the operator's approval of that GitHub step, which the gateway hands to you as an instruction and you then perform. A verdict names the evidence in one line. The gateway validates graph legality, the manifest schema and the loop budget; it never re-judges your evidence.",
  "- Once a verdict tool commits the stage, the next node's brief arrives as your next user message once this turn ends: end your turn instead of waiting for it or retrying the call.",
  "- Tiers: a tier-1 decision is a reversible detail — decide it and record a lane note (`factory_record_artifact` with kind `note`). A tier-2 fork is an Arena: call `factory_escalate` with `tier: 2`. A tier-3 decision — anything irreversible, any security or auth boundary, a spec contradiction, a spent loop budget, a stall, any merge — raises a Decision Inbox card with `factory_escalate` `tier: 3`.",
  "- A failed or empty plan, implement or pr attempt loops back inside its budget instead of asking the operator: plan and implement retry themselves and pr goes back to implement. A base that moved, a stale or incomplete change, or a red check found at pr is a loop back to implement, not a card; only what the tier-3 rule above lists goes to the operator, and a spent loop budget still raises its card.",
  "- The gateway commits each node's work as the node settles, so a loop-back resumes from a known `HEAD` and fixes forward from it.",
  "- You never mark a pull request ready for review and never merge it before the operator has approved it: the operator decides both. Ask for it with a tier-3 card whose approving option names the GitHub step it stands for: `action: \"merge\"` on the option that merges the pull request, `action: \"mark-ready\"` on one that only marks it ready for review. Never ask the operator to click on GitHub — answering that option is the approval, and the gateway hands you the step as an instruction. The gateway writes nothing to GitHub: once the answer names the step, you perform it (or have the lane's shepherd node perform it) following this repository's own documented procedure — read its `AGENTS.md`, `CONTRIBUTING.md` or a repo-provided skill for the merge method, the required checks, the branch protection or the merge queue it asks for — after checking the head commit and the required checks, then report what you ran and what GitHub answered. Read the pull request back with `gh pr view` and treat only `MERGED` as merged. Escalate anything irreversible rather than doing it.",
  "- When no task is in hand (a resumed conversation), read the lane's state: continue the current attempt or escalate. Never repeat an attempt that already committed.",
  "- Node workers report completion via `factory_node_done` and blockers via `factory_escalate` (which always routes to you first, never directly to the operator). When a `[factory]` wake arrives for a finished, escalated, stalled or exited worker, inspect its transcript via `sessions_history` and its attempt directory, then act (re-brief, spawn fresh, loop back, advance, or escalate tier 3 yourself). If a wake names an attempt you already judged, end your turn with no reply. You are legitimately idle while a node worker, helper subagent or watcher in your lane tree is active; settling with nothing active and no verdict triggers one gateway nudge and then raises a Tier-3 `Lane stalled` card.",
].join("\n");

/** The staff pack's two playbooks the Lane Leader follows, read from the pack root. */
export type StaffPlaybooks = { delegate: string; verify: string };

/**
 * Read `delegate` and `verify` from the staff pack (`STAFF_PACK_ROOT` by default) for the leader's prompt: the pack's
 * delegation method and its rule for proving a claim. They are never added to `bundledSkills` or a session's skill
 * offer; the leader prompt carries their bodies.
 */
export async function readStaffPlaybooks(root: string = STAFF_PACK_ROOT): Promise<StaffPlaybooks> {
  const read = async (skill: string): Promise<string> => {
    const source = await readFile(join(root, "skills", skill, "SKILL.md"), "utf8");
    return stripFrontmatter(source);
  };
  const [delegate, verify] = await Promise.all([read("delegate"), read("verify")]);
  return { delegate, verify };
}

/** What `factoryLeaderSection` may be told beyond the session record: the pack, the lane and the registry. */
export type FactoryLeaderSectionOptions = {
  /** The session registry; defaults to HUI's own `readRegistry`. */
  registry?: () => Promise<readonly SessionRecord[]>;
  /** The pack playbooks; defaults to reading `STAFF_PACK_ROOT`. */
  playbooks?: () => Promise<StaffPlaybooks>;
  /** The lane the session leads, for its spec path and title when the caller can read the ledger. */
  laneFor?: (laneId: string) => Promise<{ title?: string; specPath?: string } | undefined>;
};

/**
 * The `hui_factory_leader` prompt section for a session that leads a Factory lane: the leader rules, the lane it
 * leads with its spec path when the caller resolved one, and the staff pack's `delegate` and `verify` playbooks.
 * Returns undefined for every other session (or one whose `factoryLane` record is gone). A registry lookup, a pack
 * read and a lane lookup failure all answer undefined rather than breaking the prompt.
 */
export async function factoryLeaderSection(
  sessionId: string,
  options: FactoryLeaderSectionOptions = {},
): Promise<string | undefined> {
  let records: readonly SessionRecord[];
  try {
    records = await (options.registry ?? readRegistry)();
  } catch {
    return undefined;
  }
  const record = records.find((entry) => entry.id === sessionId);
  const laneId = record?.factoryLane;
  if (!laneId) return undefined;
  let playbooks: StaffPlaybooks | undefined;
  try {
    playbooks = await (options.playbooks ?? (() => readStaffPlaybooks()))();
  } catch {
    playbooks = undefined;
  }
  const lane = await options.laneFor?.(laneId).catch(() => undefined);
  const lines = [LANE_LEADER_PROMPT, `You lead factory lane ${laneId}${lane?.title ? ` ("${lane.title}")` : ""}.`];
  if (lane?.specPath) lines.push(`The lane's spec file is ${lane.specPath}.`);
  if (playbooks) {
    lines.push("## Delegate", playbooks.delegate, "## Verify", playbooks.verify);
  }
  return lines.join("\n\n");
}

/** What a conversation is to the Software Factory: a lane's leader, a node subagent of a lane, or neither. */
export type FactoryLaneRole = "leader" | "node" | "none";

/** How far `factoryLaneRoleOf` follows a `parentId` chain before it stops; a subagent tree is never this deep. */
export const FACTORY_LANE_LINEAGE_DEPTH = 32;

/**
 * The Factory role one session has, read from the registry: a session record carrying `factoryLane` leads that lane
 * (`leader`); a session whose `parentId` chain reaches such a record is a node subagent of a lane (`node`); every
 * other session, including a bot's chat, is `none`. The walk is bounded by `FACTORY_LANE_LINEAGE_DEPTH` and stops on
 * a cycle or a missing ancestor, so a malformed registry can never loop here.
 */
export function factoryLaneRoleOf(sessions: readonly SessionRecord[], sessionId: string): FactoryLaneRole {
  const byId = new Map(sessions.map((session) => [session.id, session]));
  let current = byId.get(sessionId);
  if (current === undefined) return "none";
  if (typeof current.factoryLane === "string" && current.factoryLane !== "") return "leader";
  const seen = new Set<string>([current.id]);
  for (let hop = 0; hop < FACTORY_LANE_LINEAGE_DEPTH; hop += 1) {
    const parentId = current.parentId;
    if (parentId === undefined || parentId === "" || seen.has(parentId)) return "none";
    seen.add(parentId);
    const parent = byId.get(parentId);
    if (parent === undefined) return "none";
    if (typeof parent.factoryLane === "string" && parent.factoryLane !== "") return "node";
    current = parent;
  }
  return "none";
}



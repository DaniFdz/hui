/** The Lane Leader's prompt, its staff-pack playbooks, layered node-skill resolution and the pure brief composers. */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, test } from "vitest";
import {
  FACTORY_LANE_LINEAGE_DEPTH,
  FACTORY_TOOL_REFUSAL_CODES,
  FactoryToolRefusal,
  LANE_LEADER_PROMPT,
  attemptOutputDir,
  composeLeaderBrief,
  composeNodeBrief,
  factoryLaneRoleOf,
  factoryLeaderSection,
  laneSpecPath,
  loopBackLine,
  readStaffPlaybooks,
  resolveNodeModel,
  resolveNodeRoute,
  resolveNodeSkill,
  stripFrontmatter,
} from "./leader.ts";
import type { SessionRecord } from "../sessions/sessions.ts";
import type { FactoryBriefDecisionAction } from "./leader.ts";

const root = await mkdtemp(join(tmpdir(), "hui-factory-leader-"));
afterAll(() => rm(root, { recursive: true, force: true }));

const record = (id: string, extra: Partial<SessionRecord> = {}): SessionRecord => ({
  id,
  title: id,
  group: "default",
  cwd: "/repo",
  tool: "pi",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  ...extra,
});

test("the leader prompt states the delegation playbook, the four tools, the tiers and that it never writes or merges", () => {
  assert.match(LANE_LEADER_PROMPT, /never write product code/u);
  assert.match(LANE_LEADER_PROMPT, /sessions_spawn/u);
  assert.match(LANE_LEADER_PROMPT, /fresh subagent/u);
  assert.match(LANE_LEADER_PROMPT, /`verify` is the one exception/u);
  assert.match(LANE_LEADER_PROMPT, /one worker, never a slice fan-out/u);
  for (const tool of ["factory_advance", "factory_loop_back", "factory_record_artifact", "factory_escalate"]) {
    assert.match(LANE_LEADER_PROMPT, new RegExp(tool, "u"));
  }
  assert.match(LANE_LEADER_PROMPT, /tier-1/u);
  assert.match(LANE_LEADER_PROMPT, /tier-2/u);
  assert.match(LANE_LEADER_PROMPT, /tier-3/u);
  assert.match(LANE_LEADER_PROMPT, /plan and implement retry themselves and pr goes back to implement/u);
  assert.match(LANE_LEADER_PROMPT, /A base that moved, a stale or incomplete change, or a red check found at pr is a loop back to implement, not a card/u);
  assert.match(LANE_LEADER_PROMPT, /a spent loop budget still raises its card/u);
  assert.match(LANE_LEADER_PROMPT, /never merge/u);
  // A leader that just committed a verdict is told its next brief arrives as its next user message.
  assert.match(LANE_LEADER_PROMPT, /the route or model the node runs on/u);
  assert.match(LANE_LEADER_PROMPT, /on the node's route or model/u);
  assert.match(LANE_LEADER_PROMPT, /`sessions_spawn`'s `model` argument/u);
  assert.match(LANE_LEADER_PROMPT, /next node's brief arrives as your next user message/u);
  assert.match(LANE_LEADER_PROMPT, /end your turn/u);
});

test("the refusal vocabulary includes the published codes and the typed refusal carries its code", () => {
  assert.deepEqual([...FACTORY_TOOL_REFUSAL_CODES], [
    "unknown_lane", "wrong_caller", "stale_stage", "invalid_manifest", "verdict_not_allowed", "budget_spent",
    "artifact_outside_checkout", "tier_not_allowed", "missing_evidence", "evidence_outside_attempt", "already_terminal",
  ]);
  const refusal = new FactoryToolRefusal("stale_stage", "Stage is not current.");
  assert.equal(refusal.code, "stale_stage");
  assert.equal(refusal.message, "Stage is not current.");
  assert.equal(refusal.name, "FactoryToolRefusal");
});

test("the staff pack's delegate and verify playbooks are read from its root without front matter", async () => {
  const packRoot = join(root, "pack");
  await mkdir(join(packRoot, "skills", "delegate"), { recursive: true });
  await mkdir(join(packRoot, "skills", "verify"), { recursive: true });
  await writeFile(join(packRoot, "skills", "delegate", "SKILL.md"), "---\nname: delegate\n---\n\n# Delegate\n\nWrite the brief.\n", "utf8");
  await writeFile(join(packRoot, "skills", "verify", "SKILL.md"), "---\nname: verify\n---\n\n# Verify\n\nProve the claim.\n", "utf8");
  const playbooks = await readStaffPlaybooks(packRoot);
  assert.equal(playbooks.delegate, "# Delegate\n\nWrite the brief.");
  assert.equal(playbooks.verify, "# Verify\n\nProve the claim.");
  assert.equal(stripFrontmatter("no front matter\n"), "no front matter");
});

test("the real staff pack ships the delegate and verify playbooks", async () => {
  const playbooks = await readStaffPlaybooks();
  assert.match(playbooks.delegate, /## The brief/u);
  assert.ok(playbooks.verify.length > 0);
});

test("factoryLeaderSection answers the leader prompt for a session that leads a lane, and undefined otherwise", async () => {
  const records = [record("leader-1", { factoryLane: "lane-7" }), record("ordinary")];
  const playbooks = { delegate: "DELEGATE BODY", verify: "VERIFY BODY" };
  const section = await factoryLeaderSection("leader-1", {
    registry: async () => records,
    playbooks: async () => playbooks,
    laneFor: async (laneId) => (laneId === "lane-7" ? { title: "Fix the form", specPath: "/factory/artifacts/lane-7/spec.md" } : undefined),
  });
  assert.ok(section);
  assert.match(section!, /lane-7/u);
  assert.match(section!, /Fix the form/u);
  assert.match(section!, /\/factory\/artifacts\/lane-7\/spec\.md/u);
  assert.match(section!, /DELEGATE BODY/u);
  assert.match(section!, /VERIFY BODY/u);
  assert.match(section!, /never write product code/u);

  // Without the caller resolving the lane, the section still names the lane it leads.
  const bare = await factoryLeaderSection("leader-1", { registry: async () => records, playbooks: async () => playbooks });
  assert.match(bare!, /lane-7/u);
  assert.equal(bare!.includes("spec file"), false);

  assert.equal(await factoryLeaderSection("ordinary", { registry: async () => records }), undefined);
  assert.equal(await factoryLeaderSection("missing", { registry: async () => records }), undefined);

  // A pack that cannot be read leaves the leader rules in place instead of failing the prompt.
  const noPack = await factoryLeaderSection("leader-1", {
    registry: async () => records,
    playbooks: async () => { throw new Error("pack missing"); },
  });
  assert.match(noPack!, /Lane Leader/u);
  assert.equal(noPack!.includes("## Delegate"), false);

  assert.equal(await factoryLeaderSection("leader-1", { registry: async () => { throw new Error("bad registry"); } }), undefined);
});

test("node skills layer operator, then repository, then bundled, and strip front matter", async () => {
  const factoryDir = join(root, "skills-factory");
  const repoDir = join(root, "skills-repo");
  const bundled = join(root, "skills-bundled");
  await mkdir(join(factoryDir, "pipelines", "skills", "factory-plan"), { recursive: true });
  await mkdir(join(factoryDir, "pipelines", "skills", "shared"), { recursive: true });
  await mkdir(join(repoDir, ".hui", "factory", "skills", "factory-plan"), { recursive: true });
  await mkdir(join(repoDir, ".hui", "factory", "skills", "shared"), { recursive: true });
  await mkdir(join(bundled, "factory-plan"), { recursive: true });
  await mkdir(join(bundled, "factory-review"), { recursive: true });
  await writeFile(join(factoryDir, "pipelines", "skills", "factory-plan", "SKILL.md"), "---\nname: factory-plan\n---\nOPERATOR PLAN\n", "utf8");
  await writeFile(join(repoDir, ".hui", "factory", "skills", "factory-plan", "SKILL.md"), "REPO PLAN\n", "utf8");
  await writeFile(join(bundled, "factory-plan", "SKILL.md"), "BUNDLED PLAN\n", "utf8");
  await writeFile(join(repoDir, ".hui", "factory", "skills", "shared", "SKILL.md"), "REPO SHARED\n", "utf8");
  await writeFile(join(bundled, "factory-review", "SKILL.md"), "---\nname: factory-review\n---\nBUNDLED REVIEW\n", "utf8");

  const operator = await resolveNodeSkill("factory-plan", { factoryDir, repoDir, bundledRoot: bundled });
  assert.deepEqual(operator, { text: "OPERATOR PLAN", path: join(factoryDir, "pipelines", "skills", "factory-plan", "SKILL.md") });

  const repo = await resolveNodeSkill("shared", { factoryDir, repoDir, bundledRoot: bundled });
  assert.deepEqual(repo, { text: "REPO SHARED", path: join(repoDir, ".hui", "factory", "skills", "shared", "SKILL.md") });

  const bundledFound = await resolveNodeSkill("factory-review", { factoryDir, repoDir, bundledRoot: bundled });
  assert.deepEqual(bundledFound, { text: "BUNDLED REVIEW", path: join(bundled, "factory-review", "SKILL.md") });

  assert.equal(await resolveNodeSkill("absent", { factoryDir, repoDir, bundledRoot: bundled }), undefined);
  assert.equal(await resolveNodeSkill("../escape", { factoryDir, repoDir, bundledRoot: bundled }), undefined);
});

test("the node route takes the operator's per-node override, then the stage's route, then its first routes entry, else nothing", () => {
  assert.equal(resolveNodeRoute({ id: "verify", route: "verifier" }, { verify: "reviewer" }), "reviewer");
  assert.equal(resolveNodeRoute({ id: "verify", route: "verifier" }, { other: "reviewer" }), "verifier");
  assert.equal(resolveNodeRoute({ id: "calc", routes: ["planner", "worker"] }, {}), "planner");
  assert.equal(resolveNodeRoute({ id: "calc" }, {}), undefined, "a stage that names no route resolves to nothing, never a made-up default");
  assert.equal(resolveNodeRoute({ id: "calc", route: "  " }, {}), undefined, "a blank route names nothing either");
  // An override that names a route still wins over a stage that names none.
  assert.equal(resolveNodeRoute({ id: "calc" }, { calc: "worker" }), "worker");
  // Only an own override counts: a node id that names a prototype property gets no override.
  assert.equal(resolveNodeRoute({ id: "toString", route: "worker" }, {}), "worker");
});

test("the node model is the stage's pinned `model:`, unless the operator's per-node override applies", () => {
  assert.equal(resolveNodeModel({ id: "verify", model: "p/m" }, {}), "p/m", "a pinned model names the node's model");
  assert.equal(resolveNodeModel({ id: "verify", model: "p/m" }, { verify: "reviewer" }), undefined, "an override names a route, which wins over the pinned model");
  assert.equal(resolveNodeModel({ id: "verify", model: "p/m" }, { other: "reviewer" }), "p/m", "only an override of this node wins");
  assert.equal(resolveNodeModel({ id: "verify", route: "verifier" }, {}), undefined, "a route-only stage pins no model");
  assert.equal(resolveNodeModel({ id: "verify", model: "  " }, {}), undefined, "a blank model names nothing");
  assert.equal(resolveNodeModel({ id: "toString", model: "p/m" }, {}), "p/m", "an inherited prototype key is no override");
});

test("composeNodeBrief prints a `Model:` line in place of the route line when the stage pins a model", () => {
  const brief = composeNodeBrief({
    lane: { id: "lane-1", title: "Fix the form", repoDir: "/repo", cwd: "/worktrees/lane-1", specPath: "/spec.md" },
    stage: { id: "implement", skill: "factory-implement", model: "p/m" },
    attempt: { number: 1, outputDir: attemptOutputDir("/factory", "lane-1", "implement", 1) },
    skill: { text: "Body.", path: "/skill.md" },
    reads: [],
    model: "p/m",
  });
  assert.match(brief, /^Model: p\/m — spawn this node with `sessions_spawn` and pass `model: "p\/m"`/mu);
  assert.equal(brief.includes("Route:"), false, "a model-pinned brief carries no route line at all");
});

test("composeNodeBrief carries the skill body, spec path, reads, checkout, attempt dir, route and an optional loop-back line", () => {
  const outputDir = attemptOutputDir("/factory", "lane-1", "implement", 2);
  assert.equal(outputDir, "/factory/artifacts/lane-1/implement/2");
  assert.equal(laneSpecPath("/factory", "lane-1"), "/factory/artifacts/lane-1/spec.md");
  const brief = composeNodeBrief({
    lane: { id: "lane-1", title: "Fix the form", repoDir: "/repo", cwd: "/worktrees/lane-1", specPath: "/factory/artifacts/lane-1/spec.md" },
    stage: { id: "implement", skill: "factory-implement", route: "worker", reads: ["spec"] },
    attempt: { number: 2, outputDir },
    skill: { text: "Implement the change.", path: "/skills/factory-implement/SKILL.md" },
    reads: [{ name: "spec", path: "/factory/artifacts/lane-1/plan/1/plan.md" }],
    route: "worker",
  });
  assert.match(brief, /Node brief: implement \(factory-implement\) — lane lane-1 "Fix the form"/u);
  assert.match(brief, /Attempt: 2/u);
  assert.match(brief, /Route: worker/u);
  assert.match(brief, /Write your report\.md and state\.yaml here: \/factory\/artifacts\/lane-1\/implement\/2/u);
  assert.match(brief, /Lane spec: \/factory\/artifacts\/lane-1\/spec\.md/u);
  assert.match(brief, /\/worktrees\/lane-1 \(repository \/repo\)/u);
  assert.match(brief, /## Node skill\nImplement the change\./u);
  assert.match(brief, /- spec: \/factory\/artifacts\/lane-1\/plan\/1\/plan\.md/u);
  assert.match(brief, /write `\[\]` when a list has nothing in it/u);
  assert.match(brief, /`blocked_by` is one line of text naming what blocked you, written only with `status: blocked`/u);
  assert.equal(brief.includes("Loop-back:"), false);

  const looped = composeNodeBrief({
    lane: { id: "lane-1", title: "Fix the form", repoDir: "/repo", cwd: "/worktrees/lane-1", specPath: "/spec.md" },
    stage: { id: "implement", skill: "factory-implement", reads: ["spec", "diff"] },
    attempt: { number: 3, outputDir },
    skill: { text: "Body.", path: "/skill.md" },
    reads: [{ name: "spec" }, { name: "diff", path: "/wt/change.diff" }],
    route: "worker",
    loopBack: { fromStageId: "verify", fromAttempt: 2, reason: "Check test failed: login.test.ts", count: 1, max: 2 },
  });
  const line = loopBackLine({ fromStageId: "verify", fromAttempt: 2, reason: "Check test failed: login.test.ts", count: 1, max: 2 });
  assert.match(line, /Looped back|Loop-back/u);
  assert.ok(looped.includes(line));
  assert.match(looped, /verify/u);
  assert.match(looped, /login\.test\.ts/u);
  assert.match(looped, /1\/2/u);
  assert.match(looped, /- spec: \(not recorded yet\)/u);
  assert.match(looped, /- diff: \/wt\/change\.diff/u);
});

test("composeNodeBrief names the settled attempts on disk, the loop-back's failed attempt first, and omits the section when there are none", () => {
  const base = {
    lane: { id: "lane-1", title: "Fix the form", repoDir: "/repo", cwd: "/worktrees/lane-1", specPath: "/factory/artifacts/lane-1/spec.md" },
    stage: { id: "implement", skill: "factory-implement", route: "worker" },
    attempt: { number: 2, outputDir: attemptOutputDir("/factory", "lane-1", "implement", 2) },
    skill: { text: "Implement the change.", path: "/skills/factory-implement/SKILL.md" },
    reads: [],
    route: "worker",
  };
  const plain = composeNodeBrief({ ...base });
  assert.equal(plain.includes("## Earlier attempts in this lane (on disk)"), false, "no settled attempt on disk, no section");
  assert.equal(plain.includes("Earlier attempts"), false);
  const brief = composeNodeBrief({
    ...base,
    loopBack: { fromStageId: "verify", fromAttempt: 1, reason: "login.test.ts failed: expected 200", count: 1, max: 2 },
    earlierAttempts: [
      { stageId: "verify", attempt: 1, status: "failed", dir: "/factory/artifacts/lane-1/verify/1", files: ["report.md", "state.yaml"], loopBackFrom: true },
      { stageId: "plan", attempt: 1, status: "passed", dir: "/factory/artifacts/lane-1/plan/1", files: ["plan.md", "report.md", "state.yaml"] },
    ],
  });
  const lines = brief.split("\n");
  const at = lines.indexOf("## Earlier attempts in this lane (on disk)");
  assert.ok(at >= 0, "the brief carries the earlier-attempts section");
  assert.equal(
    lines[at + 1],
    "- verify/1 (failed — the attempt that sent this lane back): /factory/artifacts/lane-1/verify/1 — report.md, state.yaml",
  );
  assert.equal(lines[at + 2], "- plan/1: /factory/artifacts/lane-1/plan/1 — plan.md, report.md, state.yaml");
  const loopLine = lines.find((line) => line.startsWith("Loop-back:"))!;
  assert.match(loopLine, /stage "verify" attempt 1 failed/u);
  assert.equal(
    loopLine.includes("/factory/artifacts/lane-1/verify/1"),
    false,
    "the earlier-attempts section, not the loop-back line, names the failed attempt's directory",
  );
  assert.ok(brief.indexOf("## Node skill") > at, "the earlier-attempts section comes before the node skill body");
});

test("composeNodeBrief names an existing pull request so a second pass updates it instead of opening another", () => {
  const outputDir = attemptOutputDir("/factory", "lane-1", "pr", 2);
  const brief = (existingPullRequest?: string): string => composeNodeBrief({
    lane: { id: "lane-1", title: "Fix the form", repoDir: "/repo", cwd: "/worktrees/lane-1", specPath: "/spec.md" },
    stage: { id: "pr", skill: "factory-pr", route: "worker" },
    attempt: { number: 2, outputDir },
    skill: { text: "Body.", path: "/skill.md" },
    reads: [],
    route: "worker",
    ...(existingPullRequest !== undefined ? { existingPullRequest } : {}),
  });
  const url = "https://github.com/acme/hui/pull/42";
  assert.ok(
    brief(url).includes(`Existing pull request: ${url} \u2014 update this pull request on the same branch; never open another.`),
    "the brief names the pull request to update, on the same branch, and forbids opening another",
  );
  assert.equal(brief().includes("Existing pull request"), false, "a first pass with no recorded pull request carries no line");
  assert.equal(brief("   ").includes("Existing pull request"), false, "a blank URL names no pull request");
});

test("composeNodeBrief tells every node to put the lane marker in every GitHub body it posts", () => {
  const brief = composeNodeBrief({
    lane: { id: "lane-9", title: "Fix the form", repoDir: "/repo", cwd: "/worktrees/lane-9", specPath: "/spec.md" },
    stage: { id: "implement", skill: "factory-implement" },
    attempt: { number: 1, outputDir: attemptOutputDir("/factory", "lane-9", "implement", 1) },
    skill: { text: "Body.", path: "/skill.md" },
    reads: [],
  });
  assert.ok(brief.includes("<!-- hui-factory-lane: lane-9 -->"));
  assert.match(brief, /Every GitHub review, issue comment or thread reply you post for this lane must include the hidden marker/u);
  assert.match(brief, /the lane's shepherd watcher ignores marked bodies as the lane's own and wakes on unmarked ones/u);

  const shepherd = composeNodeBrief({
    lane: { id: "lane-9", title: "Fix the form", repoDir: "/repo", cwd: "/worktrees/lane-9", specPath: "/spec.md" },
    stage: { id: "shepherd", skill: "factory-shepherd" },
    attempt: { number: 1, outputDir: attemptOutputDir("/factory", "lane-9", "shepherd", 1) },
    skill: { text: "Body.", path: "/skill.md" },
    reads: [],
    shepherd: {},
  });
  assert.ok(shepherd.includes("<!-- hui-factory-lane: lane-9 -->"), "a shepherd node is told the marker too");
});

test("composeNodeBrief reports the gateway-owned shepherd watcher, its fallback, and omits the section for other nodes", () => {
  const base = {
    lane: { id: "lane-1", title: "Fix the form", repoDir: "/repo", cwd: "/worktrees/lane-1", specPath: "/spec.md" },
    attempt: { number: 1, outputDir: attemptOutputDir("/factory", "lane-1", "shepherd", 1) },
    skill: { text: "Body.", path: "/skill.md" },
    reads: [],
  };
  const prUrl = "https://github.com/acme/hui/pull/42";
  const watching = composeNodeBrief({
    ...base,
    stage: { id: "shepherd", skill: "factory-shepherd" },
    shepherd: { prUrl, watcher: { id: "w-1", state: "running", target: prUrl } },
  });
  assert.match(watching, /## Shepherd watcher \(gateway-owned\)/u);
  assert.match(watching, /The gateway owns and re-arms this lane's shepherd watcher in the Lane Leader's conversation: it arms it when the pull request is recorded, and replaces or re-arms it after a death or one change wake\./u);
  assert.match(watching, /- Watching https:\/\/github\.com\/acme\/hui\/pull\/42: watcher w-1, state running\./u);
  assert.match(watching, /- Do not list watchers, search HUI config for one, or start, restart, stop or dismiss a watcher from this node; the watcher belongs to the Leader conversation\./u);

  const fallback = composeNodeBrief({
    ...base,
    stage: { id: "shepherd", skill: "factory-shepherd" },
    shepherd: { prUrl },
  });
  assert.match(fallback, /- No shepherd watcher id\/state was recorded for https:\/\/github\.com\/acme\/hui\/pull\/42 yet; the gateway will arm it when it can\./u);
  assert.equal(fallback.includes("- Watching "), false);
  assert.equal(fallback.includes("Do not list watchers"), true, "the fallback still forbids handling a watcher from the node");

  const noUrl = composeNodeBrief({ ...base, stage: { id: "shepherd", skill: "factory-shepherd" }, shepherd: {} });
  assert.match(noUrl, /- No shepherd watcher id\/state was recorded yet; the gateway will arm it when it can\./u);

  const ordinary = composeNodeBrief({
    ...base,
    stage: { id: "implement", skill: "factory-implement" },
    attempt: { number: 1, outputDir: attemptOutputDir("/factory", "lane-1", "implement", 1) },
  });
  assert.equal(ordinary.includes("## Shepherd watcher"), false, "a non-shepherd node carries no shepherd-watcher section");
});

const decisionBrief = (action?: FactoryBriefDecisionAction): string => composeNodeBrief({
  lane: { id: "lane-1", title: "Fix the form", repoDir: "/repo", cwd: "/worktrees/lane-1", specPath: "/spec.md" },
  stage: { id: "implement", skill: "factory-implement" },
  attempt: { number: 1, outputDir: attemptOutputDir("/factory", "lane-1", "implement", 1) },
  skill: { text: "Body.", path: "/skill.md" },
  reads: [],
  decisionAnswer: {
    decisionId: "decision-1",
    whatChanged: "Changed.",
    whyBlocked: "Blocked.",
    recommendation: "Recommend.",
    answer: "option Approve and merge (approve-merge)",
    ...(action !== undefined ? { action } : {}),
  },
});

test("composeNodeBrief hands the lane the approved GitHub step under the operator's answer, with what GitHub reports", () => {
  const merge = decisionBrief({ action: "merge", ok: true, pullRequest: "acme/widgets#42", state: "OPEN", draft: true, merged: false });
  assert.ok(
    merge.includes("Operator's answer: option Approve and merge (approve-merge)\nGitHub step: the operator approved merging acme/widgets#42."),
  );
  assert.ok(merge.includes("perform it yourself (or through this lane's shepherd node) with this repository's own documented procedure"), "the lane performs the step, not the gateway");
  assert.ok(merge.includes("read its AGENTS.md, CONTRIBUTING.md or a repo-provided skill"), "the repository's own procedure is what the lane reads");
  assert.ok(merge.includes("after checking the head commit and the required checks, then report what you ran and what GitHub answered."));
  assert.ok(merge.includes("GitHub reports it OPEN (still a draft)."), "a remaining draft is named");
  assert.ok(
    merge.includes("Marking the draft ready for review is part of the approved merge."),
    "the flip a draft needs is part of the step the operator approved",
  );
  assert.equal(merge.includes("the gateway marked"), false, "no brief says the gateway wrote to GitHub");

  const unnamed = decisionBrief({ action: "merge", ok: true, merged: false });
  assert.ok(unnamed.includes("the operator approved merging the lane's pull request."), "an unnamed pull request still reads");
  assert.ok(unnamed.includes("GitHub reports it OPEN."));

  const ready = decisionBrief({ action: "mark-ready", ok: true, pullRequest: "acme/widgets#42", state: "OPEN", draft: false, merged: false });
  assert.ok(ready.includes("the operator approved marking acme/widgets#42 ready for review."));
  assert.ok(ready.includes("GitHub reports it OPEN."));
  assert.equal(ready.includes("draft"), false);

  const alreadyMerged = decisionBrief({ action: "merge", ok: true, pullRequest: "acme/widgets#42", state: "MERGED", draft: false, merged: true });
  assert.ok(alreadyMerged.includes("GitHub already reports it MERGED."));
});

test("composeNodeBrief hands no GitHub step over when the read finds the pull request closed", () => {
  const closed = decisionBrief({ action: "merge", ok: true, pullRequest: "acme/widgets#42", state: "CLOSED", draft: false, merged: false });
  assert.ok(closed.includes("the operator approved merging acme/widgets#42."));
  assert.ok(
    closed.includes("Nothing to perform: GitHub reports the pull request CLOSED, so there is nothing to merge — reopen it or ask the operator through the Leader instead of running anything on it."),
  );
  assert.equal(closed.includes("perform it yourself"), false, "a closed pull request is never handed to the lane's agent to merge");
  const readyClosed = decisionBrief({ action: "mark-ready", ok: true, pullRequest: "acme/widgets#42", state: "CLOSED", draft: false, merged: false });
  assert.ok(
    readyClosed.includes("there is nothing to mark ready — reopen it or ask the operator through the Leader"),
    "a closed pull request cannot be marked ready either",
  );
});

test("composeNodeBrief reports a GitHub read that failed with the error's own words verbatim", () => {
  const error = "X Could not resolve to a PullRequest with the number of 42.";
  const refused = decisionBrief({ action: "merge", ok: false, prUrl: "https://github.com/acme/widgets/pull/42", pullRequest: "acme/widgets#42", error });
  assert.ok(refused.includes("the operator approved merging acme/widgets#42."), "the step is still handed over");
  assert.ok(refused.includes(`GitHub could not be read back: ${error}.`));
  const noPullRequest = decisionBrief({
    action: "mark-ready",
    ok: false,
    error: "The lane has no pull request recorded, so GitHub reported nothing about it.",
  });
  assert.ok(noPullRequest.includes("GitHub could not be read back: The lane has no pull request recorded, so GitHub reported nothing about it."));
});

test("composeNodeBrief carries no GitHub step line when the answered option named no action", () => {
  const brief = decisionBrief();
  assert.match(brief, /Operator's answer: option Approve and merge \(approve-merge\)/u);
  assert.equal(brief.includes("GitHub step"), false);
});

test("a node whose stage names no route inherits the leader's own model and the brief says to omit the route argument", () => {
  const brief = composeNodeBrief({
    lane: { id: "lane-1", title: "Fix the form", repoDir: "/repo", cwd: "/worktrees/lane-1", specPath: "/spec.md" },
    stage: { id: "implement", skill: "factory-implement" },
    attempt: { number: 1, outputDir: attemptOutputDir("/factory", "lane-1", "implement", 1) },
    skill: { text: "Body.", path: "/skill.md" },
    reads: [],
  });
  assert.match(brief, /Route: none named \u2014 spawn this node with `sessions_spawn` and omit its `route` argument, so it runs on the leader's own model/u);
  assert.equal(brief.includes("Route: default"), false, "no brief ever names a route called default");
  assert.equal(brief.includes("Route: undefined"), false);
});

test("composeLeaderBrief tells the leader to delegate the attempt and carries the node brief verbatim", () => {
  const brief = composeNodeBrief({
    lane: { id: "lane-1", title: "Fix the form", repoDir: "/repo", cwd: "/worktrees/lane-1", specPath: "/factory/artifacts/lane-1/spec.md" },
    stage: { id: "implement", skill: "factory-implement", route: "worker" },
    attempt: { number: 1, outputDir: attemptOutputDir("/factory", "lane-1", "implement", 1) },
    skill: { text: "Implement the change.", path: "/skills/factory-implement/SKILL.md" },
    reads: [],
    route: "worker",
  });
  const wrapped = composeLeaderBrief({
    lane: { id: "lane-1", title: "Fix the form" },
    stage: { id: "implement", skill: "factory-implement" },
    attempt: 1,
    brief,
    route: "worker",
  });
  assert.match(wrapped, /^# Lane Leader: delegate stage implement \(factory-implement\), attempt 1\n/u);
  assert.match(wrapped, /Lane Leader of lane lane-1 \("Fix the form"\)/u);
  assert.match(wrapped, /not the node/u);
  assert.match(wrapped, /do not write the node's files/u);
  assert.match(wrapped, /write its `report\.md` and `state\.yaml` yourself/u);
  assert.match(wrapped, /lane notes and evidence stay yours/u);
  assert.match(wrapped, /spawn a fresh subagent with `sessions_spawn`/u);
  assert.match(wrapped, /pass it the node brief below verbatim as its prompt/u);
  assert.match(wrapped, /Run it on `route: "worker"`\./u);
  assert.match(wrapped, /End your turn after spawning/u);
  assert.match(wrapped, /gateway deterministically wakes this conversation when its run settles/u);
  assert.match(wrapped, /read this attempt's `report\.md` and `state\.yaml`/u);
  assert.match(wrapped, /`factory_advance \{ lane, stage, reason \}`/u);
  assert.match(wrapped, /`factory_loop_back` \/ `factory_escalate`/u);
  assert.match(wrapped, /End your turn once it commits/u);
  assert.match(wrapped, /never record `advance` on an attempt with no evidence/u);
  assert.match(wrapped, /loops back to `implement`, not to a card/u);
  assert.match(wrapped, /its `Route:` line is your instruction/u);
  // The leader is woken by the completion event, so no wording may ask it to hold the turn for a verdict.
  assert.equal(wrapped.includes("in this same turn"), false, "the leader ends its turn instead of holding it");
  assert.equal(wrapped.includes("Never end the turn"), false, "no wording tells the leader to stay in the turn");
  // The node brief travels unchanged under its own heading and ends the message.
  assert.ok(wrapped.includes(brief), "the node brief is carried verbatim inside the wrapper");
  assert.ok(wrapped.endsWith(`## Node brief (hand this to the subagent verbatim)\n\n${brief}`), "the brief is passed through untouched, last in the message");
  // The wrapper never repeats the engine header's pattern, so an engine assertion on it can only be the header.
  assert.equal(wrapped.includes('stage "implement", attempt 1'), false);

  const unroutedBrief = composeNodeBrief({
    lane: { id: "lane-1", title: "Fix the form", repoDir: "/repo", cwd: "/worktrees/lane-1", specPath: "/factory/artifacts/lane-1/spec.md" },
    stage: { id: "implement", skill: "factory-implement" },
    attempt: { number: 2, outputDir: attemptOutputDir("/factory", "lane-1", "implement", 2) },
    skill: { text: "Implement the change.", path: "/skills/factory-implement/SKILL.md" },
    reads: [],
  });
  const unrouted = composeLeaderBrief({
    lane: { id: "lane-1", title: "Fix the form" },
    stage: { id: "implement", skill: "factory-implement" },
    attempt: 2,
    brief: unroutedBrief,
  });
  assert.match(unrouted, /Omit the `route` argument so the subagent inherits your own model\./u);
  assert.equal(unrouted.includes('`route: "'), false, "no route is invented when the pipeline names none");
  assert.ok(unrouted.includes(unroutedBrief), "the unrouted brief travels verbatim too");

  // A stage pinned to a raw model: the leader spawns it on `model`, not a route, and the address line names that line.
  const pinnedBrief = composeNodeBrief({
    lane: { id: "lane-1", title: "Fix the form", repoDir: "/repo", cwd: "/worktrees/lane-1", specPath: "/spec.md" },
    stage: { id: "implement", skill: "factory-implement", model: "p/m" },
    attempt: { number: 3, outputDir: attemptOutputDir("/factory", "lane-1", "implement", 3) },
    skill: { text: "Body.", path: "/skill.md" },
    reads: [],
    model: "p/m",
  });
  const pinned = composeLeaderBrief({
    lane: { id: "lane-1", title: "Fix the form" },
    stage: { id: "implement", skill: "factory-implement" },
    attempt: 3,
    brief: pinnedBrief,
    model: "p/m",
  });
  assert.match(pinned, /Run it on `model: "p\/m"`\./u);
  assert.equal(pinned.includes('`route: "'), false, "no route is passed for a model-pinned stage");
  assert.match(pinned, /its `Model:` line is your instruction, not the subagent's/u);
  assert.ok(pinned.includes(pinnedBrief), "the pinned brief travels verbatim too");
});

test("composeLeaderBrief hands a verify attempt to the lane's worker instead of spawning a fresh subagent", () => {
  const brief = composeNodeBrief({
    lane: { id: "lane-1", title: "Fix the form", repoDir: "/repo", cwd: "/worktrees/lane-1", specPath: "/factory/artifacts/lane-1/spec.md" },
    stage: { id: "verify", skill: "factory-verify", route: "verifier" },
    attempt: { number: 1, outputDir: attemptOutputDir("/factory", "lane-1", "verify", 1) },
    skill: { text: "Verify the change.", path: "/skills/factory-verify/SKILL.md" },
    reads: [],
    route: "verifier",
  });
  const wrapped = composeLeaderBrief({
    lane: { id: "lane-1", title: "Fix the form" },
    stage: { id: "verify", skill: "factory-verify" },
    attempt: 1,
    brief,
    route: "verifier",
  });
  assert.match(wrapped, /^# Lane Leader: delegate stage verify \(factory-verify\), attempt 1\n/u);
  assert.match(wrapped, /`verify` is the one exception/u);
  assert.match(wrapped, /to that worker conversation via `sessions_send` with `timeoutSeconds: 0` instead of spawning a fresh subagent/u);
  assert.match(wrapped, /End your turn once you have handed it over/u);
  assert.match(wrapped, /gateway deterministically wakes this conversation when its run settles/u);
  assert.match(wrapped, /its `Route:` line is not an instruction to the worker/u);
  assert.equal(wrapped.includes('`route: "'), false, "the verify handover names no spawn route");
  assert.equal(
    wrapped.includes("spawn a fresh subagent with `sessions_spawn`"),
    false,
    "a verify attempt is handed to the lane's worker, never to a fresh subagent",
  );
  assert.ok(wrapped.endsWith(`## Node brief (hand this to the worker verbatim)\n\n${brief}`), "the verify brief travels verbatim too");
});

test("composeNodeBrief names the artifact kinds a stage's YAML declares, and adds nothing when it declares none", () => {
  const brief = (artifacts?: string[], reads: ReadonlyArray<{ name: string; path?: string }> = []): string => composeNodeBrief({
    lane: { id: "lane-1", title: "Fix the form", repoDir: "/repo", cwd: "/worktrees/lane-1", specPath: "/spec.md" },
    stage: { id: "implement", skill: "factory-implement", ...(artifacts !== undefined ? { artifacts } : {}) },
    attempt: { number: 1, outputDir: attemptOutputDir("/factory", "lane-1", "implement", 1) },
    skill: { text: "Body.", path: "/skill.md" },
    reads,
  });

  const declared = brief(["note", "log"], [{ name: "spec", path: "/spec.md" }]);
  assert.match(
    declared,
    /## Read these artifacts first\n- spec: \/spec\.md\n\n## Declared artifacts\nThis stage declares these artifact kinds — expected outputs, never an advance gate: note, log\. Name each output you produce by its path in `state\.yaml`'s `artifacts`\.\n\n## What the gateway expects\n/u,
    "the declared kinds are named in one sentence between the reads and the gateway expectations",
  );
  assert.equal(declared.includes("\n\n\n"), false, "no stray blank line around the declared-artifacts section");

  const undeclared = brief([]);
  const omitted = brief();
  assert.equal(undeclared, omitted, "an empty artifacts list adds nothing beyond an omitted one");
  assert.equal(undeclared.includes("Declared artifacts"), false, "no declared-artifacts heading when the stage declares none");
  assert.equal(undeclared.includes("\n\n\n"), false, "no stray blank line when the stage declares none");
});

test("a session's Factory role is its registry lane, a lane's node subagent, or neither, walked cycle-safe and bounded", () => {
  const records = [
    record("leader-1", { factoryLane: "lane-7" }),
    record("node-1", { parentId: "leader-1" }),
    record("grandchild-1", { parentId: "node-1" }),
    record("ordinary"),
    record("orphan", { parentId: "gone" }),
    record("cycle-a", { parentId: "cycle-b" }),
    record("cycle-b", { parentId: "cycle-a" }),
    record("self", { parentId: "self" }),
  ];
  assert.equal(factoryLaneRoleOf(records, "leader-1"), "leader");
  assert.equal(factoryLaneRoleOf(records, "node-1"), "node");
  assert.equal(factoryLaneRoleOf(records, "grandchild-1"), "node");
  assert.equal(factoryLaneRoleOf(records, "ordinary"), "none");
  assert.equal(factoryLaneRoleOf(records, "orphan"), "none", "a missing ancestor is not a lane");
  assert.equal(factoryLaneRoleOf(records, "missing"), "none");
  assert.equal(factoryLaneRoleOf(records, "cycle-a"), "none", "a parentId cycle is refused, never looped on");
  assert.equal(factoryLaneRoleOf(records, "self"), "none");

  // A chain reaching a leader past the depth bound is not this leader's subagent.
  const deep: SessionRecord[] = [record("deep-leader", { factoryLane: "lane-9" })];
  for (let step = 0; step < FACTORY_LANE_LINEAGE_DEPTH + 2; step += 1) {
    deep.push(record(`hop-${step}`, step === 0 ? { parentId: "deep-leader" } : { parentId: `hop-${step - 1}` }));
  }
  const last = `hop-${FACTORY_LANE_LINEAGE_DEPTH + 1}`;
  assert.equal(factoryLaneRoleOf(deep, last), "none", "the walk stops at FACTORY_LANE_LINEAGE_DEPTH");
  assert.equal(factoryLaneRoleOf(deep, `hop-${FACTORY_LANE_LINEAGE_DEPTH - 1}`), "node");
});

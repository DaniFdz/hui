/**
 * `<hui-factory-state-machine>` without a DOM: the pure `renderFactoryStateMachine` markup read through a small
 * template-to-string harness (the same one the Agent Monitor card test uses), its presses replayed through the
 * handlers it was given, and the element's own interaction rules read from its source. Proves the bounded card and
 * edge count, the kind marks (waiting, error, final bullseye), the counted forward/loop-back/self-retry edges and
 * badges, the opened detail's attempts/artifacts caps and Approve/Reject answers disabled while busy, reduced
 * motion, and the guarded custom-element registration.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test, vi } from "vitest";
import type {
  FactoryArtifact,
  FactoryDecision,
  FactoryLane,
  FactoryStageRun,
  FactoryTransition,
} from "../api/schema/factory.ts";
import {
  renderFactoryStateMachine,
  type FactoryStateMachineHandlers,
  type FactoryStateMachineView,
} from "./factory-state-machine.ts";
import "./factory-state-machine.ts";

const source = readFileSync(new URL("./factory-state-machine.ts", import.meta.url), "utf8");

/** The markup a Lit template draws, without a DOM: its parts and the values bound to them, on one line. Boolean
 * attribute parts (`?disabled`) draw only when truthy, as Lit sets them. */
function markup(value: unknown): string {
  if (Array.isArray(value)) return value.map(markup).join("");
  if (typeof value === "symbol" || value === null || value === undefined) return "";
  if (typeof value !== "object") return String(value);
  const template = value as { strings?: readonly string[]; values?: readonly unknown[] };
  if (!template.strings || !template.values) return "";
  let out = "";
  for (let index = 0; index < template.strings.length; index += 1) {
    const part = template.strings[index]!;
    if (index >= template.values.length) {
      out += part;
      continue;
    }
    const bound = template.values[index];
    const booleanAttribute = /(^|\s)\?([A-Za-z0-9_-]+)=$/u.exec(part);
    if (booleanAttribute) {
      const head = part.slice(0, part.length - booleanAttribute[0].length + booleanAttribute[1]!.length);
      out += bound ? `${head}${booleanAttribute[2]}` : head;
      continue;
    }
    out += `${part}${markup(bound)}`;
  }
  return out;
}

/** Every value bound to a static part ending with `part`, such as `@click=`, in drawing order. */
function bound(value: unknown, part: string, found: unknown[] = []): unknown[] {
  if (Array.isArray(value)) {
    for (const child of value) bound(child, part, found);
    return found;
  }
  if (typeof value !== "object" || value === null) return found;
  const template = value as { strings?: readonly string[]; values?: readonly unknown[] };
  if (template.strings && template.values) {
    template.strings.forEach((text, index) => {
      if (text.endsWith(part)) found.push(template.values?.[index]);
    });
    for (const child of template.values) bound(child, part, found);
  }
  return found;
}

/** Every `@click=` binding with the markup just before it, so a press can be picked by the control it sits on. */
function presses(value: unknown, found: { at: string; handler: () => void }[] = []): { at: string; handler: () => void }[] {
  if (Array.isArray(value)) {
    for (const child of value) presses(child, found);
    return found;
  }
  if (typeof value !== "object" || value === null) return found;
  const template = value as { strings?: readonly string[]; values?: readonly unknown[] };
  if (template.strings && template.values) {
    template.strings.forEach((text, index) => {
      const handler = template.values?.[index];
      if (text.endsWith("@click=") && typeof handler === "function") {
        found.push({ at: (template.strings ?? []).slice(0, index + 1).join("").slice(-400), handler: handler as () => void });
      }
    });
    for (const child of template.values) presses(child, found);
  }
  return found;
}

function handlers(log: string[]): FactoryStateMachineHandlers {
  return {
    onStateClick: (stateId) => log.push(`state:${stateId}`),
    onEdgeClick: (edgeId) => log.push(`edge:${edgeId}`),
    onDetailClose: () => log.push("close"),
    onAnswer: (decisionId, optionId) => log.push(`answer:${decisionId}:${optionId}`),
    onKeydown: (event) => log.push(`key:${event.key}`),
  };
}

function stageRun(stageId: string, attempt: number, status: FactoryStageRun["status"] = "passed"): FactoryStageRun {
  return { id: `run-${stageId}-${attempt}`, laneId: "lane-1", stageId, skill: `factory-${stageId}`, attempt, status, durationMs: 1200 };
}

function transition(from: string, to: string, label: string, count: number, lastDetail?: string): FactoryTransition {
  return { id: `tr-${from}-${to}-${label}`, from, to, label, count, ...(lastDetail === undefined ? {} : { lastDetail }) };
}

function lane(overrides: Partial<FactoryLane> = {}): FactoryLane {
  return {
    id: "lane-1",
    title: "Ship the factory",
    prompt: "Ship it",
    group: "HUI",
    repoDir: "/repo",
    cwd: "/repo",
    pipeline: {
      name: "default",
      worktree: true,
      stages: [
        { id: "plan", skill: "factory-plan", maxRetries: 2 },
        { id: "implement", skill: "factory-implement", maxRetries: 2 },
        { id: "verify", skill: "factory-verify", maxRetries: 2 },
      ],
    },
    status: "running",
    currentStageId: "implement",
    stageRuns: [],
    loopEvents: [],
    loopCounts: {},
    verdicts: [],
    stageVisits: {},
    stageTimeMs: {},
    transitions: [],
    createdAt: "2026-10-02T10:00:00.000Z",
    updatedAt: "2026-10-02T10:00:00.000Z",
    ...overrides,
  };
}

function artifact(id: string, stageId: string): FactoryArtifact {
  return { id, laneId: "lane-1", stageId, kind: "note", label: `Artifact ${id}`, createdAt: `2026-10-02T10:0${id.slice(1)}:00.000Z` };
}

function decision(options: FactoryDecision["options"], overrides: Partial<FactoryDecision> = {}): FactoryDecision {
  return {
    id: "decision-1",
    laneId: "lane-1",
    stageId: "implement",
    loop: 1,
    kind: "approval",
    priority: 1,
    header: { project: "HUI", lane: "Ship the factory", stage: "implement", loop: 1 },
    impact: { headline: "Advance implement?", detail: "The implementation passed its checks." },
    evidence: [],
    options,
    status: "open",
    createdAt: "2026-10-02T10:00:00.000Z",
    ...overrides,
  };
}

function drawn(
  machine: FactoryLane | undefined,
  options: { decisions?: readonly FactoryDecision[]; artifacts?: readonly FactoryArtifact[]; view?: FactoryStateMachineView } = {},
) {
  const log: string[] = [];
  const template = renderFactoryStateMachine(
    machine,
    options.decisions ?? [],
    options.artifacts ?? [],
    options.view ?? {},
    handlers(log),
  );
  return { template, html: markup(template).replace(/\s+/gu, " "), log };
}

const APPROVAL = decision([
  { id: "retry", label: "Retry the stage" },
  { id: "abort", label: "Close the lane" },
]);

test("without a lane the diagram is a named group with an empty message and no control", () => {
  const { template, html } = drawn(undefined);
  assert.match(html, /^<div class="factory-state-machine factory-state-machine--empty" role="group" aria-label="Agent State Machine"> <p class="factory-state-machine__empty">No lane yet\.<\/p> <\/div>$/u);
  assert.equal(bound(template, "@click=").length, 0);
  assert.equal(bound(template, "@keydown=").length, 0);
});

test("one button is drawn per state card, never per attempt, with kind, active mark and meta line", () => {
  const runs: FactoryStageRun[] = [];
  for (let attempt = 1; attempt <= 480; attempt += 1) runs.push({ ...stageRun("implement", attempt), durationMs: 10 });
  for (let attempt = 481; attempt <= 500; attempt += 1) runs.push({ ...stageRun("implement", attempt, "running"), durationMs: undefined });
  const { html } = drawn(lane({ status: "waiting_decision", currentStageId: "verify", waitingDecisionId: "d1", stageRuns: runs }));
  assert.equal(html.match(/<button type="button" class=factory-state-machine__state /gu)?.length, 3, "three stages, never 500 attempts");
  assert.match(html, /<button type="button" class=factory-state-machine__state factory-state-machine__state--active factory-state-machine__state--waiting data-state-id=verify data-kind=waiting data-active=true aria-expanded=false aria-controls= style=left:[^;]+;top:[^;]+;width:[^;]+;height:[^%]+% /u);
  assert.match(html, /<span class=factory-state-machine__dot factory-state-machine__waiting aria-hidden="true"><\/span> <span class="factory-state-machine__label">Verify<\/span>[\s\S]{0,200}?factory-state-machine__meta">0ms · 0×<\/span>/u);
  assert.match(html, /data-state-id=implement data-kind=normal data-active=false[\s\S]{0,500}?4\.8s · 500×/u);
  assert.match(html, /data-state-id=plan data-kind=normal data-active=false[\s\S]{0,500}?0ms · 0×/u);
  assert.doesNotMatch(html, /factory-state-machine__bullseye/u, "no final bullseye while the lane waits");
  assert.doesNotMatch(html, /Attempt \d+|run-implement/u, "closed state draws no attempt row");
});

test("a completed lane draws the final state's bullseye, an error lane its red mark, and paused its waiting mark", () => {
  const completed = drawn(lane({ status: "completed", currentStageId: "verify" })).html;
  assert.match(completed, /<button type="button" class=factory-state-machine__state factory-state-machine__state--active factory-state-machine__state--final data-state-id=terminal data-kind=final data-active=true aria-expanded=false aria-controls= /u);
  assert.match(completed, /<span class="factory-state-machine__label">Complete<\/span> <span class="factory-state-machine__bullseye" aria-hidden="true"><\/span> <\/span> <span class="factory-state-machine__meta-row">/u);

  const closed = drawn(lane({ status: "closed", currentStageId: "verify" })).html;
  assert.match(closed, /factory-state-machine__state--final data-state-id=terminal data-kind=final [\s\S]{0,300}?<span class="factory-state-machine__label">Closed<\/span> <span class="factory-state-machine__bullseye" aria-hidden="true"><\/span>/u);

  const failed = drawn(lane({ status: "failed", currentStageId: "implement", failure: "out of retries" })).html;
  assert.match(failed, /class=factory-state-machine__state factory-state-machine__state--error data-state-id=implement data-kind=error /u);
  assert.match(failed, /factory-state-machine__state factory-state-machine__state--active factory-state-machine__state--error data-state-id=terminal data-kind=error [\s\S]{0,300}?<span class=factory-state-machine__dot factory-state-machine__error-mark aria-hidden="true"><\/span> <span class="factory-state-machine__label">Failed<\/span>/u);
  assert.doesNotMatch(failed, /factory-state-machine__bullseye/u);

  const paused = drawn(lane({ status: "paused", pausedAt: "2026-10-02T10:05:00.000Z" })).html;
  assert.match(paused, /factory-state-machine__state factory-state-machine__state--active factory-state-machine__state--waiting data-state-id=paused data-kind=waiting data-active=true [\s\S]{0,300}?<span class=factory-state-machine__dot factory-state-machine__waiting aria-hidden="true"><\/span> <span class="factory-state-machine__label">Paused<\/span>/u);

  const blocked = drawn(lane({ status: "blocked" })).html;
  assert.match(blocked, /data-state-id=blocked data-kind=error data-active=true [\s\S]{0,300}?<span class=factory-state-machine__dot factory-state-machine__error-mark aria-hidden="true"><\/span> <span class="factory-state-machine__label">Blocked<\/span>/u);
});

test("counted forward, loop-back and self-retry edges draw their kinds and badges, and an edge touching the current state glows", () => {
  const { html, template, log } = drawn(lane({
    pipeline: {
      name: "default",
      worktree: true,
      stages: [
        { id: "plan", skill: "factory-plan", maxRetries: 2 },
        { id: "implement", skill: "factory-implement", maxRetries: 2 },
        { id: "verify", skill: "factory-verify", maxRetries: 2 },
        { id: "review", skill: "factory-review", maxRetries: 2 },
      ],
    },
    transitions: [
      transition("plan", "implement", "advance", 2, "plan done"),
      transition("implement", "plan", "loop-back", 1, "tests fail"),
      transition("implement", "implement", "retry", 3, "flaky test"),
    ],
  }));
  assert.match(html, /<svg class="factory-state-machine__edges" viewBox=0 0 544 232 preserveAspectRatio="none" aria-hidden="true" >/u);
  assert.match(html, /<path class=factory-state-machine__edge factory-state-machine__edge--forward factory-state-machine__edge--active data-edge-id=forward:plan:implement data-kind=forward d=M [^>]+><\/path>/u, "the edge into the current stage glows");
  assert.match(html, /<path class=factory-state-machine__edge factory-state-machine__edge--loop-back factory-state-machine__edge--active data-edge-id=transition:implement:plan:loop-back data-kind=loop-back d=M [^>]+><\/path>/u);
  assert.match(html, /<path class=factory-state-machine__edge factory-state-machine__edge--self-retry factory-state-machine__edge--active data-edge-id=transition:implement:implement:retry data-kind=self-retry d=M [^>]+><\/path>/u);
  assert.match(html, /<path class=factory-state-machine__edge factory-state-machine__edge--forward data-edge-id=forward:verify:review data-kind=forward d=M [^>]+><\/path>/u, "an edge away from the current stage stays dark");
  assert.doesNotMatch(html, /data-edge-id=forward:verify:review[^>]*--active/u);
  assert.match(html, /data-edge-id=forward:implement:verify data-kind=forward [^>]*--active|factory-state-machine__edge--forward factory-state-machine__edge--active data-edge-id=forward:implement:verify/u, "an edge leaving the current stage glows too");

  const badges = html.match(/<button type="button" class="factory-state-machine__edge-count" [^>]*>[^<]*<\/button>/gu) ?? [];
  assert.equal(badges.length, 3, "one badge per edge that was taken, none for the zero-count forward edges");
  assert.match(badges[0]!, /data-edge-id=forward:plan:implement data-kind=forward aria-label=Plan to Implement: advance, 2 aria-controls= aria-expanded=false style=left:[^;]+;top:[^;]+ [\s\S]{0,200}?>2×<\/button>/u);
  assert.match(badges[1]!, /data-edge-id=transition:implement:plan:loop-back data-kind=loop-back aria-label=Implement to Plan: loop-back, 1 [\s\S]{0,300}?>1×<\/button>/u);
  assert.match(badges[2]!, /data-edge-id=transition:implement:implement:retry data-kind=self-retry aria-label=Implement to Implement: retry, 3 [\s\S]{0,300}?>3×<\/button>/u);

  const pressesFound = presses(template);
  assert.equal(pressesFound.length, 7, "four cards and three badges are the only controls drawn");
  for (const press of pressesFound) press.handler();
  assert.deepEqual(log, [
    "state:plan",
    "state:implement",
    "state:verify",
    "state:review",
    "edge:forward:plan:implement",
    "edge:transition:implement:plan:loop-back",
    "edge:transition:implement:implement:retry",
  ]);
  assert.deepEqual(drawn(lane({ transitions: [] }), { view: {} }).html.match(/factory-state-machine__edge-count/gu), null, "no counts, no badges");
});

test("a wait-and-resume recorded on an early stage draws no badge naming resume", () => {
  const { html } = drawn(lane({
    pipeline: {
      name: "default-sdlc",
      worktree: true,
      stages: ["plan", "implement", "verify", "review", "pr", "shepherd"].map((id) => ({ id, skill: `factory-${id}`, maxRetries: 2 })),
    },
    status: "waiting_decision",
    currentStageId: "shepherd",
    waitingDecisionId: "decision-1",
    stageVisits: { plan: 1, implement: 3, verify: 3, review: 2, pr: 1, shepherd: 1 },
    loopCounts: { "review->implement": 1, "verify->implement": 1 },
    transitions: [
      transition("waiting", "plan", "resume", 1),
      transition("plan", "implement", "advance", 1),
      transition("implement", "verify", "advance", 3),
      transition("verify", "review", "advance", 2),
      transition("review", "implement", "loop-back", 1),
      transition("verify", "implement", "loop-back", 1),
      transition("review", "pr", "advance", 1),
      transition("pr", "shepherd", "advance", 1),
    ],
  }));
  const badges = html.match(/<button type="button" class="factory-state-machine__edge-count" [^>]*>/gu) ?? [];
  assert.deepEqual(
    badges.filter((badge) => /aria-label=[^>]*resume/u.test(badge)),
    [],
    "a wait-and-resume on plan never re-anchors onto the stage waiting now",
  );
  assert.doesNotMatch(html, /Shepherd to Plan|to Plan: resume/u, "no badge names an arc from the waiting card back to plan");
  assert.equal(badges.length, 7, "five counted forward edges and the two real loop-backs, none for the wait pair");
  for (const badge of badges) {
    assert.match(
      badge,
      /aria-label=(?:Plan to Implement: advance, 1|Implement to Verify: advance, 3|Verify to Review: advance, 2|Review to Pr: advance, 1|Pr to Shepherd: advance, 1|Review to Implement: loop-back, 1|Verify to Implement: loop-back, 1) /u,
    );
  }
});

test("opening a state draws one inline detail with its bounded attempts, artifacts and the decision's Approve/Reject", () => {
  const runs = [1, 2, 3, 4, 5].map((attempt) => stageRun("implement", attempt));
  const artifacts = [1, 2, 3, 4, 5, 6, 7].map((index) => artifact(`a${index}`, "implement"));
  artifacts.push(artifact("a9", "plan"));
  const machine = lane({ status: "waiting_decision", waitingDecisionId: "decision-1", stageRuns: runs });
  const closed = drawn(machine, { decisions: [APPROVAL], artifacts });
  assert.doesNotMatch(closed.html, /factory-state-machine__detail|factory-state-detail|Artifact a|Attempt 5|Advance implement\?/u, "nothing from the open detail is drawn before it opens");

  const open = drawn(machine, { decisions: [APPROVAL], artifacts, view: { selectedStateId: "implement" } });
  assert.match(open.html, /class=factory-state-machine__state factory-state-machine__state--active factory-state-machine__state--selected factory-state-machine__state--waiting data-state-id=implement data-kind=waiting data-active=true aria-expanded=true aria-controls=factory-state-machine-detail /u);
  assert.match(open.html, /<section id=factory-state-machine-detail class="factory-state-machine__detail" data-testid="factory-state-detail"/u, "the open card owns the id its control names");
  assert.match(open.html, /data-state-id=plan [^>]*aria-expanded=false/u);
  assert.match(open.html, /<section id=factory-state-machine-detail class="factory-state-machine__detail" data-testid="factory-state-detail" role="region" aria-label=Implement details> <header class="factory-state-machine__detail-head"> <h3 class="factory-state-machine__detail-title">Implement<\/h3> <button type="button" class="factory-state-machine__detail-close" aria-label="Close state details" /u);
  assert.match(open.html, /class="factory-state-machine__detail-meta">5 visits · 6\.0s · 1 tools<\/p>/u);
  assert.equal(open.html.match(/<li class="factory-state-machine__attempt"/gu)?.length, 3, "three newest attempts");
  assert.match(open.html, /<li class="factory-state-machine__attempt" data-attempt=5 data-status=passed>Attempt 5 · passed · 1\.2s<\/li>/u);
  assert.match(open.html, /<li class="factory-state-machine__attempt" data-attempt=3 data-status=passed>/u);
  assert.doesNotMatch(open.html, /data-attempt=2 /u, "older attempts are capped off");
  assert.equal(open.html.match(/<li class="factory-state-machine__artifact"/gu)?.length, 6, "six matching artifacts at most");
  assert.doesNotMatch(open.html, /Artifact a9|Artifact a1</u);
  assert.match(open.html, /<div class="factory-state-machine__decision" data-decision-id=decision-1 data-kind=approval data-busy=false> <p class="factory-state-machine__decision-headline">Advance implement\?<\/p> <p class="factory-state-machine__decision-impact">The implementation passed its checks\.<\/p>/u);
  assert.match(open.html, /class="factory-state-machine__decision-approve" data-option-id=retry [\s\S]{0,200}?>Approve<\/button>/u);
  assert.match(open.html, /class="factory-state-machine__decision-reject" data-option-id=abort [\s\S]{0,200}?>Reject<\/button>/u);

  const pressesFound = presses(open.template);
  const approve = pressesFound.find((press) => press.at.includes("factory-state-machine__decision-approve"));
  const reject = pressesFound.find((press) => press.at.includes("factory-state-machine__decision-reject"));
  assert.ok(approve && reject, "both decision buttons are bound");
  approve.handler();
  reject.handler();
  assert.deepEqual(open.log, ["answer:decision-1:retry", "answer:decision-1:abort"]);
  const close = pressesFound.find((press) => press.at.includes("factory-state-machine__detail-close"));
  assert.ok(close, "the detail close control is bound");
  close.handler();
  assert.deepEqual(open.log.at(-1), "close");
});

test("a busy decision disables both answers and sends nothing, and a single option leaves Reject disabled", () => {
  const machine = lane({ status: "waiting_decision", waitingDecisionId: "decision-1", stageRuns: [stageRun("implement", 1)] });
  const busy = drawn(machine, { decisions: [APPROVAL], view: { selectedStateId: "implement", busyDecisionId: "decision-1" } });
  assert.match(busy.html, /data-decision-id=decision-1 data-kind=approval data-busy=true>/u);
  assert.match(busy.html, /class="factory-state-machine__decision-approve" data-option-id=retry disabled [\s\S]{0,200}?>Approve<\/button>/u);
  assert.match(busy.html, /class="factory-state-machine__decision-reject" data-option-id=abort disabled [\s\S]{0,200}?>Reject<\/button>/u);
  assert.deepEqual(bound(busy.template, "?disabled="), [true, true]);
  const blockedPresses = presses(busy.template).filter((press) => press.at.includes("factory-state-machine__decision-"));
  assert.equal(blockedPresses.length, 2);
  for (const press of blockedPresses) press.handler();
  assert.deepEqual(busy.log, [], "a disabled answer never reaches onAnswer");

  const single = drawn(machine, {
    decisions: [decision([{ id: "ack", label: "Acknowledge" }])],
    view: { selectedStateId: "implement" },
  });
  assert.deepEqual(bound(single.template, "?disabled="), [false, true]);
  assert.match(single.html, /class="factory-state-machine__decision-approve" data-option-id=ack [\s\S]{0,200}?>Approve<\/button>/u);
  assert.match(single.html, /class="factory-state-machine__decision-reject"[\s\S]{0,60}? disabled [\s\S]{0,200}?>Reject<\/button>/u);
  const approve = presses(single.template).find((press) => press.at.includes("factory-state-machine__decision-approve"));
  const reject = presses(single.template).find((press) => press.at.includes("factory-state-machine__decision-reject"));
  approve!.handler();
  reject!.handler();
  assert.deepEqual(single.log, ["answer:decision-1:ack"], "one option never answers both buttons");
});

test("a badge opens the transition's detail with its states, label, count and latest detail", () => {
  const machine = lane({ transitions: [transition("plan", "implement", "advance", 2), transition("implement", "plan", "loop-back", 1, "tests fail")] });
  const open = drawn(machine, { view: { selectedEdgeId: "transition:implement:plan:loop-back" } });
  assert.match(open.html, /class="factory-state-machine__edge-count" data-edge-id=transition:implement:plan:loop-back data-kind=loop-back aria-label=Implement to Plan: loop-back, 1 aria-controls=factory-state-machine-detail aria-expanded=true /u);
  assert.match(open.html, /class="factory-state-machine__edge-count" data-edge-id=forward:plan:implement data-kind=forward [\s\S]{0,200}?aria-expanded=false /u);
  assert.match(open.html, /<section id=factory-state-machine-detail class="factory-state-machine__detail" data-testid="factory-state-detail" role="region" aria-label=loop-back transition details> <header class="factory-state-machine__detail-head"> <h3 class="factory-state-machine__detail-title">Implement → Plan<\/h3>/u);
  assert.match(open.html, /<p class="factory-state-machine__detail-route">Implement → Plan<\/p>/u);
  assert.match(open.html, /<p class="factory-state-machine__detail-meta">loop-back · 1 transition<\/p>/u);
  assert.match(open.html, /<p class="factory-state-machine__edge-detail">tests fail<\/p>/u);
  assert.doesNotMatch(open.html, /factory-state-machine__decision|factory-state-machine__attempts/u, "an edge's detail carries no decision");

  const many = drawn(lane({ transitions: [transition("plan", "implement", "advance", 2)] }), { view: { selectedEdgeId: "forward:plan:implement" } });
  assert.match(many.html, /<p class="factory-state-machine__detail-meta">advance · 2 transitions<\/p>/u);
});

test("the diagram reads reduced motion before animating and binds one keyboard listener", () => {
  const { html, template, log } = drawn(lane());
  assert.match(html, /data-motion=full style=--hui-fsm-rows:2 /u, "Node has no matchMedia, so the diagram draws moving");
  assert.match(source, /import \{ prefersReducedMotion \} from "\.\.\/lib\/motion\.ts";/u);
  assert.match(source, /data-motion=\$\{prefersReducedMotion\(\) \? "reduced" : "full"\}/u);
  assert.doesNotMatch(source, /backdrop-filter/u, "the component blurs nothing behind its cards");
  const keydowns = bound(template, "@keydown=").filter((handler): handler is (event: KeyboardEvent) => void => typeof handler === "function");
  assert.equal(keydowns.length, 1, "one keydown listener on the wrapper, not one per card");
  keydowns[0]!({ key: "Escape" } as KeyboardEvent);
  assert.deepEqual(log, ["key:Escape"], "Escape reaches the wrapper's handler");
});

test("with reduced motion asked for, the diagram draws the reduced data-motion", () => {
  vi.stubGlobal("window", { matchMedia: () => ({ matches: true }) });
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  try {
    const { html } = drawn(lane());
    assert.match(html, /class="factory-state-machine" role="group" aria-label="Agent State Machine" data-motion=reduced /u);
  } finally {
    vi.unstubAllGlobals();
  }
});

test("the element owns only what the operator opened, closes on Escape and gives focus back to its trigger", () => {
  assert.match(source, /@property\(\{ attribute: false \}\) lane: FactoryLane \| undefined = undefined;/u);
  assert.match(source, /@property\(\{ attribute: false \}\) decisions: readonly FactoryDecision\[\] = \[\];/u);
  assert.match(source, /@property\(\{ attribute: false \}\) artifacts: readonly FactoryArtifact\[\] = \[\];/u);
  assert.match(source, /@property\(\{ attribute: false \}\) busyDecisionId = "";/u);
  assert.match(source, /@property\(\{ attribute: false \}\) onAnswer\?: \(decisionId: string, optionId: string\) => void;/u);
  assert.match(source, /@state\(\) private selectedStateId: string \| undefined = undefined;/u);
  assert.match(source, /@state\(\) private selectedEdgeId: string \| undefined = undefined;/u);
  // Pressing the open card or badge again closes it, and opening one closes the other.
  assert.match(source, /#toggleState\(stateId: string\): void \{\s*if \(this\.selectedStateId === stateId\) \{\s*this\.#closeDetail\(true\);\s*return;\s*\}\s*this\.selectedStateId = stateId;\s*this\.selectedEdgeId = undefined;/u);
  assert.match(source, /this\.#triggerSelector = `\[data-state-id="\$\{escapeSelector\(stateId\)\}"\]`;/u);
  assert.match(source, /this\.#triggerSelector = `\.factory-state-machine__edge-count\[data-edge-id="\$\{escapeSelector\(edgeId\)\}"\]`;/u);
  // Opening puts the focus on the detail's close control; closing returns it to the trigger after the press.
  assert.match(source, /this\.#focusSelector = "\.factory-state-machine__detail-close";/u);
  assert.match(source, /queueMicrotask\(\(\) => this\.querySelector<HTMLElement>\(trigger\)\?\.focus\(\{ preventScroll: true \}\)\);/u);
  assert.match(source, /protected override updated\(\): void \{[\s\S]{0,800}?const selector = this\.#focusSelector;[\s\S]{0,300}?if \(selector\) this\.querySelector<HTMLElement>\(selector\)\?\.focus\(\{ preventScroll: true \}\);/u);
  // Opening a state brings its detail, which sits under the board, into view.
  assert.match(source, /this\.#revealDetail = true;/u);
  assert.match(source, /scrollIntoView\(\{ block: "nearest"/u);
  // Escape closes only an open detail, stops the key from reaching the page around it, and gives the focus back.
  assert.match(source, /#onKeydown = \(event: KeyboardEvent\): void => \{\s*if \(event\.key !== "Escape" \|\| \(this\.selectedStateId === undefined && this\.selectedEdgeId === undefined\)\) return;\s*event\.preventDefault\(\);\s*event\.stopPropagation\(\);\s*this\.#closeDetail\(true\);\s*\};/u);
  assert.match(source, /#closeDetail\(returnFocus: boolean\): void \{\s*if \(this\.selectedStateId === undefined && this\.selectedEdgeId === undefined\) return;/u);
  // A lane update drops a selection the new diagram no longer draws.
  assert.match(source, /if \(this\.selectedStateId !== undefined && !model\?\.states\.some\(\(state\) => state\.id === this\.selectedStateId\)\) \{\s*this\.selectedStateId = undefined;\s*this\.#triggerSelector = undefined;\s*\}/u);
  // The answer guard only forwards a real decision and option.
  assert.match(source, /#answer\(decisionId: string, optionId: string\): void \{\s*if \(!decisionId \|\| !optionId\) return;\s*this\.onAnswer\?\.\(decisionId, optionId\);\s*\}/u);
  // Rendering is the pure helper, and registration is guarded.
  assert.match(source, /override render\(\): TemplateResult \{\s*return renderFactoryStateMachine\(/u);
  assert.match(source, /if \(typeof customElements !== "undefined" && !customElements\.get\("hui-factory-state-machine"\)\) \{\s*customElements\.define\("hui-factory-state-machine", HuiFactoryStateMachine\);\s*\}/u);
  assert.equal(customElements.get("hui-factory-state-machine") !== undefined, true, "the element registered once on import");
});

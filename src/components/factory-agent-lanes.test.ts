/**
 * `<hui-factory-agent-lanes>` without a DOM: the pure `renderFactoryAgentLanes` markup read through the same
 * template-to-string harness the state-machine test uses, its presses and answers replayed through the handlers it was
 * given, and the element's own clock, open-detail and registration rules read from its source. Proves one lane per
 * agent, one block per attempt with its position and state, the hand-off curves, the Needs you count, the opened
 * block's detail and inline Approve/Reject (disabled while busy), bounded drawing, and no blur.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "vitest";
import type { FactoryDecision, FactoryLane, FactoryStageRun } from "../api/schema/factory.ts";
import {
  renderFactoryAgentLanes,
  type FactoryAgentLanesHandlers,
  type FactoryAgentLanesView,
} from "./factory-agent-lanes.ts";

const source = readFileSync(new URL("./factory-agent-lanes.ts", import.meta.url), "utf8");
const styles = readFileSync(new URL("../styles/factory.css", import.meta.url), "utf8");
const NOW = Date.parse("2026-12-17T12:00:00.000Z");
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();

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
        found.push({ at: (template.strings ?? []).slice(0, index + 1).join("").slice(-1200), handler: handler as () => void });
      }
    });
    for (const child of template.values) presses(child, found);
  }
  return found;
}

function handlers(log: string[]): FactoryAgentLanesHandlers {
  return {
    onToggleTask: (taskId) => log.push(`toggle:${taskId}`),
    onCloseTask: () => log.push("close"),
    onAnswer: (decisionId, optionId) => log.push(`answer:${decisionId}:${optionId}`),
    onKeydown: (event) => log.push(`key:${event.key}`),
  };
}

function run(id: string, stageId: string, attempt: number, patch: Partial<FactoryStageRun> = {}): FactoryStageRun {
  return {
    id,
    laneId: "lane-1",
    stageId,
    skill: `factory-${stageId}`,
    attempt,
    status: "passed",
    startedAt: ago(20),
    endedAt: ago(18),
    durationMs: 120_000,
    summary: `Attempt ${attempt} passed`,
    ...patch,
  };
}

function lane(overrides: Partial<FactoryLane> = {}): FactoryLane {
  return {
    id: "lane-1",
    title: "Ship the inbox",
    prompt: "Ship the inbox",
    group: "factory",
    repoDir: "/repo",
    cwd: "/repo",
    pipeline: {
      name: "default-sdlc",
      worktree: true,
      stages: [
        { id: "plan", skill: "factory-plan", route: "planner", maxRetries: 0 },
        { id: "implement", skill: "factory-implement", route: "worker", maxRetries: 0 },
        { id: "verify", skill: "factory-verify", route: "verifier", maxRetries: 3 },
      ],
    },
    status: "waiting_decision",
    currentStageId: "verify",
    stageRuns: [
      run("r-plan", "plan", 1, { startedAt: ago(20), endedAt: ago(18) }),
      run("r-impl", "implement", 1, { startedAt: ago(18), endedAt: ago(16) }),
      run("r-verify", "verify", 2, { status: "waiting_decision", startedAt: ago(6), endedAt: undefined, durationMs: undefined, summary: undefined, decisionId: "decision-1" }),
    ],
    loopEvents: [],
    loopCounts: {},
    verdicts: [],
    stageVisits: {},
    stageTimeMs: {},
    transitions: [],
    waitingDecisionId: "decision-1",
    worker: "local",
    workerPool: "default",
    createdAt: ago(30),
    updatedAt: ago(1),
    ...overrides,
  };
}

const DECISION: FactoryDecision = {
  id: "decision-1",
  laneId: "lane-1",
  stageId: "verify",
  loop: 1,
  kind: "escalation",
  priority: 10,
  header: { project: "factory", lane: "Ship the inbox", stage: "verify", loop: 1 },
  impact: { headline: "Both candidates pass.", detail: "Pick one to merge." },
  evidence: [],
  recommendations: undefined,
  options: [
    { id: "b", label: "Candidate B", recommended: true },
    { id: "a", label: "Abort", description: "Close the lane" },
  ],
  status: "open",
  createdAt: ago(5),
} as unknown as FactoryDecision;

function drawn(subject: FactoryLane | undefined, options: { decisions?: readonly FactoryDecision[]; view?: Partial<FactoryAgentLanesView> } = {}) {
  const log: string[] = [];
  const view: FactoryAgentLanesView = { now: NOW, ...options.view };
  const template = renderFactoryAgentLanes(subject, options.decisions ?? [], view, handlers(log));
  return { template, html: markup(template).replace(/\s+/gu, " "), log };
}

test("one list per agent, named with the agent, and one button per attempt naming agent, task, state and time", () => {
  const { html } = drawn(lane(), { decisions: [DECISION] });
  assert.match(html, /class="factory-agent-lanes" role="group" aria-label="Agent Lanes timeline"/u);
  assert.match(html, /<h4 class="factory-agent-lanes__title">Agents<\/h4>/u);
  assert.match(html, /<ul class="factory-agent-lanes__track" role="list" aria-label=Plan>/u);
  assert.match(html, /<ul class="factory-agent-lanes__track" role="list" aria-label=Verify>/u);
  assert.match(html, /aria-label=Plan, Plan · attempt 1, Done, 2m 00s · ended 18m ago/u);
  assert.match(html, /aria-label=Verify, Verify · attempt 2, Waiting for you, waiting for 6m 00s/u);
  assert.match(html, /data-task-id=r-verify data-agent-id=stage:verify data-status=waiting data-open=false aria-label=Verify, Verify · attempt 2, Waiting for you, waiting for 6m 00s aria-expanded=false/u);
  assert.match(html, /data-status=done[^>]*style=left:40%;width:6\.67%|style=left:40%;width:6\.67%/u, "the block sits at its real position in the window");
  assert.match(html, /aria-label="Agent Lanes timeline"[^>]*data-motion=full|data-motion=full/u);
});

test("the bar counts what waits for the operator politely, and hand-offs draw between the agents they pass to", () => {
  const { html } = drawn(lane(), { decisions: [DECISION] });
  assert.match(html, /role="status" aria-live="polite" data-needs=1><span class="factory-agent-lanes__needs-dot" aria-hidden="true"><\/span>1 needs you/u);
  assert.match(html, /class="factory-agent-lanes__handoff" data-testid="factory-agent-handoff" data-handoff-from=r-plan data-handoff-to=stage:implement d=M /u);
  assert.match(html, /data-handoff-from=r-impl data-handoff-to=stage:verify/u);
  assert.match(html, /<span class="factory-agent-lanes__tag" data-tone=waiting>Needs you<\/span>/u);
  assert.match(html, /<span class="factory-agent-lanes__tag" data-tone=idle>Idle<\/span>/u);
  assert.match(html, /Last 30m/u);
  assert.match(html, /class="factory-agent-lanes__tick" data-now=true style=left:100%>now</u);
});

test("opening a waiting block shows its detail with the decision's Approve and Reject and sends the derived options", () => {
  const { template, html, log } = drawn(lane(), { decisions: [DECISION], view: { openTaskId: "r-verify" } });
  assert.match(html, /aria-label=Verify, Verify · attempt 2, Waiting for you, waiting for 6m 00s aria-expanded=true aria-controls=factory-agent-lanes-detail/u);
  const detail = html.slice(html.indexOf('data-testid="factory-agent-lane-detail"'));
  assert.match(detail, /Both candidates pass\./u);
  assert.match(detail, /Pick one to merge\./u);
  assert.match(detail, /class="factory-agent-lanes__decision-approve" data-option-id=b @click=[\s\S]{0,160}?>Approve</u);
  assert.match(detail, /class="factory-agent-lanes__decision-reject" data-option-id=a @click=[\s\S]{0,160}?>Reject</u);
  assert.match(detail, /aria-label="Close task details"/u);
  const all = presses(template);
  const approve = all.find((press) => press.at.includes("factory-agent-lanes__decision-approve"));
  assert.ok(approve, "Approve is bound to a press");
  approve.handler();
  const reject = all.find((press) => press.at.includes("factory-agent-lanes__decision-reject"));
  assert.ok(reject, "Reject is bound to a press");
  reject.handler();
  const close = all.find((press) => press.at.includes("factory-agent-lanes__detail-close"));
  assert.ok(close, "Close is bound to a press");
  close.handler();
  // The three blocks draw in lane order before the detail's own controls, so the third press is Verify's block.
  const block = all[2];
  assert.ok(block && block.at.includes("style="), "the block itself opens its detail");
  block.handler();
  assert.deepEqual(log, ["answer:decision-1:b", "answer:decision-1:a", "close", "toggle:r-verify"]);
});

test("a busy decision rests both answers, and an attempt that settled shows what it did and where it handed off", () => {
  const busy = drawn(lane(), { decisions: [DECISION], view: { openTaskId: "r-verify", busyDecisionId: "decision-1" } }).html;
  assert.match(busy, /class="factory-agent-lanes__decision-approve" data-option-id=b disabled @click=[\s\S]{0,160}?>Approve</u);
  assert.match(busy, /class="factory-agent-lanes__decision-reject" data-option-id=a disabled @click=[\s\S]{0,160}?>Reject</u);

  const settled = drawn(lane(), { view: { openTaskId: "r-impl" } }).html;
  const detail = settled.slice(settled.indexOf('data-testid="factory-agent-lane-detail"'));
  assert.match(detail, /Implement · attempt 1/u);
  assert.match(detail, /Attempt 1 passed/u);
  assert.match(detail, /<ul class="factory-agent-lanes__detail-tools" aria-label="Tools used"><li>factory-implement<\/li><li>worker<\/li><\/ul>/u);
  assert.match(detail, /Hands off to Verify/u);
  assert.doesNotMatch(detail, /factory-agent-lanes__decision/u, "a settled attempt asks nothing");
});

test("a lane with attempts draws the same elements whether it holds one or five hundred of them", () => {
  const many = Array.from({ length: 500 }, (_, index) => run(`r-${index}`, index % 2 === 0 ? "implement" : "verify", index + 1, {
    startedAt: new Date(NOW - (500 - index) * 60_000).toISOString(),
    endedAt: new Date(NOW - (500 - index) * 60_000 + 30_000).toISOString(),
    durationMs: 30_000,
  }));
  const small = drawn(lane({ stageRuns: many.slice(0, 1), status: "running", waitingDecisionId: undefined }));
  const large = drawn(lane({ stageRuns: many, status: "running", waitingDecisionId: undefined }));
  assert.equal(large.html.split('class="factory-agent-lanes__block"').length - 1, 40, "at most forty blocks are drawn");
  assert.match(small.html, /factory-agent-lanes__block/u);
  assert.doesNotMatch(large.html, /r-0 data-agent-id/u, "the oldest attempts fall out of the window's tail");
});

test("the element keeps its own clock, closes on Escape and gives the focus back, and blurs nothing", () => {
  assert.match(source, /setInterval\(\(\) => \{/u, "the clock ticks while an attempt runs or waits");
  assert.match(source, /if \(!this\.lane\?\.stageRuns\?\.some\(\(run\) => run\.status === "running" \|\| run\.status === "waiting_decision"\)\) \{\s*this\.#stopClock\(\);/u);
  assert.match(source, /#stopClock\(\): void \{\s*if \(this\.#timer !== undefined\) clearInterval\(this\.#timer\);\s*this\.#timer = undefined;\s*\}/u);
  assert.match(source, /override disconnectedCallback\(\): void \{\s*super\.disconnectedCallback\(\);\s*this\.#stopClock\(\);\s*\}/u);
  assert.match(source, /#onKeydown = \(event: KeyboardEvent\): void => \{\s*if \(event\.key !== "Escape" \|\| this\.openTaskId === undefined\) return;\s*event\.preventDefault\(\);\s*event\.stopPropagation\(\);\s*this\.#closeTask\(\);\s*\};/u);
  assert.match(source, /queueMicrotask\(\(\) => this\.querySelector<HTMLElement>\(trigger\)\?\.focus\(\{ preventScroll: true \}\)\);/u);
  assert.match(source, /this\.#focusSelector = task\?\.decision && \(task\.approveOptionId \?\? task\.rejectOptionId\) !== undefined\s*\?\s*"\.factory-agent-lanes__decision-approve"/u, "a waiting block opens on its Approve");
  assert.match(source, /if \(typeof customElements !== "undefined" && !customElements\.get\("hui-factory-agent-lanes"\)\) \{\s*customElements\.define\("hui-factory-agent-lanes", HuiFactoryAgentLanes\);\s*\}/u);
  const lanesCss = styles.slice(styles.indexOf("the Agent Lanes timeline"));
  assert.doesNotMatch(lanesCss, /backdrop-filter/u, "no lane card blurs what is behind it");
  assert.match(lanesCss, /@media \(max-width: 520px\)[\s\S]*?factory-agent-lanes__names/u, "on a phone the names column shrinks to the initials");
  assert.match(lanesCss, /factory-agent-lanes__block\[data-status="waiting"\]/u, "a waiting block is amber");
});

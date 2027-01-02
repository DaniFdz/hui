/**
 * The Control Room's Outcomes section: what the ledger the gateway retains says the Factory did, drawn from
 * `GET /__hui/factory/outcomes` (`server/factory/outcomes.ts`) — the loop-backs per lane, escalation rate, verify red
 * rate, Arena outcomes, shepherd rounds, settled stage time and spend, above one compact row per pipeline with its
 * stages' attempts, failures and rates. A rate the ledger cannot compute is drawn as an em dash, never as zero; a
 * failed read says why above whatever aggregate the section still holds, and nothing is drawn while no aggregate
 * arrived and none failed.
 */
import { html, nothing, type TemplateResult } from "lit";
import type { FactoryOutcomePipeline, FactoryOutcomeStage, FactoryOutcomesResponse } from "../api/schema/factory.ts";
import { formatLoopDuration } from "../lib/factory/agent-loop.ts";
import { formatUsd } from "../lib/factory/task-lanes.ts";

/** A rate as a whole percent; a rate the ledger could not compute reads as an em dash. */
const percent = (rate: number | undefined): string => (rate === undefined ? "—" : `${Math.round(rate * 100)}%`);

/** A count with its unit in the singular or the plural. */
const countOf = (count: number, one: string, many = `${one}s`): string => `${count} ${count === 1 ? one : many}`;

/** A spend figure: `formatUsd` draws nothing for a zero, which is a real total here and reads `$0.00`. */
const spendOf = (costUsd: number): string => formatUsd(costUsd) || "$0.00";

/** A duration: the same compact `12s` / `2m 05s` the Agent Loop draws, and `0s` when nothing settled yet. */
const timeOf = (ms: number): string => formatLoopDuration(ms) || "0s";

export type FactoryOutcomesProps = {
  /** The aggregate the controller last read, or nothing while none arrived. */
  outcomes: FactoryOutcomesResponse | undefined;
  /** Why the last outcome read failed; empty while it succeeds. */
  error: string;
};

/** One pipeline row's summary sentence: its lanes, loops, rates, Arena outcomes, time and spend. */
function pipelineMeta(row: FactoryOutcomePipeline): string {
  return [
    countOf(row.lanes, "lane"),
    `${row.loopBacksPerLane === undefined ? "—" : row.loopBacksPerLane} loop-backs/lane`,
    `${percent(row.escalationRate)} escalated`,
    `${percent(row.verifyRedRate)} verify red`,
    countOf(row.shepherdRounds, "shepherd round"),
    `Arena ${row.arenaWinners} won · ${row.arenaSplits} split`,
    timeOf(row.timeMs),
    spendOf(row.costUsd),
  ].join(" · ");
}

/** One stage's line: what ran, how much of it settled failed, the loops it took and what it cost. */
function stageLine(stage: FactoryOutcomeStage): string {
  const parts = [countOf(stage.attempts, "attempt"), `${percent(stage.failedRate)} failed`];
  if (stage.loopBacks > 0) parts.push(countOf(stage.loopBacks, "loop-back"));
  if (stage.timeMs > 0) parts.push(timeOf(stage.timeMs));
  if (stage.costUsd > 0) parts.push(spendOf(stage.costUsd));
  return parts.join(" · ");
}

/** The totals over the lanes in scope and the pipeline rows under them. */
function outcomeFigures(outcomes: FactoryOutcomesResponse): TemplateResult {
  const verify = outcomes.verifyAttempts === 0
    ? "—"
    : `${percent(outcomes.verifyRedRate)} (${outcomes.verifyFailed} of ${outcomes.verifyAttempts})`;
  return html`<dl class="factory-outcomes__totals">
    <div class="factory-outcomes__figure">
      <dt>Loop-backs per lane</dt>
      <dd data-testid="factory-outcomes-loops">${outcomes.loopBacksPerLane === undefined ? "—" : outcomes.loopBacksPerLane}</dd>
    </div>
    <div class="factory-outcomes__figure">
      <dt>Escalation rate</dt>
      <dd data-testid="factory-outcomes-escalation">${percent(outcomes.escalationRate)}</dd>
    </div>
    <div class="factory-outcomes__figure">
      <dt>Verify red rate</dt>
      <dd data-testid="factory-outcomes-verify">${verify}</dd>
    </div>
    <div class="factory-outcomes__figure">
      <dt>Shepherd rounds</dt>
      <dd data-testid="factory-outcomes-shepherd">${outcomes.shepherdRounds}</dd>
    </div>
    <div class="factory-outcomes__figure">
      <dt>Arena</dt>
      <dd data-testid="factory-outcomes-arena">${outcomes.arenaWinners} won · ${outcomes.arenaSplits} split</dd>
    </div>
    <div class="factory-outcomes__figure">
      <dt>Stage time</dt>
      <dd data-testid="factory-outcomes-time">${timeOf(outcomes.timeMs)}</dd>
    </div>
    <div class="factory-outcomes__figure">
      <dt>Spend</dt>
      <dd data-testid="factory-outcomes-spend">${spendOf(outcomes.costUsd)}</dd>
    </div>
  </dl>
  ${outcomes.pipelines.length === 0
    ? html`<p class="factory-outcomes__empty" role="status" data-testid="factory-outcomes-empty">No lane has run yet.</p>`
    : html`<ul class="factory-outcomes__pipelines">
        ${outcomes.pipelines.map((row) => html`<li class="factory-outcomes__pipeline" data-testid="factory-outcomes-pipeline"
          data-pipeline=${row.pipeline}>
          <span class="factory-outcomes__pipeline-name">${row.pipeline}</span>
          <span class="factory-outcomes__pipeline-meta">${pipelineMeta(row)}</span>
          <ul class="factory-outcomes__stages">
            ${row.stages.map((stage) => html`<li class="factory-outcomes__stage" data-testid="factory-outcomes-stage"
              data-stage=${stage.stageId}>
              <span class="factory-outcomes__stage-name">${stage.stageId}</span>
              <span class="factory-outcomes__stage-figures">${stageLine(stage)}</span>
            </li>`)}
          </ul>
        </li>`)}
      </ul>`}`;
}

/** The Outcomes section: the totals over every lane in scope, then one row per pipeline with its stages, with a
 * failed read's reason drawn above them so an old aggregate is never passed off as the newest figures. */
export function renderFactoryOutcomes(props: FactoryOutcomesProps): TemplateResult | typeof nothing {
  const outcomes = props.outcomes;
  if (!outcomes && !props.error) return nothing;
  return html`<section class="factory-outcomes" data-testid="factory-outcomes">
    <header class="factory-section__head">
      <h2 class="factory-section__title">Outcomes</h2>
      ${outcomes ? html`<span class="factory-section__count" data-testid="factory-outcomes-count">${countOf(outcomes.lanes, "lane")}</span>` : nothing}
    </header>
    ${props.error ? html`<p class="factory-error" role="alert" data-testid="factory-outcomes-error">${props.error}</p>` : nothing}
    ${outcomes ? outcomeFigures(outcomes) : nothing}
  </section>`;
}

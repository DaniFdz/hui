/**
 * Turns a run's replicates into a scorecard and applies the pre-registered prune rule. The rule is fixed here, in
 * code, before any model call: it is what decides which text survives, so it must not be a judgement made after
 * seeing the numbers.
 *
 * The rule:
 *   - Adopt B (pruned) over C (minimal) only if median(B) >= median(C) + 2.0 and no B replicate scores below
 *     C's median. Otherwise the smaller set, C, wins.
 *   - Adopt A (full) over B only if median(A) >= median(B) + 2.0. Otherwise the smaller set, B, wins.
 *   - Ties and shortfalls always resolve to the smaller text set.
 *   - Separately, an instruction file that no A replicate opened is flagged for deletion regardless of score.
 */
import type { Grade, Leak } from "./grade.ts";

export type Row = { condition: string; task: string; index: number; grade?: Grade; leak?: Leak; error?: string; ms: number };
export type Run = { base: string; model: string; judge: string; results: Row[] };

export const MARGIN = 2.0;

export function median(values: number[]): number {
  if (values.length === 0) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[middle - 1]! + sorted[middle]!) / 2 : sorted[middle]!;
}

type Standing = { condition: string; scores: number[]; median: number; errors: number };

export function standings(run: Run): Standing[] {
  const byCondition = new Map<string, Row[]>();
  for (const row of run.results) byCondition.set(row.condition, [...(byCondition.get(row.condition) ?? []), row]);
  return [...byCondition.entries()]
    .map(([condition, rows]) => {
      const scores = rows.filter((row) => row.grade).map((row) => row.grade!.total);
      return { condition, scores, median: median(scores), errors: rows.filter((row) => row.error).length };
    })
    .sort((a, b) => a.condition.localeCompare(b.condition));
}

/** The pre-registered comparisons. `null` means a condition did not run. */
export function decide(run: Run): { bOverC: boolean | null; aOverB: boolean | null; keep: string } {
  const found = standings(run);
  const get = (id: string) => found.find((standing) => standing.condition === id);

  const bOverC = () => {
    const b = get("B");
    const c = get("C");
    if (!b || !c || b.scores.length === 0 || c.scores.length === 0) return null;
    const margin = b.median >= c.median + MARGIN;
    const noReplicateBelow = b.scores.every((score) => score >= c.median);
    return margin && noReplicateBelow;
  };

  const aOverB = () => {
    const a = get("A");
    const b = get("B");
    if (!a || !b || a.scores.length === 0 || b.scores.length === 0) return null;
    return a.median >= b.median + MARGIN;
  };

  const overB = aOverB();
  const overC = bOverC();
  const keep = overB === true ? "A" : overC === true ? "B" : "C";
  return { bOverC: overC, aOverB: overB, keep };
}

/** Instruction files no A replicate opened: they sat in the prompt and were never read. */
export function unread(run: Run): { path: string; present: number; opened: number }[] {
  const aRows = run.results.filter((row) => row.condition === "A" && row.leak);
  const paths = new Set<string>();
  for (const row of aRows) for (const path of row.leak!.present) paths.add(path);
  return [...paths].sort().map((path) => ({
    path,
    present: aRows.filter((row) => row.leak!.present.includes(path)).length,
    opened: aRows.filter((row) => row.leak!.openedInstruction.includes(path)).length,
  }));
}

const fmt = (value: number) => (Number.isNaN(value) ? "-" : value.toFixed(1));

export function report(run: Run): string {
  const found = standings(run);
  const decision = decide(run);
  const lines: string[] = [];

  lines.push(`# Instruction ablation — ${run.base.slice(0, 7)}`, "");
  lines.push(`Agent \`${run.model}\`, judge \`${run.judge}\`.`, "");

  lines.push("## Scorecard", "");
  lines.push("| Condition | Replicates | Scores | Median | Failed runs |", "| --- | --- | --- | --- | --- |");
  for (const standing of found) {
    lines.push(`| ${standing.condition} | ${standing.scores.length} | ${standing.scores.join(", ") || "-"} | ${fmt(standing.median)} | ${standing.errors} |`);
  }
  lines.push("");

  lines.push("## Per replicate", "");
  lines.push("| Condition | # | Total | Probes | Shape | Judge | Seconds |", "| --- | --- | --- | --- | --- | --- | --- |");
  for (const row of [...run.results].sort((a, b) => `${a.condition}${a.index}`.localeCompare(`${b.condition}${b.index}`))) {
    if (!row.grade) {
      lines.push(`| ${row.condition} | ${row.index} | failed | - | - | - | ${Math.round(row.ms / 1000)} |`);
      continue;
    }
    const probes = row.grade.automated.reduce((sum, check) => sum + check.earned, 0);
    const shape = row.grade.shape.reduce((sum, check) => sum + check.earned, 0);
    lines.push(`| ${row.condition} | ${row.index} | ${row.grade.total}/${row.grade.max} | ${probes} | ${shape} | ${row.grade.judge.earned} | ${Math.round(row.ms / 1000)} |`);
  }
  lines.push("");

  lines.push("## Leak audit — instruction text actually opened", "");
  lines.push("| File | Present in A | Opened in A |", "| --- | --- | --- |");
  for (const entry of unread(run)) lines.push(`| \`${entry.path}\` | ${entry.present} | ${entry.opened} |`);
  lines.push("");

  lines.push("## Pre-registered decision", "");
  lines.push(`- B over C: ${decision.bOverC === null ? "not run" : decision.bOverC ? "adopted" : "rejected"} (needs +${MARGIN} and no B replicate below C's median)`);
  lines.push(`- A over B: ${decision.aOverB === null ? "not run" : decision.aOverB ? "adopted" : "rejected"} (needs +${MARGIN})`);
  lines.push(`- **Keep: ${decision.keep}**`, "");

  const neverOpened = unread(run).filter((entry) => entry.opened === 0 && entry.present > 0);
  if (neverOpened.length > 0) {
    lines.push("## Flagged for deletion — never opened in any A replicate", "");
    for (const entry of neverOpened) lines.push(`- \`${entry.path}\``);
    lines.push("");
  }
  return lines.join("\n");
}

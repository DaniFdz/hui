# Runbook: hillclimb

One measurable thing improves against a target, over many attempts, without
breaking what must keep working.

**Pick it when** the spec sets a metric and a target that one change is unlikely
to reach — median startup, decode speed, a payload that must halve — and the work
is a series of measured attempts. A single cost to remove is `perf-issue.md`.

1. **Name the metric, the direction that counts as better, and a stop predicate**
   that pairs a target with a floor on attempts, so a lucky early win cannot end
   the run ("median under 400 ms, and at least ten attempts").
   Proof: the predicate, verbatim, in `report.md` and `memory_notes`.
2. **Build the harness before the first change and prove it can tell cases
   apart.** It prints the sample count and the work done, and emits a median of N
   samples rather than one run. Freeze it once it discriminates.
   Proof: the harness path, the command, and two contrasting workloads it
   separates.
3. **Record the baseline and a green run of the regression gate** — the tests that
   must keep passing — before any change. Without both numbers there is no
   experiment.
   Proof: two `checks` entries, the baseline and the gate.
4. **Keep the decision log in `report.md`:** id, hypothesis, change, before,
   after, delta, gate, verdict (kept or reverted), note. The rows a later attempt
   must not retry go in `memory_notes`, which the Leader hands the next run; the
   log never goes into the diff.
   Proof: the log rows, one per attempt.
5. **Ground each hypothesis in a mechanism, not a guess** — what is slow and why,
   in one sentence — and order them by expected size.
   Proof: the hypothesis with its mechanism.
6. **One hypothesis per attempt.** Change only what it names, measure before and
   after with the frozen harness, run the gate, and keep only a move past noise
   with the gate green. Revert anything else in full rather than half-fixing.
   Proof: the before and after numbers, the gate's exit, and the keep-or-revert
   decision.
7. **Push past the first plateau.** Several rejects in a row means change
   category, combine near misses, or reread the source. Correctness and simplicity
   outrank the number, and a win that breaks behaviour is reverted.
   Proof: the plateau, and what you changed after it.
8. **Stop when the predicate is met**, or when the remaining ideas cost more than
   they return. Never relax the predicate to meet it.
   Proof: the predicate against the final number.

## Finish

`status: ok` when the predicate holds with the gate green, `failed` when a gate is
red, `blocked` when the harness cannot run in the lane. Report the metric and
target, baseline to final with the delta, attempts kept and reverted, each
accepted fix on one line, and the best idea left untried.

# Runbook: performance issue

The behaviour stays; the cost goes down, once. A performance change without a
number is a style change.

**Pick it when** the spec names one measurable cost to bring down — bytes, rows,
frames, milliseconds — and a single fix is expected to do it. For a metric driven
over many attempts against a target, that is `hillclimb.md`.

1. **Measure the baseline first, on the built app rather than the dev server.**
   Record the number, its unit and the command that produced it, on a slow link
   when the cost is something a session or a list sends.
   Proof: one `checks` entry for the baseline command, with the number quoted in
   `report.md`.
2. **Name what limits the number** before touching code: bytes that must move,
   requests, frames redrawn, rows built, event-loop time. A ceiling claimed
   without a run is a guess.
   Proof: one sentence naming the limit and the run that shows it.
3. **Find the cost, not the suspect.** Profile or count before you edit; the hot
   line is usually not where the code looks slow. A large profile is reduced by an
   `explorer` child the Leader spawns.
   Proof: the profile path and the hot frames, or the counter you added.
4. **State the theoretical floor.** Bytes that must move, rows that must be read,
   frames that must draw. A result far above the floor means the search is not
   finished.
   Proof: the floor and the gap, in the same unit as the baseline.
5. **Change one thing and re-measure**, same command, same conditions, twice, so
   noise cannot be mistaken for improvement. Apply the mantras in order and stop
   at the first that meets the target: do not do it, do not do it again, do it
   less, do it later, do it when nobody is looking, do it concurrently, do it
   cheaper.
   Proof: baseline and after, both with units, and the delta.
6. **Check the performance rules the path owns.** A fix that breaks one is not a
   fix; a new kind of slowness adds a rule and a test at the boundary that owns
   it.
   Proof: the rule and its enforcing test.
7. **Prove nothing else moved:** the functional tests, the typecheck and the
   build still pass. A payload or a query that got cheaper but wrong is a
   regression with a nice graph.
   Proof: every command with its exit.
8. **Record the cost you left** as a `followups` entry, with the number it would
   buy.

## Finish

`status: ok` when the after-number meets the target with the gates green,
`failed` when a gate is red, `blocked` when the measurement cannot be taken where
the lane runs. The before and after numbers belong in `report.md` in full; one
primary number is what the pull request will quote.

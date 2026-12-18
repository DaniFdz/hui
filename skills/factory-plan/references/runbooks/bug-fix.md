# Runbook: bug fix

Something behaves wrongly and a reproduction can be written. The order matters:
a fix without a reproduction is a guess that happens to compile.

**Pick it when** the spec names a wrong behaviour and there is a surface that
shows it — a screen, a route, a command, a failing test.

1. **Reproduce on the surface a person sees, not a proxy.** A UI defect runs in
   the launched app and is driven with the browser tool; a gateway defect runs
   through the real route; a unit-level defect starts as a failing test. Ask for
   the surface to be reached another way only with the reason it cannot be driven.
   Proof: the failing output, and the journey or command that produced it.
2. **Write the failing case before the fix**, at the boundary that owns the
   behaviour. It must fail at the current commit for the reason you diagnosed.
   Proof: one `checks` entry for the red run and one for the green run, with the
   same `cmd`.
3. **Find the owning boundary.** Read the module header and the caller above the
   failure. The bug belongs where the invariant is owned, not where it surfaced.
   Proof: the `file:line` and one sentence naming the first place the system went
   wrong.
4. **Confirm the mechanism, not the symptom.** Form two or three candidate
   hypotheses, then eliminate by binary search with a run each.
   Proof: each hypothesis with the run that killed it or kept it.
5. **Fix at that boundary, as small as the cause.** A drive-by refactor inside a
   bug fix hides the regression the diff should show.
   Proof: the diff's file list.
6. **Look for siblings:** is the same wrong assumption in the neighbouring call
   site? Fix it there only when it is the same defect; otherwise it is a
   follow-up.
   Proof: the sibling list with each one's disposition.
7. **Prove nothing else moved:** the reproduction now passes, the module's own
   tests pass, typecheck passes, and the build when the change reaches it.
   Proof: every command with its real exit code.
8. **For a user-visible defect, add the shared proof** the repository requires for
   a visible change — the use case and its shared test — and run it.
   Proof: the use case's id and the run's result.
9. **Record what you deliberately left** as `followups`: the related defect, the
   check you could not make deterministic.

## Finish

`status: ok` when the reproduction passes and the checks are recorded, `failed`
when a check you were asked to make pass is still red, `blocked` when the surface
cannot be reached at all — a credential or a service the lane does not hold —
with `blocked_by` naming it.

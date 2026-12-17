# Runbook: refactoring

The behaviour must not change; only the shape may.

**Pick it when** the spec asks for the same behaviour in a better structure —
fewer layers, one owner for one thing, a dead abstraction gone — and nothing a
person does should be different afterwards.

1. **Pin the behaviour first.** Name the tests that prove what the code does now
   and run them green before touching anything. An area with no coverage gets the
   pin written now, and that test is part of this lane's deliverable.
   Proof: the pin's path and the command that runs it green.
2. **Write down the contract the pin holds**, in one paragraph, so a later diff
   can be measured against it.
   Proof: the paragraph in `report.md`, quotable in the pull request.
3. **Name the missing structure and the target shape** — module layout, types,
   call graph, as if built today — and the branches or invalid states it deletes.
   A reshape that crosses a function boundary is worth handing to the Leader for a
   second design before you start.
   Proof: the target shape and what it removes.
4. **Subtract before adding:** dead exports, unused parameters, one-caller
   wrappers, orphaned tests. They are part of the refactor, not a follow-up.
   Proof: the deleted lines as a number and the pin still green.
5. **Change one structural thing at a time**, pin green between them, and migrate
   every caller in the same change. No compatibility shims, no old and new paths
   side by side.
   Proof: one commit-sized step per entry, each with the pin's result.
6. **Keep the public surface still.** A refactor that changes a payload, a route,
   a persisted format or a setting name is a feature change in disguise: stop and
   escalate it to the Leader instead of shipping it inside a rename.
   Proof: the surface diff, or the escalation.
7. **Re-run the same tests on the artifact, not on the compiler:** the focused
   tests, typecheck, and the build. Spot-check every rename against the files,
   since strings, prose and back-references get missed.
   Proof: each command with its exit, and the rename check.
8. **Do not argue style in the report.** A shape you disagree with but did not
   change is a `nit` finding, not work.

## Finish

`status: ok` when the pin is green and the reader-load delta is stated (layers,
wrappers and mutable scope before and after), `failed` when the pin is red,
`blocked` when the change turns out to move the public surface. Say plainly that
no behaviour changed, or name what did and where it moved.

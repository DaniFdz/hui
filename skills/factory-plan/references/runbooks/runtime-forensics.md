# Runbook: runtime forensics

A live process is behaving badly and the cause is only visible while it runs.
Capture a real signal from a process you can start, reduce it, and prove the
mechanism. The deliverable is a diagnosis, not a fix.

**Pick it when** something is slow, leaking, spinning or dying in a process the
lane can run: the gateway, a worker host, the page. When the only evidence is an
artifact somebody handed over, that is `trace-forensics.md`.

1. **Start the process under the capture, in the lane's worktree**, and keep the
   output inside the lane's run directory:
   `node --cpu-prof --cpu-prof-dir=<dir> bin/hui.mjs gateway run` for a profile,
   `--heapsnapshot-signal=SIGUSR2` for a heap, `node --trace-gc` for pauses, and
   the browser tool's console and performance entries for a page.
   Proof: the command line and each artifact's path, format and size.
2. **Drive the symptom while the capture records:** the route, the journey, the
   payload, the number. A capture of an idle process proves nothing, so if the
   symptom does not reproduce under the capture, say that instead of reasoning
   from it.
   Proof: the reproduction command or journey with its output.
3. **Reduce before reading source:** peaks by self time, the retainer chain from
   the leaked object, the loop firing without input, the GC pause pattern. A
   large profile is parsed by an `explorer` child the Leader spawns; the lead
   keeps only the reduced finding.
   Proof: the finding in one paragraph and the query that produced it.
4. **Reach a queryable shape** when the artifact is large: one row per sample,
   frame or node into NDJSON or sqlite, then query it instead of paging it.
   Proof: the script path and the query.
5. **Prove the mechanism before believing it:** one temporary instrumentation
   line, a paired capture, or a small repro against the real process. A frame
   with no source mapping is not yet a diagnosis.
   Proof: the run that confirms or kills the mechanism.
6. **Map the finding back to source:** the symbol and the line that allocates,
   schedules or blocks.
   Proof: `file:line` and the frame that reached it.
7. **Hand back the diagnosis, not a fix.** When the spec asked for the fix too,
   the Leader loops this lane to implement with your finding as the brief;
   otherwise it becomes a follow-up routing to `bug-fix.md` or `perf-issue.md`.
   Proof: the route taken, or `none`.
8. **Name every artifact path** you left in the lane's run directory, and
   nothing outside it.
   Proof: the artifact list.

## Finish

`status: ok` when the mechanism is proven, or when the strongest hypothesis is
labelled as one with the capture that would settle it. `blocked` with
`blocked_by` when the process cannot be started where the lane runs.
`memory_notes` carries the one fact about this system that the profile taught.

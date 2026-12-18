# Runbook: trace forensics

The evidence is a captured artifact — a profile, a heap snapshot, a log export,
a HAR, a session transcript, a crash report — and the process that produced it
is gone. You read the dataset; you do not re-run the workload and you do not
theorize from source.

**Pick it when** the lane is handed a capture, or when a live process cannot be
started where the lane runs but its output can be read. When the process is
here and can be instrumented, that is `runtime-forensics.md`.

1. **Inventory the artifact before interpreting it:** what instrument produced
   it, at which revision, its format, its size, the time span it covers, and what
   it cannot contain.
   Proof: the inventory paragraph in `report.md`.
2. **Freeze it.** A handover is a fixed dataset: copy it into the lane's run
   directory, record its checksum, and never edit the original.
   Proof: the copy's path and checksum.
3. **Reduce it to a queryable shape:** one row per event, request, frame or node
   into NDJSON or sqlite (or `jq` over NDJSON), then query.
   Proof: the script path and the query.
4. **Find the interval that shows the symptom.** Name the boundary times and what
   changed at each — the first slow request, the frame that repeated, the error
   that started the cascade.
   Proof: the timeline with times and the event identifiers.
5. **Read it against the right revision.** The capture names a version, a tag or
   a commit: check it out in your head with `git log --oneline -1 <ref>` before
   quoting lines. A trace read against another revision is a story.
   Proof: the ref and the lines it fixes in place.
6. **Separate what the artifact shows from what you infer.** One capture is the
   strongest hypothesis, not a confirmed cause; name the capture that would
   settle it and whether this lane can take it.
   Proof: the sentence naming which of the two it is.
7. **Answer, then route.** A cause becomes a follow-up to `bug-fix.md` or
   `perf-issue.md`, or the Leader loops this lane to implement when the spec asked
   for the fix too.
   Proof: the follow-up title or the route taken.
8. **Say plainly what the artifact cannot show.** When the interval that matters
   is truncated or absent, stop there rather than reasoning past it.
   Proof: `status: blocked` with `blocked_by` naming the missing capture.

## Finish

`artifacts` lists the frozen copy, the reduced dataset and any diff of paired
captures. `memory_notes` carries where such captures come from in this repository
— an operator's export, a CI job, a support bundle — so the next lane finds one
without asking.

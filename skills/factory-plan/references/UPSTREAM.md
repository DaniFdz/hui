# Provenance

The runbooks in `runbooks/` and parts of `skills/factory-pr/SKILL.md` and
`skills/factory-shepherd/SKILL.md` are **adapted**, not vendored, from Lauren
Tan's pstack `poteto-mode` playbooks in
[cursor/plugins](https://github.com/cursor/plugins) — the twenty-two playbooks
this repository carries in `staff/skills/chief-mode/playbooks/`. The original
[MIT license](LICENSE) (Copyright (c) 2026 Lauren Tan) is retained. The
adaptation is made from the copy carried here rather than a pinned upstream
revision, so no commit is cited.

Adapting meant rewriting each playbook into the Software Factory's node contract,
which is different in four ways: a node is handed a **brief** by its Lane Leader
and owns one stage of one lane; its evidence goes into the **`report.md`** and
**`state.yaml`** it writes, in the shape `server/factory/manifest.ts` validates;
a question the upstream playbook would put to a human is raised through
**`factory_escalate`** to the **Leader**, which answers it or turns it into a
decision card for the operator; and the **Leader spawns the subagents**, opens and
commits the pull request and records the verdict. A runbook therefore never asks,
decides, merges or invents a verdict — it states the order of work and the proof
each step has to leave behind. Prose was cut to that: each runbook is a short page
with when to pick it and numbered steps.

`documentation.md` and `figure-it-out.md` are HUI's own, not upstream: the first
has no pstack equivalent that survives the rewrite, and the second is this
repository's fallback rather than a port of pstack's `figure-it-out` skill.

## The twenty-two playbooks

### Thirteen runbooks in `runbooks/`

Twelve upstream playbooks; `forensics` is split into the live and the captured
case because a lane can instrument a process or only read a handover, never both.

| Upstream playbook | Here | What the adaptation changed |
| --- | --- | --- |
| `investigation` | `runbooks/investigation.md` | The cited answer lands in `report.md`; explorers are requested from the Leader; an incidental defect becomes a `followups` entry. |
| `forensics` | `runbooks/runtime-forensics.md` | Live captures only, taken from the lane's own process inside its worktree; the finding routes back to the Leader, never to a fix of its own. |
| `forensics` | `runbooks/trace-forensics.md` | The captured-artifact half: freeze the handover, read it against the revision it names, and say what it cannot show. |
| `eval` | `runbooks/eval.md` | One arm runs in the lane; further arms are a fan-out the Leader owns, and promoting the variant is the Leader's verdict. |
| `bug-fix` | `runbooks/bug-fix.md` | Reproduction on the surface a person sees, the failing command recorded as two checks, the shared proof the repository requires for a visible change. |
| `feature` | `runbooks/feature.md` | A design fork is escalated to the Leader rather than chosen silently; the slice must land alone. |
| `refactoring` | `runbooks/refactoring.md` | The behaviour pin is the proof, and moving the public surface stops the lane. |
| `perf` | `runbooks/perf-issue.md` | Renamed for the one measured cost it removes, kept distinct from `hillclimb`. |
| `hillclimb` | `runbooks/hillclimb.md` | The decision log lives in `report.md` and the rows a later attempt must not retry travel in `memory_notes`, since each attempt is a fresh node. |
| `visual-parity` | `runbooks/visual-parity.md` | Captures become lane artifacts the pr node attaches and never commits; a wrong reference is escalated, not edited. |
| `prototype` | `runbooks/prototype.md` | No throwaway in `/tmp`: a prototype lane is PR-shaped, its draft pull request carries the sketch and the record, and it ends merged or closed by the operator. |
| `multi-phase-plan` | `runbooks/multi-phase-plan.md` | Mapped onto the Factory split rule: this lane delivers phase one and `followups` carry the rest. |
| `authoring-a-skill` | `runbooks/authoring-a-skill.md` | Frontmatter is name and description only, and the proof is a validator and a path check rather than a pull request the node opens itself. |

### Three folded into the node skills

| Upstream playbook | Folded into | What survived |
| --- | --- | --- |
| `opening-a-pr` | `skills/factory-pr/SKILL.md` | Branch and commit preparation, the description from the repository's template carrying the Factory's evidence, always a draft, attachments via `gh pr edit --attach` never committed, update on loop-back on the same branch. |
| `babysit` | `skills/factory-shepherd/SKILL.md` | One detached watcher per pull request, re-armed when dead, mechanical rebases and retries done in the lane, reviews and design objections handed to the Leader, mechanical work kept off the operator. |
| `shipping` | `skills/factory-shepherd/SKILL.md` | The operator-approval boundary, the merge-after-approval flow, reading the forge's merge state back instead of trusting a green list, and a lane that ends only when the pull request is merged. |

### Six carried forward to PR 3

Not implemented in PR 2, and not shipped as runbooks: they describe work a Lane
Leader or the engine does across lanes, not one node's stage. They belong to the
Lane Leader skill and the engine notes in PR 3.

- `autonomous-run` — driving one task to a predicate without stopping.
- `autopilot-full` — a queue of pull requests run through to merged.
- `autopilot-stack` — a queue built and verified, then handed to the operator.
- `session-pickup` — resuming a prior session's in-flight work.
- `pause-safely` — suspending work so a cold start can resume it.
- `worktree-cleanup` — reclaiming disk from merged or abandoned worktrees.

### The twenty-second

`orchestrate` — running a standing program of many pull requests and few human
turns — is not bundled at all: the Factory engine and the Lane Leader already
encode it (the ledger, one owner per pull request, three levels at most, never
relaying status between agents), so a runbook beside them would only restate the
contract that enforces it.

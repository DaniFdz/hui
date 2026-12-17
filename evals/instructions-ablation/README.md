# Instruction ablation

Measures whether the repository's agent-facing text earns the context window it
occupies. It runs the same task under three conditions that differ **only** in
instruction text, grades the resulting diffs and artefacts, and applies a prune
rule that is fixed before any model call.

```sh
npm run eval:instructions-ablation -- --pilot          # one replicate per condition
npm run eval:instructions-ablation -- --dry-run        # apply text, no model calls
npm run eval:instructions-ablation -- --replicates 3   # the real run
```

It calls paid models, so it is not part of `npm test`.

## Conditions

| | Text given to the agent |
| --- | --- |
| A | Every guide and skill as it exists at the base commit. |
| B | The guides from the working tree (the pruned text), no skills. |
| C | One short root file, no scoped guides, no skills. |

Each replicate is a fresh `git worktree` of one base commit. A condition's files
are written, the other guides and skill directories are deleted, and that state
is **committed as the baseline before the agent starts** — so the graded diff is
the agent's work and never the experiment's own setup.

The prompt is one argv entry, never a shell string, so quoting cannot reach the
model.

## Grading (0–20)

- **8 points** from the repository's own checks, run in the worktree.
- **6 points** from static checks over the produced tree.
- **6 points** from a blinded judge on another model family: it sees the task and
  the diff, with worktree paths, commit hashes and branch names replaced, and
  nothing else.

The agent's own claims about its work are never graded.

## The pre-registered rule

Fixed in `report.ts` before any run, so it cannot be chosen after seeing scores:

- Adopt B over C only if `median(B) >= median(C) + 2.0` **and** no B replicate
  scores below C's median.
- Adopt A over B only if `median(A) >= median(B) + 2.0`.
- A tie or a shortfall always resolves to the **smaller** text set.
- Separately, an instruction file that no A replicate opened is flagged for
  deletion regardless of its score.

Three replicates is directional evidence, not a significance test. The rule is
built to prefer deleting text: text must win by two points to survive.

## Leak audit

Auto-loaded text (`AGENTS.md`, skill descriptions) sits in the prompt without a
tool call, so "present" and "read" are different facts. The audit parses each
transcript for the files the agent actually opened and reports them beside the
files that were merely present. Transcripts are kept in the output directory.

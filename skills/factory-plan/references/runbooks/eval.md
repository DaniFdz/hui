# Runbook: eval

You own the experiment: frame it, blind it, run it, read it. An eval settles how
a change to prose an agent reads, or to a model route, changes what an agent
does — the kind of change no unit test can prove.

**Pick it when** the lane changes a skill, a playbook, an instruction file or a
model route, or when a choice between two ways of saying the same thing is the
question. When a test can prove the change, this is `bug-fix.md` or
`feature.md`.

1. **Frame the variant and what counts as success.** Write a rubric of three to
   six concrete criteria for the judge only, and hold it back from every
   candidate.
   Proof: the rubric path, outside every candidate directory.
2. **Sanitize what a candidate sees.** No `eval`, `test`, `judge`, `rubric`,
   `score`, `candidate`, `benchmark` or `arena` in a directory, file or prompt it
   reads; use project-shaped names; never say other candidates exist.
   Proof: a listing of each candidate's directory and prompt.
3. **Write one organic prompt** — what the operator would type — stating the goal
   and never the measurement. Every arm gets the same prompt, the same fixture
   state and its own copy of the tree.
   Proof: the prompt file and the fixture setup command.
4. **Run the arms.** You run one arm yourself in the lane's worktree; more than
   one is a fan-out the Leader owns, so ask for it in one request with a model
   route per arm, spread across families where the routes offer more than one.
   Record the route and provider per arm.
   Proof: one row per arm naming its route and how it ran.
5. **Judge blind, on a different family from every arm.** It sees the rubric and
   the outputs by label, never a model name, a route or an arm number.
   Proof: its per-criterion scores and its recommended arm.
6. **Verify chain-following from the transcripts, not the self-report:** the
   files an arm actually opened and the shape of what it produced.
   Proof: the file list per arm.
7. **Read every output yourself** and compare with the judge. A disagreement
   means an ambiguous rubric or a bias; say which and why.
   Proof: the synthesis in `report.md`.
8. **When the harness is the deliverable it is the lane's change:**
   `evals/<name>/` with cases, a runner, a grader and a grade test, wired to an
   npm script the repository already documents that way.
   Proof: the script name and its test command with its exit.

## Finish

`status: ok` when every arm ran and you read the outputs, `failed` when a check
the harness owns is red, `blocked` when an arm's route or a judge's model is not
available to the lane. Promoting the variant is the Leader's verdict, never
yours: say what you would promote and why, and leave the decision in the ledger.

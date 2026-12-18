# Runbook: documentation

The deliverable is a document a person follows. A documentation lane is
**PR-shaped** like a prototype: the change is pages, its proof is a build and a
resolve check, and the lane ends when its draft pull request is merged or closed
by the operator.

**Pick it when** the spec asks for prose a reader uses — a guide, a reference
page, a README section, a contribution rule — and no behaviour changes with it.

1. **Name the reader and the decision the page changes:** the person and the thing
   they must be able to do afterwards. A page that changes no decision is a page
   nobody will read.
   Proof: one sentence naming the reader and their path.
2. **Find the document that already owns it.** Onboarding and rules belong in the
   root guides and the nearest scoped guide, the reference in the docs directory,
   a product decision in the spec, a module's own contract in its header. Extend
   the owner and link from elsewhere; a second copy of the same rule is the defect
   this runbook exists to prevent.
   Proof: the owner file, and the files that pointed at it.
3. **Keep it out of a new root Markdown file.** A root document is a project-wide
   contract, never one task's notes; a run's plan stays in the lane's run
   directory.
   Proof: the file list of the change.
4. **Write the smallest edit that makes the reader's path work:** the command they
   run, the file they edit, the state they should see afterwards, with the exact
   output where output matters.
   Proof: each instruction traced to a command or path that exists.
5. **Build and check what the change touches:** the repository's build when the
   documents ship inside it, the documentation tests it keeps, and a link or
   anchor check when it adds cross-references.
   Proof: each command with its exit.
6. **Look at the rendered result** when the page is rendered in the product —
   drive it and capture it, at the desktop and phone widths.
   Proof: the capture, as an artifact.
7. **Say what you did not verify**, if a command in the page cannot be run where
   the lane runs.
   Proof: the gap in `report.md`.

## Finish

`status: ok` when the page reads end to end, its build and checks pass, and its
links resolve; `failed` when the build or a check is red; `blocked` when a command
the page documents cannot be run here. The pr node opens the draft with the build
and link-check output in the description; closing instead of merging runs the
worktree's dirty-or-unpushed guard, so nothing is left uncommitted.

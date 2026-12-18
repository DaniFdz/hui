# Runbook: feature

New behaviour a person can use. The risk is not the code; it is building more
than was asked.

**Pick it when** the spec describes something that did not exist before and a
person can reach it — a route, a screen, a command, an exported function.

1. **Find the contract.** The spec says what a user gets; find where that
   contract already lives (a route, a payload schema, a view, a CLI verb) and
   extend it there instead of adding a parallel one.
   Proof: the existing contract at `file:line`, or the sentence saying none exists.
2. **Read the seam before the shape.** The module that owns the state decides the
   API. If the seam does not exist, the smallest honest change creates it; do not
   add an abstraction with one caller.
   Proof: the module that owns the state and the API it exposes after the change.
3. **Name the data shape before any logic.** Encode the domain in a structure — a
   typed model, a state machine, a table, a registry — rather than scattered
   conditionals. When two structurally different designs are defensible and the
   choice changes what the user gets, hand the fork to the Leader with what each
   option costs instead of picking silently.
   Proof: the shape in one sentence, or the escalation with its two options.
4. **Build the smallest slice that is usable.** One path end to end beats four
   half-wired layers, and a slice that lands alone is what lets the lane stay one
   change.
   Proof: the path, end to end, named in `report.md`.
5. **Test at the boundary that owns the behaviour** and at the one a person
   reaches: a focused unit test first, then the shared test that exercises the
   real surface.
   Proof: each command with its exit, and the use case the visible part claims.
6. **Check the rules the touched area owns**: the module header of every file you
   changed, the repository's dependency boundaries, and any performance rule it
   states as a test.
   Proof: each check with its result.
7. **Record every deliberate gap** as a `followups` entry — the second caller, the
   other width, the error path you did not build. A feature that ships without its
   follow-ups recorded is a feature nobody knows the edges of.
   Proof: the follow-up titles, or `[]`.

## Finish

`status: ok` when the slice works end to end and its checks are recorded,
`failed` when a required check is red, `blocked` when the fork you escalated is
still open. The verify node drives the surface and the pr node opens the draft;
you leave the edits uncommitted for the Leader to commit.

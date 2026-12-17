# Runbook: visual parity

A screen must match a design, another platform or another build. The risk is
calling it done from the markup.

**Pick it when** the spec has a reference to match — a design file, a screenshot
of the other platform, the screen before a port — and the proof is a picture, not
a test.

1. **Collect the reference and name it.** The screenshot, the design file, the
   other build's screen. Without a reference there is nothing to match, and the
   lane is a `feature.md`.
   Proof: the reference path, listed as an artifact.
2. **Reproduce the current state.** Drive the real UI at the same width, theme and
   data, and capture it. The difference you are about to fix must be visible in
   two pictures, not inferred from code.
   Proof: the before capture, with the route or journey that produced it.
3. **Hold the anti-shortcut clauses:** no reference tampering, no tolerance
   widened to make a diff pass, no restructuring done only to move pixels. A
   reference that looks wrong goes to the Leader as an escalation, not into the
   diff.
   Proof: the clauses in `report.md`, and any exception with its reason.
4. **Fix layout at its owner.** Spacing belongs to the layout component, colour to
   the theme tokens, behaviour to the view. Never patch a screenshot with an
   inline override that fights the theme.
   Proof: the owner file for each change.
5. **Check the same screen narrow and wide**: the desktop width, the phone width
   the app runs at, and the landscape width when the surface rotates. A fix at one
   width that breaks another is not a fix.
   Proof: a capture per width, each compared with the reference.
6. **Check the tokens and contrast** the component uses, and any appearance rule
   the repository states as a test. A colour that fails contrast is a failure even
   at zero pixel difference.
   Proof: the token and the computed ratio, or the rule's test result.
7. **Capture the final proof at every width** and compare it against the reference
   yourself before reporting.
   Proof: the after captures as artifacts, named by width.

## Finish

`status: ok` when every state matches the reference at every width, `failed` when
one does not and the cause is in your own change, `blocked` when the reference is
missing or the app cannot be launched here. Where the reference and the built
screen still differ, say where in `report.md` and record it as a blocking finding
or a follow-up — never leave it implied. The verify node re-drives the surface;
the pr node attaches both captures, never commits them.

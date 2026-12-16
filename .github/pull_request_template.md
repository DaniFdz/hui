## What changed

<!-- One coherent change. Summarize the behavior, not the diff. -->

## Why

## Checks

<!-- List the exact commands that ran and their result. Never list an unrun check.
Follow .agents/skills/hui-visual-verification/SKILL.md for UI work. -->

- [ ] `npm test`
- [ ] `npm run typecheck`
- [ ] `npm run build`
- [ ] `npm run test:package` (package or lifecycle changes)
- [ ] `npm run e2e`
- [ ] `npm run mobile -- test` and the Android procedure for `mobile/**`
      (.agents/skills/hui-visual-verification/references/android.md); the `android`
      e2e target once `e2e.config.ts` has one
- [ ] Browser-tool E2E (user-visible changes)

- Verified commit:
- Fixture / proof scope:
- Browser actions and observed results:

## Use cases

<!-- The e2e/catalogue/ IDs this PR adds or changes, and whether each is
required. If a test changed but the behaviour it proves didn't, or a new
accessible name labels a control that already existed, put the IDs, and the names
in quotes, separated by commas, on the line below. The E2E catalogue job reads it. -->

Unchanged behaviour:

## Visual evidence

<!-- The description is the PR's concise contract; a pull request artifact is
commit-tied evidence for one review question, not a second description. Keep
summary, checks, use cases and proof gaps here, and do not repeat them in an
artifact. UI changes require fresh inspected screenshots and/or videos of this
PR HEAD published as a **Visual evidence** artifact in the Artifacts tab, tied
to the verified commit: `gh pr-artifact publish <pr> --name "Visual evidence"
--body-file report.md --attach desktop.png --attach mobile.png --commit
<full-head-sha>`, then link that artifact here; do not embed screenshots/videos
in this description or upload them with `gh pr --attach`. Publish other
artifacts (Performance analysis, Architecture, Code tour, Test report,
Diagnostics) only when they help answer a review question; no artifact is
needed when the description suffices. Never commit captures or paste local
paths/base64. Keep the PR draft if artifact publishing is blocked. For non-UI
changes explain why not applicable; verification-workflow changes still require
the desktop/mobile smoke. -->

Artifact: <link the published artifact here, or explain why not applicable>

## Proof gaps

<!-- Anything not verified, fixture limitations, known errors or artifact gap;
otherwise "None". -->

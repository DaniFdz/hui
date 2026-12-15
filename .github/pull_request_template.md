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

<!-- UI changes require fresh inspected captures of this PR HEAD as HUI media
artifacts in THIS DESCRIPTION (not only comments/chat). Publish each screenshot or
video with `present_media`, then link its returned `/__hui/media/<id>/<name>` URL
here as `[label](url)`; HUI renders it as an image or player, including in this PR
description. Never upload screenshots or videos to GitHub, commit them, or paste
local paths/base64. Keep the PR draft if artifacts are blocked. For non-UI changes
explain why not applicable; verification-workflow changes still require the
desktop/mobile smoke. -->

### Desktop — 1440×900

<!-- Link the affected rendered state's artifact here. -->

### Mobile — 390×844

<!-- Link the affected rendered state's artifact here; include landscape when relevant. -->

### Phone — Android, 432×960

<!-- Changes under mobile/: the affected screens from the emulator, light and dark,
as artifact links (.agents/skills/hui-visual-verification/references/android.md). -->

### Phone — iOS, from CI

<!-- When mobile/ios/** changed: the ios-smoke job's artifacts for this HEAD as HUI
artifact links, and what they do not show
(.agents/skills/hui-visual-verification/references/ios.md). -->

## Proof gaps

<!-- Anything not verified, fixture limitations, known errors or artifact delivery
gap; otherwise "None". -->

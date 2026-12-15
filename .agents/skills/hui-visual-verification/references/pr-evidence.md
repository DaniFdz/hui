# Evidence handoff

## Local run record

Keep a Markdown/JSON record **outside Git** next to the captures containing:

- PR HEAD SHA and branch, working-tree status and doctor result;
- fixture kind (seeded / real PI + local provider / external), run URL and scenario;
- actions performed through visible controls and observed assertions;
- viewport, theme/device emulation, capture time and artifact/display names;
- new page/console errors, checks run, limitations and cleanup outcome.

Do not upload the full runner receipt, provider logs, profiles, local paths or
transcripts to GitHub. Its local identity/cleanup token belongs to the run.
The PR needs the commit, proof scope, assertions and artifacts, not host metadata.

## HUI media artifacts

Screenshots and videos belong in the PR description as **HUI media artifacts**,
not as GitHub image/video attachments.

1. Keep captures **outside the repository** and inspect each one. Publish the
   inspected screenshots and videos with HUI's `present_media` tool; each item
   in its result is a `/__hui/media/<id>/<name>` URL that renders in HUI. Never
   commit an image or video, paste base64 or a local media path, or upload it
   with `gh pr create/edit --attach`.
2. Place each artifact beneath a meaningful scenario/viewport heading as a
   Markdown link, for example `[Desktop — scenario, 1440×900](/__hui/media/<id>/desktop.png)`
   and `[Video — scenario, 390×844](/__hui/media/<id>/mobile.mp4)`. HUI renders
   those links as images (opening the media viewer) or native video/audio
   players wherever it shows Markdown, including the PR description hovercard;
   GitHub keeps the link label readable. Label a deterministic fixture as such.
   A before/after comparison must name both SHAs; final-state media alone must
   not pretend to be before/after evidence.
3. Save and inspect the rendered description in HUI. Check that each artifact
   renders, corresponds to the claimed HEAD and contains only
   synthetic/appropriate data. Preserve unrelated PR description sections with
   `--body-file`; `--body-file` alone is the whole update, with no attachments.
4. Share the same artifacts in the conversation. The `present_media` call that
   published them shows them in its conversation; make sure the operator sees
   them there as well.

For example, from the temporary evidence directory **outside the repository**,
publish `desktop.png`, `mobile.png`, `android.png` and `clip.mp4` with
`present_media`, then put their returned links under their headings in `body.md`.
Preserve the existing description's other sections when preparing that file, then:

```sh
gh pr edit <pr-number> --repo <owner/repo> --body-file body.md
```

A `/tmp/…` path, local file path, base64 payload, GitHub `--attach` upload or
another image host is not a substitute. Do not create a release, public gist or
third-party upload to work around unavailable artifacts. If `present_media` is
unavailable or artifact delivery fails, state the gap in the PR, keep it draft,
and deliver the files in chat until they can be published as artifacts.

## PR body outline

```markdown
## Summary
- What changed and why.

## Verification
- Commit: <full SHA>; clean checkout.
- Fixture: real PI SDK + deterministic local provider (not a live model).
- Browser journey: <actions and observed results>.
- Checks: <exact commands/results>.

## Visual evidence
### Desktop — <scenario>, 1440×900
[HUI media artifact Markdown](/__hui/media/<id>/<name>)

### Mobile — <scenario>, 390×844
[HUI media artifact Markdown](/__hui/media/<id>/<name>)

### Phone — Android, 432×960
[HUI media artifact Markdown from the emulator (references/android.md)](/__hui/media/<id>/<name>)

### Phone — iOS, from CI
[The ios-smoke artifact for this HEAD as a HUI media artifact, when mobile/ios/** changed (references/ios.md)](/__hui/media/<id>/<name>)

## Proof gaps
- <What this does not prove; any blocked checks or artifact gap>.
```

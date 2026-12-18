# Evidence delivery

Keep screenshots and other transient proof outside the repository, separate from
data removed by cleanup. Record branch/commit, dirty state or build identity,
surface, fixture type, actions, assertions, viewport, time and cleanup result.
Do not upload credentials, raw auth/identity receipts, private transcripts or
browser profiles. Label proof gaps and fixtures honestly.

For UI work, inspect real rendered captures and share them directly in the
conversation. When the project uses PRs, include fresh relevant screenshots or
videos in the PR's evidence, desktop/mobile where relevant. When the forge has
pull request artifacts (GitHub.com's **Artifacts** tab), publish them as a
Markdown artifact with the captures attached and link that artifact from the PR
description instead of embedding captures in the description. Keep the PR
description as the concise contract (summary, checks, evidence link, gaps); an
artifact is optional, commit-tied evidence for one review question, not a second
description. Choose only the artifacts the change needs (visual evidence, a
performance analysis, an architecture or code tour, a test or diagnostic report,
or none when the description suffices) and do not repeat the description inside
them. A chat attachment or local path is not PR evidence. Do not commit
screenshots or base64 payloads as a delivery workaround. Follow the project's
draft/ready policy if delivery fails.

## GitHub pull request artifacts

Check whether the target supports pull request artifacts: the account needs the
**Pull Request Artifacts** feature preview, and the GitHub CLI needs the
`gh-pr-artifact` extension (`gh extension install github/gh-pr-artifact` when
`gh pr-artifact --help` fails). Write a Markdown report outside the repository,
referencing each capture (for example `![Desktop — scenario](./desktop.png)`,
and a video as `![](./clip.mp4)` alone in its paragraph), then publish it tied
to the verified commit:

```sh
gh pr-artifact publish <pr-number> --repo <owner/repo> \
  --name "Visual evidence" --body-file ./report.md \
  --attach ./desktop.png --attach ./mobile.png --commit <full-head-sha>
```

Attachments are uploaded and matching local references become GitHub-hosted
URLs. Check the exit status and the five tab-separated output fields; a nonzero
exit can mean partial success. Read the saved artifact's URL with
`gh pr-artifact view <pr-number> <artifact-number> --json url --jq .url` and put
that link in the PR description's Visual evidence section; do not embed the
captures in the description or use `gh pr edit --attach` for them. Inspect the
rendered artifact and confirm it corresponds to the claimed commit.

## GitHub description attachments (fallback)

Only when pull request artifacts are unavailable on the target, check `gh pr
edit --help` for `--attach` before requesting browser login. GitHub CLI 2.99.0+
supports repeated attachments with existing CLI authentication:

```sh
# Run from the evidence directory, outside the repository.
gh pr edit <number> --repo <owner/repo> --body-file body.md \
  --attach ./desktop.png --attach ./mobile.png
```

This is a syntax example: use the actual PR, image files and relevant viewports.
Prepare `body.md` with the existing description preserved and image references
such as `![Desktop — scenario](./desktop.png)`. Matching references are replaced
with GitHub attachment URLs; otherwise attachments are appended. `--body-file`
alone does not upload anything. `gh pr create --attach` is also available.

Inspect the saved/rendered description and uploaded images. On an error, check
for partial success before retrying. Use an authenticated browser upload only
if the native CLI path is unavailable. Do not invent URLs or use a release,
public gist or third-party host to work around missing upload access.

For other forges/hosts, inspect the available authenticated artifact or
attachment API/UI and verify the reviewer can access the result. Follow existing
publication authority; creating a verification skill does not authorize
unrelated external actions.

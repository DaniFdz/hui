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
The PR needs the commit, proof scope, assertions and published artifact, not host metadata.

## Description or artifact?

The PR description is the review's one-screen contract and stays authoritative
for the whole PR: what changed, why, the exact checks, the use cases, the link to
any evidence artifact, and proof gaps. Keep it tight and current.

A pull request artifact is optional, commit-tied evidence for one review
question. It lives in the **Artifacts** tab, is versioned when republished and
can carry media or render as interactive HTML. It is **not a second PR
description**: do not repeat the summary, checks list, use cases or proof gaps
from the description. Start it with the verdict or scope and the commit/fixture
it describes, then show the evidence a reviewer needs to verify that question,
and end with what it cannot show. Link to the PR, CI run or files rather than
pasting long output or raw logs, and never include credentials, private
configuration, unrelated data or raw transcripts.

Choose the smallest set that lets a reviewer verify the change:

| Change | Artifact | What goes in it |
| --- | --- | --- |
| UI or visual change | **Visual evidence** (Markdown) | Fresh desktop/mobile captures (screenshots and/or videos), the affected states and their scenarios; the default for UI work, one artifact unless separate scenarios are large enough to split. |
| Performance, cost or measurement change | **Performance analysis** (Markdown table or embedded HTML chart) | Baseline versus after with the number and unit, method, environment and raw figures or a link to them; no UI screenshots unless the UI changed. |
| Architecture, refactor or complex flow | **Architecture** or **Code tour** (Markdown/Mermaid or self-contained HTML) | The diagram or `file:line` walkthrough a reviewer needs to understand the diff, only when the diff alone does not explain it. |
| Test, diagnostic or incident investigation | **Test report** or **Diagnostics** (Markdown or embedded HTML) | Case matrix, failing and passing results, relevant log excerpts, reproduction and remaining gaps; embedded HTML for coverage tables or interactive charts. |
| Several distinct evidence questions | Separate named artifacts, not one mega-report | For example **Visual evidence** and **Performance analysis**; a stable name updates that artifact to a new version instead of creating a duplicate. |
| No media, chart or walkthrough needed | None | Say why in the description's Visual evidence section; the description already carries the proof. |

## Artifact examples

One report per review question. Keep each to the scope, the evidence and its
limits; publish all of them with
`gh pr-artifact publish <pr> --name "<artifact name>" --body-file <file> --commit <full-sha>`
and add `--attach <file>` for each screenshot or video the report references.

### Visual evidence

`visual-evidence.md` for a UI change:

```markdown
# Visual evidence

- Commit: <full SHA>; fixture: deterministic provider, clean checkout.

## Desktop — Session actions menu, 1440×900
![Desktop — Session actions menu, 1440×900](./desktop.png)

## Mobile — Session actions menu, 390×844
![](./mobile.webm)

## Limits
- Hover affordance was checked on desktop; touch has no hover.
```

### Performance analysis

`performance.md` (or a self-contained `performance.html` with an interactive
chart, published under the same name) for a measured change:

```markdown
# Performance analysis

- Commit: <full SHA>; base: <base SHA>; fixture: long-session fixture behind
  the slow-link proxy.

| Measure | Base | Head | Delta |
| --- | ---: | ---: | ---: |
| First usable chat | 4.2 s | 2.1 s | −50% |
| Transcript payload | 2.4 MB | 1.1 MB | −54% |

- Method: 300 ms / 1.6 Mbit/s, five runs, median.
- Limits: local proxy fixture, not a phone network.
```

### Architecture

`architecture.md` (or `architecture.html`) when the diff alone does not explain
the design:

````markdown
# Architecture — Connector pool

- Commit: <full SHA>; scope: how one MCP connector is shared by chats.

```mermaid
flowchart LR
  Chat --> Pool
  Pool --> Connector
  Connector --> Service
```

- `path/to/pool.ts:42` owns pooling and startup; `path/to/routes.ts:18` exposes it.
- Limits: authentication handoff is out of scope.
````

### Code tour

`code-tour.md` to orient a reviewer in a large change:

```markdown
# Code tour — Rewind flow

- Commit: <full SHA>; start at `path/to/session-actions.ts:120`.

1. `path/to/session-actions.ts:120` validates the entry id and starts the rewind.
2. `path/to/live-sessions.ts:88` resumes the new branch and emits one settled event.
3. `path/to/rewind.ts:24` renders the divider and restores the draft.

- Limits: compaction boundaries have their own tour; not covered here.
```

### Test report

`test-report.md` (or `test-report.html`) for a test, coverage or verification run:

```markdown
# Test report — Rewind scenarios

- Commit: <full SHA>; environment: Linux, Node 24, isolated fixture.

| Scenario | Result | Evidence |
| --- | --- | --- |
| Rewind inside the kept window | Pass | `CHAT-038` |
| Rewind behind a compaction | Pass | `CHAT-039` |
| Failed run recovers the draft | Pass | `CHAT-040` |

- Command: `npm run e2e -- --tag CHAT-038 --tag CHAT-039 --tag CHAT-040`.
- Limits: browser target only; phone target remains a gap.
```

### Diagnostics

`diagnostics.md` (or `diagnostics.html`) for an investigation or incident:

```markdown
# Diagnostics — Nightly e2e timeout

- Commit: <full SHA>; symptom: a web shard exceeded its deadline after 14 minutes.
- Reproduction: run the same shard with the fixture provider; the stall is in the
  held browser action, not the model provider.
- Log excerpt: `path/to/shard.log:42` — “waiting for selector…” repeated for 60 s.
- Root cause: the fixture kept the selector hidden after a portal moved it.
- Limits: the macOS runner was not reproduced locally.
```

## Pull request artifacts

Screenshots and videos belong in a **GitHub pull request artifact** in the pull
request's **Artifacts** tab, not embedded or uploaded in the PR description.
Pull request artifacts are a GitHub public preview: enable **Pull Request
Artifacts** in the account's **Feature preview** menu first. The GitHub CLI
needs the `gh-pr-artifact` extension (`gh extension install github/gh-pr-artifact`
when missing; check with `gh pr-artifact --help`).

1. **Write the report.** Keep it outside the repository beside the captures.
   Put each capture beneath a meaningful scenario/viewport heading in Markdown:
   screenshots as `![Desktop — scenario, 1440×900](./desktop.png)`, a video as
   `![](./clip.mp4)` alone in its paragraph (or attach it without a reference
   and it is appended as a player). Label a deterministic fixture as such. A
   before/after comparison must name both SHAs; final-state media alone must not
   pretend to be before/after evidence. Include the verified commit, fixture
   type, assertions and limitations in the report.
2. **Publish it tied to the verified commit.** Use the pull request number or
   URL and full lowercase head commit OID:

   ```sh
   gh pr-artifact publish <pr-number|pr-url> --repo <owner/repo> \
     --name "Visual evidence" --body-file ./evidence.md \
     --attach ./desktop.png --attach ./mobile.png --attach ./clip.mp4 \
     --commit "$(git rev-parse HEAD)"
   ```

   Relative Markdown destinations resolve from the body file's directory first,
   then the working directory; every attached file must be referenced or, for
   the single report artifact, is appended. Repeat `--attach` for each file
   (images PNG/JPG/JPEG/GIF/WebP/SVG ≤10 MiB, videos MP4/MOV/WebM ≤100 MiB, up
   to 50 attachments). Publishing the same name updates your artifact to a new
   version. In non-interactive output `publish` prints
   `status <TAB> number <TAB> name <TAB> source <TAB> reason`; only `created` or
   `updated` with an empty reason and exit status zero is full success. A
   nonzero exit can mean partial success: inspect the saved artifact and report
   the gap rather than retrying blindly.
3. **Link the artifact from the PR description.** Do not embed screenshots or
   videos in the description and do not upload them with `gh pr create/edit
   --attach`. Read the artifact's URL and put it in the template's **Visual
   evidence** section:

   ```sh
   gh pr-artifact view <pr-number> <artifact-number> --json url --jq .url
   ```

   Preserve the existing description's other sections with
   `gh pr edit <pr-number> --repo <owner/repo> --body-file body.md`. Check the
   rendered artifact in its Artifacts tab: its images and videos load, it
   matches the claimed HEAD and contains only synthetic/appropriate data.
4. **Share the captures in the conversation.** Conversation attachments are
   separate from the PR artifact and do not satisfy the PR requirement by themselves.

A local file path, `/tmp/…` path, base64 payload, committed capture or GitHub
description attachment is not a substitute for the published artifact. Do not
create a release, public gist or third-party upload to work around unavailable
artifact publishing. If the preview is not enabled, the extension is missing or
artifact publishing fails, state the gap in the PR, keep it draft, and deliver
the captures in chat until they can be published.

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
- Artifact: [Visual evidence](<artifact URL from gh pr-artifact view>) — commit <full SHA>.

## Limits
- <What this does not prove; any blocked checks or artifact gap>.
```

The artifact's Markdown report carries the viewport headings and captures, for example:

```markdown
# Visual evidence

- Commit: <full SHA>; clean checkout.
- Fixture: real PI SDK + deterministic local provider.

## Desktop — <scenario>, 1440×900
![Desktop — <scenario>, 1440×900](./desktop.png)

## Mobile — <scenario>, 390×844
![Mobile — <scenario>, 390×844](./mobile.png)

## Phone — Android, 432×960
![Phone — Android, 432×960](./android.png)

## Video — <scenario>
![](./clip.mp4)
```

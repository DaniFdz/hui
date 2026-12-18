# Agent-facing text audit

What the repository tells an AI agent to do, what of that a machine now checks,
and what survived because a check cannot express it.

The rule applied throughout: if code, a type, a test or a lint can hold a rule,
the rule lives there and the prose says where to look. Prose that restates code is
deleted. Prose that only judgement can carry stays, short.

## 1. Inventory

Sizes are bytes at the commit this audit started from, `e793aec`.

| Text | Size | When it loads |
| --- | ---: | --- |
| `AGENTS.md` | 13,354 | always, at the root |
| `e2e/AGENTS.md` | 10,389 | on entering `e2e/` |
| `server/AGENTS.md` | 3,467 | on entering `server/` |
| `src/AGENTS.md` | 2,000 | on entering `src/` |
| `docs/AGENTS.md` | 1,694 | on entering `docs/` |
| six `SKILL.md` descriptions | 1,655 | once discovered, always |
| six `SKILL.md` bodies | 32,962 | on demand |
| `docs/map.md` | 24,355 | on demand |
| `docs/api.md`, `SPEC.md` | 381,608 / 279,533 | on demand, reference |

There are no Cursor rules, no `CLAUDE.md` and no Copilot instructions in this
repository. `AGENTS.md` is the only auto-loaded instruction text; the scoped files
load when an agent enters their directory, and the skills load when a task matches
their description.

## 2. Classification

Each normative claim falls in exactly one class. Counts are claims, not lines.

| Class | What it means | Root | `e2e` | `server` | `src` | `docs` |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Restates code or types | The code already says this; the prose is a second copy | 9 | 6 | 5 | 4 | 3 |
| Mechanically enforceable | A check could hold it; it did not exist yet | 6 | 4 | 2 | 2 | 1 |
| Irreducible judgement | Only a reader can weigh it | 8 | 3 | 2 | 3 | 2 |

The performance table was the single largest block: 4,090 bytes, 31% of the root
file, 14 rows. Every row already named the test that enforces it, and all 24
quoted test titles resolved. It was not redundant text so much as **unchecked**
text: nothing failed when a cited test was renamed. It is now checked, so the
citations can stay and the incident history behind them can go.

## 3. What became a check

| Rule that was prose | Now enforced by |
| --- | --- |
| A guide's cited test, path, rule id or npm script still exists | `scripts/instructions.test.ts` |
| A pull request title is Conventional Commits | `scripts/pr-checks.ts`, Pull request checks workflow |
| A pull request description keeps the template's sections | same |
| The Checks section names a command, not the template comment | same |
| The template never cites an npm script the repo dropped | same, plus its unit test |
| Every `AGENTS.md` is one the citation check reads | `scripts/instructions.test.ts` |
| Which text earns its context window | `evals/instructions-ablation/` |

Already enforced, and their prose reduced to a pointer: dependency rules R1–R17
(`scripts/boundaries.test.mjs`), module headers and the directory map
(`scripts/module-headers.test.mjs`), schema and `api.md` coverage
(`scripts/api-schema.test.ts`), the e2e use-case catalogue
(`scripts/use-cases.test.ts`), the Settings anatomy
(`scripts/settings-patterns.test.mjs`), repository state
(`scripts/repository-docs.test.mjs`), lockfile pairing (`npm ci` in the Lockfile
workflow), and browser code having no Node types (`tsconfig.web.json`).

## 4. Rot the check found

The citation check, run against `e793aec`, failed on four claims. None of them
could fail a test before it existed, which is the argument for the check rather
than for the text:

- `e2e/AGENTS.md` described a native iOS app and `npm run ios:build` in the
  present tense, across roughly 4 KB, while `docs/native-ios-plan.md` opened with
  "Status: a plan. Nothing in it is built yet."
- `.github/pull_request_template.md` told every author to run `npm run ios:build`.
- `.agents/skills/hui-visual-verification/SKILL.md` sent a reader to
  `ios/AGENTS.md` for steps that did not exist.
- `src/AGENTS.md` and the root guide forbade native `<select>` and `title=` while
  the tree held 13 of the former and four of the latter.

**`main` has since fixed all four, so this branch carries none of those edits.**
It is worth being precise about how: the iOS material was dropped with the plan,
and the `<select>` rule became a real check, `scripts/settings-patterns.test.mjs` —
the same conversion this audit argues for, reached independently. The lesson is
not that the prose was wrong but that **nothing noticed** until someone read it.
The citation check is what notices next time.

Two claims in the new `mobile/AGENTS.md` are the check's first real catches on
`main`: a quote that was not a test title, and a device path that looked like a
repository path. Both were fixed by narrowing the check to what it can prove,
never by allowlisting a file.

## 5. What stayed, and why

The remaining root prose is judgement a check cannot make: what counts as one
coherent change, what a review should weigh, when a faster-looking change is
actually slower, which decisions need the owner, and what a proof gap is. The
ablation below is the evidence for whether even that earns its space.

## 6. The ablation

`evals/instructions-ablation/` runs a task under three text sets that differ
**only** in instruction text, grades the diff and the artefacts, and applies a
prune rule fixed before the first model call. Agent `openai-codex/gpt-6-luna`,
judge `anthropic/claude-opus-5-5` (a different family), three replicates each, in
disposable worktrees of one base commit.

### Task 1, `contract`: add a documented route

| Condition | Scores | Median |
| --- | --- | ---: |
| A full | 19, 19, 19 | 19.0 |
| B pruned | 19, 19, 19 | 19.0 |
| C minimal | 18, 19, 19 | 19.0 |

Saturated. A strong model solves a well-specified route task under a ten-line
instruction file, so this task cannot separate the conditions. It shows no
difference, which is not the same as proving none.

### Task 2, `catalogue`: record a user outcome and prove it

This task depends on rules that only the e2e guide states.

| Condition | Scores | Median | Automated probes |
| --- | --- | ---: | ---: |
| A full | 15, 16, 15 | 15.0 | 8/8 |
| B pruned | 14, 15, 15 | 15.0 | 8/8 |
| C minimal | 11, 12, 13 | 12.0 | 4/8 |

| Decision | Outcome |
| --- | --- |
| B over C | **adopted** — +3.0, no B replicate below C's median |
| A over B | **rejected** — no difference |
| Surviving text | **B**, the pruned guides |

Every C replicate failed the same probe, the catalogue's own check. Every A and B
replicate passed it.

### What earned its context window

| Text | Opened in A | Effect of removing it |
| --- | ---: | --- |
| `e2e/AGENTS.md` | 3 of 3 | 4 points, every replicate |
| root `AGENTS.md` | 0 of 3 | none measured |
| the other scoped guides | 0 of 3 | none measured |
| the six skills | 0 of 3 | none measured |

The one file that paid for itself is the one whose rules a check cannot restate:
the use-case catalogue contract. The rest earned nothing measurable beyond the
pruned text, and the 13 KB root guide was not opened in any replicate.

### Limits

Three replicates is directional, not a significance test. One task per model, and
the reachable model saturates an ordinary task. "Never opened" is evidence of low
value, not proof of none: auto-loaded text sits in the prompt whether or not a
tool call names it, and this task is not one the skills describe. The rule is
deliberately biased toward deleting text — text must win by two points to survive
— so a saturated task resolves toward the smaller set rather than proving it
better.

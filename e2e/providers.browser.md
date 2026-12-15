# HUI-managed providers

## Scope and fixture

Use the repository visual-verification launcher with isolated HUI/PI state,
real PI SDK and the deterministic `hui-e2e` custom provider. Do not enter an
operator credential or make a model call to an external provider. Built-in
connection setup uses the synthetic key `hui-fixture-not-a-real-key`.

This journey complements `server/pi/providers.test.ts` (API-key and synthetic OAuth
interactions, cancellation, storage permissions, concurrent saves, redaction and
PI/HUI endpoint/auth precedence), `server/pi/provider-quota.test.ts` (quota windows,
fixed endpoints, response bounds and failure redaction), and
`server/pi/config.test.ts` (catalog invalidation during an in-flight probe).

## Browser journey

1. Open the launch receipt URL. Navigate Settings → Models.
2. Verify the empty state says **No model providers configured** with **Connect a
   provider**, no provider model lists and no quota section. Connect a provider
   opens the wizard with exactly OpenAI, Claude, OpenCode Go and Mistral. OpenAI
   groups ChatGPT account, ChatGPT account · all GPT models and API key; Claude
   groups Claude Pro / Max and API key; Mistral offers its API key. Escape closes
   the wizard and restores focus.
3. Choose OpenCode Go → API key. Submit the synthetic key in the password input.
   The wizard moves to **Choose a model** with its first model preselected; closing
   it saves that one model, Provider configuration opens and the added card appears;
   quota loads independently and truthfully reports unsupported. Models stay
   collapsed until opened. Open Models, select two entries, inspect context/output
   limits and save.
4. Reload, open Provider configuration, then its Models dropdown. Both selections persist. Search, change a selection
   and cancel: reopening must retain the saved selection. Add Claude → API key,
   cancel the pending sign-in and close the modal: no Claude card is added.
5. At 390×844, repeat add-dialog, model filtering and saving with the keyboard.
   Check no page-wide horizontal overflow, focus visibility or clipped controls.
   Check the modal at 844×390; its contents scroll within the viewport.
6. Remove the HUI connection using its confirmation. The PI fixture model remains
   available. Re-add a synthetic connection for final evidence. The available
   catalog is collapsed, and no custom-provider setup UI is offered. For a
   disconnected card, isolate fixture credential deletion/relaunch as setup:
   verify only Sign in appears, with no quota/model controls.
7. Exit Settings, start a PI session in the receipt workspace with `E2E_RICH`
   using the fixture model, and observe its real read-tool result and response.
   This proves the custom provider still works alongside HUI's built-in selections.
8. Inspect Browser page/console errors. Run doctor before capture. Capture the
   affected provider view at 1440×900 and 390×844, outside Git, from the committed
   PR HEAD; publish the captures with `present_media` and deliver their HUI
   artifact links in the PR description and chat.

## Collapsible provider configuration

SET-081 owns the parent disclosure. Use `--quota-fixture` for the configured
layout: Provider configuration shows five providers and starts closed, with
Mistral showing its Student plan, API and Vibe Code allowances and included
amounts. Connect a provider, status messages and HUI model routing remain outside it.
Open the parent with Enter and inspect the unchanged accounts, quotas and model
pickers.
Open a Models dropdown, change its search and unsaved selections, fold the parent
with Space, then reopen it. The dropdown and draft must stay intact, including
after Refresh limits. From the folded state, Connect a provider can open and cancel
without opening the group. A successful synthetic Claude API-key connection in
the default fixture opens it automatically. Reload closes the parent again;
with no configured connections there is no empty disclosure. Check desktop and
390×844, plus the Connect a provider dialog at 844×390. Do not use real credentials.

## Boundaries of this proof

The synthetic key proves UI/auth persistence, not external account validity.
Real external OAuth approval, token refresh against provider servers, paid model
inference and live subscription quotas require suitable accounts and are not
claimed by this fixture. OAuth interaction and numeric quota parsing have isolated
server tests. Browser resize proves
responsive layout, not native mobile touch behavior.

## Multiple accounts and priority (2026-09-27)

Use synthetic credentials only. Settings → Models → Connect a provider → OpenCode Go:
name the first account Personal and submit a synthetic API key. Add account on
its provider card, name it Backup and submit a different synthetic key. Verify
both named accounts are retained, Personal is Next to use and Backup is Standby.
Drag Backup by its grip above Personal, drop, reload, open Provider configuration and verify the order persists. Expand the shared model
dropdown, select two models and save. At 390×844, drag Personal above Backup and remove
Backup using the confirmation: Personal and both selected models must remain.
Re-add Backup for evidence. Exercise Add account → API key → Cancel sign-in and
Escape, ensuring Settings remains open and no cancelled account appears.
Inspect Current limits (unsupported is explicit for OpenCode Go), keyboard
operation and the modal at 844×390, and capture the final committed HEAD at
1440×900 and 390×844. No horizontal overflow or new Browser errors are expected.

The server tests additionally exercise a real PI OpenAI Responses adapter over
local HTTP: first synthetic key returns 429, second streams a successful reply.
They prove bounded exhaustion, persistent cooldown, reset recovery, no replay
of partial output, no failover on abort/non-quota errors, and concurrent OAuth
refresh pinned to the correct credential file. These tests do not claim live
subscription access or real external OAuth approvals.

### Drag-and-drop priority

There are no up/down priority buttons. Each account has a 24px-wide grip
(44px wide on touch pointers). Dragging shows the picked account and an insertion
line; only dropping commits the order. Test mouse dragging and touch-emulated
dragging separately, including a list
long enough to scroll. Dropping outside the account section or pointer cancellation
must leave the saved order unchanged. Reconnect/remove/limits controls must still
work without starting a drag. Tab to a grip, Space to pick up, arrows or Home/End
to choose a position, Space/Enter to save; Escape/Tab cancels without saving.
After saving, focus stays with the moved account. Reload to prove persistence.
Failed saves must display the error and retain the last confirmed order.


## Subscription and all usage periods (2026-09-27)

Launch `node e2e/visual-verification.mjs launch --branch <branch> --quota-fixture`.
This seeds disposable accounts and intercepts only their quota transport in the
test-only Vite entrypoint; the production parser and UI handle synthetic upstream
payloads. Other provider routes stay real, including unsupported API-key usage.
No external credentials, OAuth, billing verification or provider requests occur.

1. Navigate Settings → Models and open Provider configuration. Each provider card
   is one content column: its heading, each account row (grip, name and status,
   with Reconnect and Remove account sharing that line on a wide window and
   taking their own line on a phone) and the Models disclosure share one left
   edge, separated by hairlines instead of nested borders. Within each account,
   limits are visible without another disclosure, under "Subscription and
   limits" as a single meta line: the usage status, `Plan <value>` only when the
   connection reports a plan, and when it was checked.
   Claude shows 5 hours, weekly, Sonnet weekly and monthly extra usage; each
   period keeps its reset time or "Reset not reported", and there is no
   subscription-status row or billing note.
2. OpenAI ChatGPT Personal shows plan plus, usage Available and five meters:
   5 hours, weekly, code review weekly, Spark 5 hours and monthly credits. Backup
   shows plan pro and Limit reached. Refresh each account independently and
   retain its own values. The API-key card reports unsupported, never zero usage.
3. Repeat Refresh limits at 390×844. All meters and reset labels wrap without
   document or inner-card horizontal overflow. Verify keyboard focus on Refresh.
4. Reorder the two accounts with the grip (Space, End, Space), reload, and verify
   limits remain attached to the same named account. Restore Personal first.
5. Check 1440×900, 390×844 and 844×390. Inspect browser errors. Capture desktop
   and mobile from the clean committed HEAD, after a passing doctor check.

Server tests additionally cover partial/malformed responses, zero and over-limit
usage, missing/expired reset times, new scoped windows, monthly budgets and
cooldowns: only exhausted account-wide windows may block an account. Credentials
never imply active billing; the supported usage APIs do not report billing status
or renewal dates. Screenshots are synthetic presentation proof, not live account
subscription verification.


### Account heading spacing

At 390×844 and 1440×900, check that the description below Account priority
starts 12px below the full Add account button row (the generic description has
a negative margin and must not pull into this row). Click Add account, then
Escape; the dialog must close without leaving Models. Check the same layout at
320px width and ensure no horizontal overflow. Capture desktop/mobile evidence
from the committed HEAD.

### Reported identity and Go limits

The quota fixture now includes OAuth-shaped synthetic Codex credentials and a
synthetic Claude profile response. Account headings, grip/removal accessible
names and reorder announcements must show the reported email, not Personal or
Backup. A long email wraps at 390×844; keyboard reorder retains focus and the
opaque account ID. Reload preserves the order. Other API keys keep a fallback
label, with no inferred email. OpenCode Go is now supported: refresh exposes
5 hours (0.5%), Weekly (32%) and Monthly (68%), with individual reset times.
The isolated transport exercises the real quota fetch/parser; service tests prove
per-account key selection/cache/cooldown and separate same-email OAuth accounts.
This is not a live external subscription test.

### OpenCode account-name help

Open Connect a provider → OpenCode Go (or Add account on its card). The Account name
input is required and a muted small note immediately below explains that OpenCode
does not report the account name or email. Empty/whitespace input must stay in
the dialog without starting login; entering a name enables the API-key prompt.
Reconnect prefills the stored label. OpenAI/Claude retain optional labels and do
not show this note. Check desktop, mobile and landscape dialog scrolling.

### Guided sign-in and model check (SET-034, SET-035)

Launch `node e2e/visual-verification.mjs launch --branch <branch> --provider-fixture`.
That flag replaces only the provider wizard's routes in the test-only server, so no
provider is contacted and no account or credential is needed. Open Settings → Models →
**Connect a provider** → OpenAI → **ChatGPT account**: the sign-in step says
**Complete sign-in in your browser, then return here.** with **Open sign-in**,
**Copy link** and **Use manual entry**; **Use a code instead** restarts it with the
device code HUI7-DEMO, **Copy code**, **Expires in** and the warning to continue only
when the sign-in was started here. After a few polls the wizard turns to **Account
connected**, preselects one model, and **Check model** ends on **Connection verified**
with 412 ms. Leaving the model step — the close button, for instance — saves exactly
one model, never an empty selection. **Cancel sign-in** stops a waiting sign-in; the
dialog's close button asks **Sign-in is still waiting. Close and cancel it?** first,
where **Keep waiting** leaves it and **Cancel sign-in** stops it and closes. Capture
desktop and 390×844; these screens are scripted UI proof, not a real sign-in, a real
model reply or a live subscription.

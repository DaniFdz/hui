/**
 * The Software Factory's `shepherd` glue: one detached HUI watcher per pull request, and what a lane does when the
 * pull request merges, closes or needs the leader's attention.
 *
 * `ensureShepherdWatcher` keeps exactly one shepherd watcher of the lane's leader conversation on each pull request
 * URL: a live one is left alone, a dead, stopped or failed one whose exit code settles nothing is re-armed through
 * the watcher service's own `restart` (which re-runs the recorded command and clears the stop), and none is started
 * with `{ action: "start", …, keepRunning: true }`, so the watcher survives the gateway and starts again when its
 * process dies. Only shepherd watchers are its candidates, so another agent's watcher on the same URL is left
 * untouched. A shepherd watcher whose command settled — exit 0 for merged or exit 1 for closed — is left alone:
 * there is nothing left to watch, and restarting it would only wait on a pull request that is already done. A
 * watcher recorded with a command that is neither current form of `shepherdCommand` (the default baseline or
 * `reportInitial: true`) is replaced: stopped when running, dismissed, and a fresh watcher starts with the requested
 * command. A current-form watcher that is running is never replaced even when only its variant differs, because its
 * in-memory baseline must persist, and a current-form watcher that settled merged or closed is left alone too; a
 * non-running current-form watcher whose command differs from the requested variant is replaced, so the
 * gateway-start re-arm switches a dead baseline watcher to the initial-report form and the re-arm after a change
 * wake switches back to the baseline form. `shepherdCommand` builds the `/bin/sh`
 * script that does the waiting: on every poll it asks `gh pr view <url> --json state,mergeable,mergeStateStatus,
 * statusCheckRollup,reviews,comments` for the pull request's state, mergeability, checks, reviews and
 * comments, and `gh api repos/<owner>/<repo>/pulls/<number>/comments?per_page=100 --paginate` for every inline
 * review comment. It
 * exits 0 on `MERGED` and exits 1 on `CLOSED` without merging. A change it detects against the state it last saw –
 * a newly red/failing check, a new review or comment whose full raw body does not carry the lane's hidden marker
 * (`SHEPHERD_BODY_MARKER_PREFIX`, written by the lane's own nodes with `shepherdBodyMarker`), or a newly reported
 * conflict with the base branch – prints one single-line summary of what changed and exits 3
 * (`SHEPHERD_CHANGE_EXIT`). Every marked body is ignored by the jq filter before its whitespace is collapsed or it is
 * truncated, so a marker past the visible 160-character snippet still suppresses it; a review whose state is
 * `COMMENTED` and whose body is empty or whitespace-only is skipped as GitHub's wrapper around inline comments,
 * while an empty-body `APPROVED` or `CHANGES_REQUESTED` review still wakes. An unmarked review or comment wakes even
 * when the pull request's own author posted it, so a node that forgets the marker may wake once; the re-armed
 * baseline bounds that. A fresh process takes the state it first reads as its baseline, so an already-red
 * check, existing review or comment, or existing conflict never wakes immediately, and a change fires once while the
 * process compares against its last seen state. With `reportInitial: true` the command starts with `seen=1` and
 * empty base lists instead, so its first readable poll reports any of those existing bad states once as a change;
 * gateway startup re-arms with it so a red state or review nobody handled wakes the leader once rather than passing
 * as a quiet baseline, while the shepherd skill reads the pull request itself at stage start and reports an
 * already-red check instead of waiting for a wake. An answer it cannot
 * read never ends it: a `gh` that is unreachable, broken or rate-limited is an outage,
 * not a pull request that closed, so the command keeps polling and says so once per outage (`SHEPHERD_UNREADABLE_LIMIT`
 * consecutive unreadable answers) in the watcher's log, which is the command's own output. An unreadable view or
 * inline-comments API answer is an outage, and a readable complete answer resets the count. Its `sleep` lives in the
 * generated command, never in a test.
 *
 * On a merge, `onPullRequestMerged` closes the lane and cleans its checkout up — with the branch deleted, because the
 * pull request exists. The merged cleanup is the narrow one the Worktrees page already owns: `isMergedCleanupCandidate`
 * approves a managed, merged, unlocked checkout whose sessions are all archived, that is clean and carries no risk,
 * and `riskAcknowledged` decides what an operator's acknowledgement covers. The merged cleanup takes no
 * acknowledgement at all (`parseWorktreeRemoval` refuses one in merged mode), so Factory takes the same stance:
 * anything other than an approved checkout removes nothing and raises a tier-3 card through the injected raiser.
 * The lane close itself is the engine's guarded `closeLane`, injected, so this module never re-implements that guard.
 * A pull request that closes without merging is not the lane ending — merging is the only end — so
 * `onPullRequestClosed` only stops and dismisses the lane's shepherd watcher; the lane stays for the operator.
 * `dismissShepherdWatcher` is the one rule both that hook and an ending lane use: it stops every running shepherd
 * watcher of the pull request and dismisses each, reporting any it could not stop or remove instead of throwing.
 *
 * `isShepherdWatcher`, `shepherdSettleOutcome`, `shepherdAttentionOutcome` and `laneWithPullRequest` are the pure
 * rules the gateway's watcher hooks read: which settled watchers are Factory shepherds, whether a settle is a merge
 * or a close, whether a settle reports a change that needs attention (and what changed), and the lane whose recorded
 * `pr` artifact names the watcher's target. Only the three exit codes the command answers itself mean anything —
 * 0 is a merge, 1 is a close without merging, 3 is a change needing attention, and any other exit (an error, a kill,
 * an outage) settles nothing, so the lane keeps its watcher. `withdrawStalePullRequestCards` and
 * `rearmShepherdWatcherAfterChange` are the lane-level effects the gateway's `beforeReport` and `onSettled` hooks
 * delegate to (the gateway keeps the `labs.factory` gate), so tests can prove the card withdrawal and re-arm here.
 */
import type { WorktreeRisk, WorktreeRow } from "../api/worktrees.ts";
import type { Watcher, WatcherState } from "../api/watchers.ts";
import { WATCHER_LIMITS } from "../agent-tools/watchers.ts";
import { isMergedCleanupCandidate, riskAcknowledged } from "../git/worktrees.ts";
import { isPullRequestUrl, pullRequestLabel, SHEPHERD_PURPOSE_PREFIX } from "./pull-request-url.ts";
import { CLOSE_GUARD_HEADLINE, FactoryNotFoundError, isTerminalLaneStatus, MERGED_CLEANUP_HEADLINE } from "./state-machine.ts";
import type {
  FactoryDecision,
  FactoryLane,
  FactoryLaneWorktree,
  FactoryState,
  RaiseDecisionInput,
  RecordArtifactInput,
  SupersedePullRequestCardsInput,
  SupersededPullRequestCards,
} from "./state-machine.ts";
import type { FactoryLaneCloseResult, FactoryShepherdWatchResult, FactoryWorktreePort } from "./engine.ts";
import type { FactoryLaneWorktreeInspection, FactoryLaneWorktreeRemoval, FactoryWorktreeRisk } from "./worktrees.ts";

export { CLOSE_GUARD_HEADLINE, MERGED_CLEANUP_HEADLINE } from "./state-machine.ts";

/** How often the generated shepherd command asks `gh` whether the pull request settled or changed. */
export const SHEPHERD_POLL_SECONDS = 60;
/** How many unreadable answers in a row the command reports once in the watcher's log; it keeps watching either
 *  way, because an outage is never a pull request that closed. */
export const SHEPHERD_UNREADABLE_LIMIT = 5;
/** The exit code the command answers when the pull request changed in a way its lane's leader should see: a newly
 *  red check, a new review or comment, or a merge conflict with the base branch. */
export const SHEPHERD_CHANGE_EXIT = 3;

/** The hidden marker prefix a lane node puts in every GitHub review, issue comment and thread reply body it posts,
 *  so the lane's shepherd watcher ignores the lane's own writing as a change. */
export const SHEPHERD_BODY_MARKER_PREFIX = "<!-- hui-factory-lane:";

/** The hidden marker a lane node appends to its GitHub review, issue comment or thread reply body for `laneId`:
 *  `<!-- hui-factory-lane: <laneId> -->`. The shepherd command ignores any body whose full raw text contains the
 *  prefix before collapsing or truncating it. */
export function shepherdBodyMarker(laneId: string): string {
  return `${SHEPHERD_BODY_MARKER_PREFIX} ${laneId} -->`;
}

/** What the shepherd glue refuses as input: anything but an https GitHub pull request URL. */
export class ShepherdInputError extends Error {
  override name = "ShepherdInputError";
}

export { isPullRequestUrl, pullRequestLabel, SHEPHERD_PURPOSE_PREFIX } from "./pull-request-url.ts";

/** Whether a watcher is a Factory shepherd watcher, by the purpose prefix `ensureShepherdWatcher` writes. */
export function isShepherdWatcher(watcher: Pick<Watcher, "purpose">): boolean {
  return watcher.purpose.startsWith(SHEPHERD_PURPOSE_PREFIX);
}

/** The one Factory shepherd watcher a conversation has for `prUrl`, comparing trimmed targets and ignoring every
 *  non-shepherd watcher, or undefined when none is recorded. Pure: the caller supplies the listed watchers. */
export function shepherdWatcherOn(watchers: readonly Watcher[], prUrl: string): Watcher | undefined {
  const target = prUrl.trim();
  return watchers.find((watcher) => isShepherdWatcher(watcher) && watcher.target.trim() === target);
}

/** What a settled shepherd watcher means for its lane: exit code 0 is a merge, exit code 1 is a close without
 * merging, and every other exit code — a command that crashed, was killed, or could not read the pull request —
 * settles nothing, just as a stopped, dead or non-shepherd watcher settles nothing. */
export type ShepherdSettleOutcome = "merged" | "closed";

export function shepherdSettleOutcome(watcher: Pick<Watcher, "purpose" | "state" | "exitCode">): ShepherdSettleOutcome | undefined {
  if (!isShepherdWatcher(watcher)) return undefined;
  if (watcher.state !== "done" && watcher.state !== "failed") return undefined;
  if (watcher.exitCode === 0) return "merged";
  if (watcher.exitCode === 1) return "closed";
  return undefined;
}

/**
 * The change detail a settled shepherd watcher reported with `SHEPHERD_CHANGE_EXIT`, or undefined for every other
 * watcher and settle: only a Factory shepherd watcher that ended `done` or `failed` with exit code 3 reports a
 * change needing attention. The detail is its last output line, clipped and kept on one line; an empty line still
 * names that the pull request changed so a leader is never woken with no reason.
 */
export function shepherdAttentionOutcome(watcher: Pick<Watcher, "purpose" | "state" | "exitCode" | "lastLine">): string | undefined {
  if (!isShepherdWatcher(watcher)) return undefined;
  if (watcher.state !== "done" && watcher.state !== "failed") return undefined;
  if (watcher.exitCode !== SHEPHERD_CHANGE_EXIT) return undefined;
  const detail = clip(watcher.lastLine, 1_000).replace(/[\r\n\t]+/gu, " ").trim();
  return detail === "" ? "The pull request changed and needs attention." : detail;
}

/** The lane whose recorded pull request artifact names this URL, so a settled shepherd knows whose lane it tends. */
export function laneWithPullRequest(state: Pick<FactoryState, "lanes" | "artifacts">, prUrl: string): FactoryLane | undefined {
  const url = prUrl.trim();
  if (url === "") return undefined;
  for (let index = state.artifacts.length - 1; index >= 0; index -= 1) {
    const artifact = state.artifacts[index]!;
    if (artifact.kind !== "pr" || artifact.href?.trim() !== url) continue;
    const lane = state.lanes.find((each) => each.id === artifact.laneId);
    if (lane !== undefined) return lane;
  }
  return undefined;
}

function clip(value: string, max: number): string {
  const clean = value.trim();
  if (clean.length <= max) return clean;
  return max <= 1 ? clean.slice(0, max) : `${clean.slice(0, max - 1).trimEnd()}…`;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Options a test runs the generated command with, so it can be exercised quickly without changing the text the
 *  watcher records, and the `reportInitial` variant the gateway-start re-arm asks for. */
export type ShepherdCommandOptions = {
  /** Seconds between two `gh` asks; `SHEPHERD_POLL_SECONDS` when absent. */
  pollSeconds?: number;
  /** When true, the first readable poll reports already-red checks, unmarked reviews/comments and existing
   *  conflicts once as a change (`SHEPHERD_CHANGE_EXIT`) instead of taking them as the silent baseline. */
  reportInitial?: boolean;
};

/** The jq test that skips a review, issue comment or inline review comment whose full raw body already contains the
 *  lane marker, applied before whitespace collapsing or the 160-character truncation so a marker past the snippet
 *  still suppresses it. */
const SHEPHERD_UNMARKED_BODY_JQ = `(((.body // "") | contains("${SHEPHERD_BODY_MARKER_PREFIX}")) | not)`;
/** The jq test that skips GitHub's empty `COMMENTED` review wrapper around inline comments, while an empty-body
 *  `APPROVED` or `CHANGES_REQUESTED` review is still reported. */
const SHEPHERD_NON_WRAPPER_REVIEW_JQ = `(((.state // "") == "COMMENTED") and (((.body // "") | gsub("[ \\r\\n\\t]+"; "") == "")))`;
/** The `gh pr view` jq expression: one `S|state|mergeable|mergeStateStatus` line, then only failing
 *  `C|check|conclusion` lines, unmarked `R|id|author|state|body` review lines and unmarked `M|id|author|body`
 *  issue-comment lines; an empty or whitespace-only `COMMENTED` review is omitted. The marker check runs on the raw
 *  body before any field is collapsed to a single line with `|` removed or truncated, so no name or body can break
 *  the command's `|`-separated records or its one-line wake. */
const SHEPHERD_VIEW_JQ = `[ "S|\\(.state // "")|\\(.mergeable // "")|\\(.mergeStateStatus // "")", (.statusCheckRollup[]? | select((((.status // "") == "COMPLETED") and (((.conclusion // "") | test("^(SUCCESS|SKIPPED|NEUTRAL)$") | not))) or ((.state // "") == "FAILURE") or ((.state // "") == "ERROR")) | "C|\\((.name // .context // "") | gsub("[|\\r\\n\\t]+"; " "))|\\(.conclusion // .state // "")"), (.reviews[]? | select(${SHEPHERD_UNMARKED_BODY_JQ}) | select((${SHEPHERD_NON_WRAPPER_REVIEW_JQ}) | not) | "R|\\(.id // "")|\\(.author.login // .user.login // "")|\\((.state // "") | gsub("[|\\r\\n\\t]+"; " "))|\\((.body // "") | gsub("[|\\r\\n\\t]+"; " ") | .[0:160])"), (.comments[]? | select(${SHEPHERD_UNMARKED_BODY_JQ}) | "M|\\(.id // "")|\\(.author.login // .user.login // "")|\\((.body // "") | gsub("[|\\r\\n\\t]+"; " ") | .[0:160])") ] | .[]`;
/** The `gh api` jq expression for inline review comments: unmarked `I|id|author|body` lines, marker checked on the
 *  full raw body before it is collapsed to one line and clipped. */
const SHEPHERD_INLINE_COMMENTS_JQ = `.[]? | select(${SHEPHERD_UNMARKED_BODY_JQ}) | "I|\\(.id // "")|\\(.user.login // .author.login // "")|\\((.body // "") | gsub("[|\\r\\n\\t]+"; " ") | .[0:160])"`;

/**
 * The watcher command for one pull request: a `/bin/sh` script that polls `gh` for the pull request's state,
 * mergeability, checks, reviews and comments and for its inline review comments. It exits 0 on `MERGED` (printing
 * `merged: MERGED`) and exits 1 on `CLOSED` (printing `closed without merging: CLOSED`). A readable first poll is
 * the baseline unless `reportInitial` is true: nothing already failing, conflicting, reviewed or commented wakes the
 * watcher by default, while `reportInitial: true` starts with `seen=1` and empty base lists so the first readable
 * poll reports any of those existing bad states as a change instead (and sets the bases and watches normally when
 * none is present). On a later poll, a
 * newly red/failing check, a new unmarked review, issue comment or inline review comment (the lane marker is tested
 * on the full raw body before truncation; an empty or whitespace-only `COMMENTED` review wrapper is ignored, while
 * an empty-body `APPROVED` or `CHANGES_REQUESTED` review still wakes), or a newly reported conflict with the base
 * branch (`mergeable` `CONFLICTING` or `mergeStateStatus` `DIRTY`) prints one single-line summary naming what
 * changed and exits 3 (`SHEPHERD_CHANGE_EXIT`). It never ends on an answer it cannot read: an unreadable `gh pr view`
 * or inline-comments API answer counts as an outage, and after `SHEPHERD_UNREADABLE_LIMIT` in a row it writes one
 * line to its own
 * output — the watcher's log — and keeps polling; any complete readable answer resets the count, so a later outage
 * says so once again. The URL must be an https GitHub pull request URL: it is the only caller-supplied value, and
 * it is quoted for the shell as well as validated; the GitHub owner/repository/number borrowed for the API path
 * come from that validated URL and are quoted too. Report names and bodies come from `gh` through jq, never from
 * the shell as commands, and are printed with `printf '%s'`.
 */
export function shepherdCommand(prUrl: string, options: ShepherdCommandOptions = {}): string {
  const url = prUrl.trim();
  if (!isPullRequestUrl(url)) {
    throw new ShepherdInputError(`A shepherd watcher needs an https://github.com/<owner>/<repo>/pull/<number> URL; got "${clip(url, 120)}".`);
  }
  const pollSeconds = options.pollSeconds ?? SHEPHERD_POLL_SECONDS;
  if (!Number.isFinite(pollSeconds) || pollSeconds <= 0) {
    throw new ShepherdInputError(`pollSeconds must be a positive number of seconds; got ${String(pollSeconds)}.`);
  }
  if (options.reportInitial !== undefined && typeof options.reportInitial !== "boolean") {
    throw new ShepherdInputError(`reportInitial must be a boolean; got ${typeof options.reportInitial}.`);
  }
  const parts = /^https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/pull\/([0-9]+)$/u.exec(url);
  if (!parts) throw new ShepherdInputError(`A shepherd watcher needs an https://github.com/<owner>/<repo>/pull/<number> URL; got "${clip(url, 120)}".`);
  const apiPath = `repos/${parts[1]}/${parts[2]}/pulls/${parts[3]}/comments?per_page=100`;
  const quoted = `'${url.replaceAll("'", "'\\''")}'`;
  const quotedApi = `'${apiPath.replaceAll("'", "'\\''")}'`;
  const quotedViewJq = `'${SHEPHERD_VIEW_JQ.replaceAll("'", "'\\''")}'`;
  const quotedApiJq = `'${SHEPHERD_INLINE_COMMENTS_JQ.replaceAll("'", "'\\''")}'`;
  const lines = [
    "n=0",
    "w=0",
    `seen=${options.reportInitial === true ? "1" : "0"}`,
    "bc=''",
    "br=''",
    "bm=''",
    "bf=''",
    "while :; do",
    `v=$(gh pr view ${quoted} --json state,mergeable,mergeStateStatus,statusCheckRollup,reviews,comments -q ${quotedViewJq} 2>/dev/null)`,
    "vc=$?",
    "s=$(printf '%s\\n' \"$v\" | sed -n '1p')",
    "ok=0",
    "case \"$s\" in 'S|'*) ok=1 ;; esac",
    "bad=0",
    "if [ \"$vc\" -ne 0 ] || [ \"$ok\" -ne 1 ]; then bad=1; else",
    "st=$(printf '%s\\n' \"$s\" | cut -d'|' -f2)",
    "if [ \"$st\" = MERGED ]; then echo \"merged: $st\"; exit 0; fi",
    "if [ \"$st\" = CLOSED ]; then echo \"closed without merging: $st\"; exit 1; fi",
    `a=$(gh api ${quotedApi} --paginate --jq ${quotedApiJq} 2>/dev/null)`,
    "ac=$?",
    "if [ \"$ac\" -ne 0 ]; then bad=1; fi",
    "fi",
    "if [ \"$bad\" -ne 0 ]; then",
    "n=$((n+1))",
    `if [ "$n" -ge ${String(SHEPHERD_UNREADABLE_LIMIT)} ] && [ "$w" -eq 0 ]; then echo "gh could not read the pull request after ${String(SHEPHERD_UNREADABLE_LIMIT)} tries; still watching"; w=1; fi`,
    `sleep ${String(pollSeconds)}`,
    "continue",
    "fi",
    "n=0",
    "w=0",
    "mg=$(printf '%s\\n' \"$s\" | cut -d'|' -f3)",
    "ms=$(printf '%s\\n' \"$s\" | cut -d'|' -f4)",
    "cc=$(printf '%s\\n' \"$v\" | sed -n 's/^C|\\([^|]*\\)|.*/\\1/p')",
    "cr=$(printf '%s\\n' \"$v\" | sed -n 's/^R|\\([^|]*\\)|.*/\\1/p')",
    "cm=$(printf '%s\\n' \"$v\" | sed -n 's/^M|\\([^|]*\\)|.*/M:\\1/p')",
    "ci=$(printf '%s\\n' \"$a\" | sed -n 's/^I|\\([^|]*\\)|.*/I:\\1/p')",
    "cm=$(printf '%s\\n%s\\n' \"$cm\" \"$ci\" | sed '/^$/d')",
    "cf=''",
    "if [ \"$mg\" = CONFLICTING ] || [ \"$ms\" = DIRTY ]; then cf=1; fi",
    "if [ \"$seen\" -eq 0 ]; then",
    "seen=1",
    "bc=\"$cc\"",
    "br=\"$cr\"",
    "bm=\"$cm\"",
    "bf=\"$cf\"",
    `sleep ${String(pollSeconds)}`,
    "continue",
    "fi",
    "chg=$(printf '%s\\n%s\\n' \"$v\" \"$a\" | while IFS='|' read -r t f1 f2 f3 f4; do case \"$t\" in C) [ -z \"$f1\" ] && continue; printf '%s\\n' \"$bc\" | grep -F -x -q -- \"$f1\" || printf 'check red/failing: %s (%s)\\n' \"$f1\" \"$f2\";; R) [ -z \"$f1\" ] && continue; printf '%s\\n' \"$br\" | grep -F -x -q -- \"$f1\" || printf 'review by %s (%s): %s\\n' \"$f2\" \"$f3\" \"$f4\";; M) [ -z \"$f1\" ] && continue; k=\"M:$f1\"; printf '%s\\n' \"$bm\" | grep -F -x -q -- \"$k\" || printf 'comment by %s: %s\\n' \"$f2\" \"$f3\";; I) [ -z \"$f1\" ] && continue; k=\"I:$f1\"; printf '%s\\n' \"$bm\" | grep -F -x -q -- \"$k\" || printf 'inline review comment by %s: %s\\n' \"$f2\" \"$f3\";; esac; done)",
    "if [ -n \"$cf\" ] && [ -z \"$bf\" ]; then chg=$(printf '%s\\n%s\\n' \"$chg\" \"merge conflict with base (mergeable=$mg mergeStateStatus=$ms)\" | sed '/^$/d'); fi",
    "sum=$(printf '%s\\n' \"$chg\" | sed '/^$/d' | paste -sd ';' - | sed 's/;/; /g')",
    "if [ -n \"$sum\" ]; then",
    "sum=$(printf '%s' \"$sum\" | tr '\\r\\n' '  ')",
    "printf 'change: %s\\n' \"$sum\"",
    `exit ${String(SHEPHERD_CHANGE_EXIT)}`,
    "fi",
    "bc=\"$cc\"",
    "br=\"$cr\"",
    "bm=\"$cm\"",
    "bf=\"$cf\"",
    `sleep ${String(pollSeconds)}`,
    "done",
  ];
  // One script, newline-separated: the watcher writes the command verbatim into the script file it runs inside its own
  // shell wrapper, so a newline is a statement break and a `;` between two statements would not parse.
  const command = lines.join("\n");
  if (command.length > WATCHER_LIMITS.command) {
    throw new ShepherdInputError(`The shepherd command is ${String(command.length)} characters; a watcher accepts ${String(WATCHER_LIMITS.command)}.`);
  }
  return command;
}

/** Whether `command` is one of the two command forms this HUI produces for `prUrl` today: the default baseline form
 *  or the `reportInitial: true` form. False for an older command or an invalid pull request URL. */
export function isCurrentShepherdCommand(prUrl: string, command: string): boolean {
  try {
    return command === shepherdCommand(prUrl) || command === shepherdCommand(prUrl, { reportInitial: true });
  } catch (error) {
    if (error instanceof ShepherdInputError) return false;
    throw error;
  }
}

/** What the shepherd glue needs of the gateway's watcher service: only these five calls. */
export type ShepherdWatcherPort = {
  list(sessionId: string): readonly Watcher[] | Promise<readonly Watcher[]>;
  start(sessionId: string, params: Record<string, unknown>, cwd?: string): Promise<Watcher>;
  restart(sessionId: string, id: string): Promise<Watcher>;
  stop?(sessionId: string, id: string): Promise<Watcher>;
  remove?(sessionId: string, id: string): Promise<void>;
};

/** What `ensureShepherdWatcher` is asked for one pull request of one lane. */
export type EnsureShepherdWatcherInput = {
  /** The conversation the watcher belongs to: the lane's leader. */
  sessionId: string;
  prUrl: string;
  laneId: string;
  watchers: ShepherdWatcherPort;
  /** Injected clock, so a test observes the same `checkedAt` it fed in. */
  now: () => Date;
  /** The conversation's directory the command runs in; the watcher service's own default when absent. */
  cwd?: string;
  /** Ask for the command variant whose first readable poll reports existing bad state instead of taking it as a silent
   *  baseline; gateway start's re-arm passes true, artifact and advance ensures omit it. */
  reportInitial?: boolean;
};

/** What `ensureShepherdWatcher` did: started one, re-armed one, replaced one recorded with another command, left a
 *  live or settled one alone, or failed. */
export type EnsureShepherdWatcherResult =
  | { action: "started"; watcher: Watcher; checkedAt: string }
  | { action: "rearmed"; watcher: Watcher; checkedAt: string }
  | { action: "replaced"; watcher: Watcher; replacedId: string; checkedAt: string }
  | { action: "left_alone"; watcher: Watcher; checkedAt: string; reason: "live" | "settled"; state: WatcherState }
  | { action: "failed"; checkedAt: string; error: string; watcherId?: string };

/**
 * Make sure exactly one shepherd watcher of this conversation waits on this pull request. Idempotent: a live
 * watcher (`running`) is left alone, one whose settle the command answered (exit 0 for merged, exit 1 for closed)
 * is left alone too because the pull request is no longer something to wait on, and every other watcher — `dead`,
 * `stopped`, or `done`/`failed` with any other exit code, including exit 3's change report — is re-armed through
 * the watcher service's `restart`, which re-runs the recorded command and clears the stop. Only shepherd watchers are candidates: another agent's
 * watcher on the same URL is left untouched so a shepherd watcher starts beside it. A watcher recorded with a
 * command that is neither current form of `shepherdCommand` (the baseline or `reportInitial: true`) is replaced
 * instead: stopped when running, dismissed, and a fresh watcher started with the requested command, answering
 * `replaced` with the new watcher and the replaced id. A current-form watcher that is running is left alone even
 * when only its variant differs, because its in-memory baseline must persist, and one that settled merged or closed
 * stays settled; a non-running current-form watcher whose command differs from the requested variant is replaced so
 * the gateway-start re-arm can switch to the initial-report form and the re-arm after a change wake back to the
 * baseline form. When the service refuses the restart (a process HUI cannot prove is gone), nothing is started a
 * second time: the call answers `failed` with the reason, because two watchers on one pull request would both
 * report it.
 */
export async function ensureShepherdWatcher(input: EnsureShepherdWatcherInput): Promise<EnsureShepherdWatcherResult> {
  const checkedAt = input.now().toISOString();
  const command = shepherdCommand(input.prUrl, input.reportInitial === true ? { reportInitial: true } : {});
  const prUrl = input.prUrl.trim();
  const listed = await input.watchers.list(input.sessionId);
  const existing = shepherdWatcherOn(listed, prUrl);
  let replacedId: string | undefined;
  if (existing !== undefined && existing.command !== command) {
    if (isCurrentShepherdCommand(prUrl, existing.command)) {
      if (existing.state === "running") {
        return { action: "left_alone", watcher: existing, checkedAt, reason: "live", state: existing.state };
      }
      if (shepherdSettleOutcome(existing) !== undefined) {
        return { action: "left_alone", watcher: existing, checkedAt, reason: "settled", state: existing.state };
      }
    }
    try {
      if (existing.state === "running") {
        if (input.watchers.stop === undefined) {
          return { action: "failed", checkedAt, error: "The watcher service cannot stop the recorded watcher.", watcherId: existing.id };
        }
        await input.watchers.stop(input.sessionId, existing.id);
      }
      if (input.watchers.remove === undefined) {
        return { action: "failed", checkedAt, error: "The watcher service cannot dismiss the recorded watcher.", watcherId: existing.id };
      }
      await input.watchers.remove(input.sessionId, existing.id);
      replacedId = existing.id;
    } catch (error) {
      return { action: "failed", checkedAt, error: messageOf(error), watcherId: existing.id };
    }
  } else if (existing !== undefined) {
    if (existing.state === "running") {
      return { action: "left_alone", watcher: existing, checkedAt, reason: "live", state: existing.state };
    }
    if (shepherdSettleOutcome(existing) !== undefined) {
      return { action: "left_alone", watcher: existing, checkedAt, reason: "settled", state: existing.state };
    }
    try {
      const watcher = await input.watchers.restart(input.sessionId, existing.id);
      return { action: "rearmed", watcher, checkedAt };
    } catch (error) {
      return { action: "failed", checkedAt, error: messageOf(error), watcherId: existing.id };
    }
  }
  const purpose = clip(`${SHEPHERD_PURPOSE_PREFIX} ${pullRequestLabel(prUrl)} (lane ${input.laneId})`, WATCHER_LIMITS.purpose);
  const outcome = clip("Says whether the pull request merged or closed, or changed and needs attention, so the lane's leader can settle the lane.", WATCHER_LIMITS.outcome);
  try {
    const watcher = await input.watchers.start(
      input.sessionId,
      { action: "start", purpose, target: prUrl, outcome, command, keepRunning: true },
      input.cwd,
    );
    return replacedId !== undefined
      ? { action: "replaced", watcher, replacedId, checkedAt }
      : { action: "started", watcher, checkedAt };
  } catch (error) {
    return { action: "failed", checkedAt, error: messageOf(error) };
  }
}

/**
 * How a lane-worktree risk reads in the Worktrees page's own vocabulary, so `isMergedCleanupCandidate` and
 * `riskAcknowledged` speak about the same checkout. The Worktrees page has no separate `unpushed`: it counts
 * unpushed commits as an `unknown` loss risk, which `riskAcknowledged` already reads as covering `dirty`.
 */
export function worktreeRiskOf(risk: FactoryWorktreeRisk): WorktreeRisk {
  return risk === "dirty" ? "dirty" : "unknown";
}

/** What the merged cleanup decides for one lane's checkout: clean it, skip it, or refuse it and raise a card. */
export type MergedCleanupDecision =
  | { kind: "approve"; worktree: FactoryLaneWorktree; inspection: FactoryLaneWorktreeInspection }
  | { kind: "skip"; reason: string }
  | {
    kind: "refuse";
    worktree: FactoryLaneWorktree;
    inspection: FactoryLaneWorktreeInspection;
    risks: WorktreeRisk[];
    unacknowledged: WorktreeRisk[];
    reason: string;
  };

/**
 * The merged cleanup's guard in one pure function. Approve only when `isMergedCleanupCandidate` approves the lane's
 * checkout — managed, merged, every session under it archived, clean and with no risk — because the merged cleanup
 * refuses a risk outright rather than acknowledging it. `acknowledged` only names what an operator's acknowledgement
 * would have covered, so a refusal can say what stays open; an acknowledged risk never approves a merge cleanup.
 */
export function mergedCleanupDecision(input: {
  worktree?: FactoryLaneWorktree;
  inspection?: FactoryLaneWorktreeInspection;
  /** Whether every session the lane's checkout hosts is archived; the lane's leader is the operator's own session
   *  and is not counted against it, so this defaults to true. */
  sessionsArchived?: boolean;
  acknowledged?: readonly WorktreeRisk[];
}): MergedCleanupDecision {
  const { worktree, inspection } = input;
  if (!worktree) return { kind: "skip", reason: "The lane ran without a worktree of its own, so there is no checkout to clean." };
  if (!inspection) {
    return { kind: "skip", reason: `The lane's checkout at ${worktree.path} could not be inspected, so nothing was removed.` };
  }
  const acknowledged = input.acknowledged ?? [];
  const riskValues = inspection.risks.map(worktreeRiskOf);
  const unacknowledged = riskValues.filter((risk) => !riskAcknowledged(risk, acknowledged));
  const sessionsArchived = input.sessionsArchived !== false;
  const row: WorktreeRow = {
    repository: worktree.repository,
    path: worktree.path,
    displayPath: worktree.path,
    branch: worktree.branch,
    head: "",
    detached: false,
    managed: true,
    sessions: [{ id: worktree.branch, title: "", archived: sessionsArchived }],
    dirty: inspection.dirty,
    merged: true,
    risks: riskValues,
  };
  if (isMergedCleanupCandidate(row)) return { kind: "approve", worktree, inspection };
  const held: string[] = [];
  if (inspection.dirty) held.push(`its checkout has ${String(inspection.changedFiles.length)} uncommitted change(s)`);
  if (inspection.unpushedCommits > 0) held.push(`its branch has ${String(inspection.unpushedCommits)} unpushed commit(s)`);
  if (!sessionsArchived) held.push("a session in its checkout is still active");
  if (held.length === 0) held.push("the merged cleanup did not approve it");
  const reason = `Pull request merged, but lane checkout ${worktree.path} was left alone: ${held.join(" and ")}${riskValues.length > 0 ? ` (risks: ${riskValues.join(", ")})` : ""}.`;
  return { kind: "refuse", worktree, inspection, risks: riskValues, unacknowledged, reason };
}

/** The tier-3 card the merged cleanup raises when it refuses to remove anything. */
export function mergedCleanupCard(input: {
  lane: { id: string; currentStageId?: string };
  decision: Extract<MergedCleanupDecision, { kind: "refuse" }>;
}): RaiseDecisionInput {
  const { lane, decision } = input;
  const stageId = lane.currentStageId;
  return {
    laneId: lane.id,
    ...(stageId !== undefined ? { stageId } : {}),
    kind: "escalation",
    priority: 10,
    impact: {
      headline: MERGED_CLEANUP_HEADLINE,
      detail: clip(`${decision.reason} Nothing was removed and the lane stays as it is.`, 2_000),
    },
    whatChanged: `Pull request merged, but lane "${lane.id}"'s checkout still holds work that the merged cleanup did not remove.`,
    whyBlocked: clip(`${decision.reason} Nothing was removed and the lane stays as it is.`, 2_000),
    options: [
      {
        id: "keep",
        label: "Keep the checkout for now",
        recommended: true,
        description: "Inspect or commit the checkout's work first; nothing is removed.",
      },
      {
        id: "force",
        label: "Remove the checkout and its branch anyway",
        description: "Close the lane with force: the checkout is removed and its branch deleted, discarding the work.",
      },
    ],
    recommendation: "Inspect the checkout before removing it: the merged cleanup removes nothing while work is at risk.",
    freeText: true,
  };
}

/** What `onPullRequestMerged` is handed: the lane on record, the engine's guarded close, the checkout port. */
export type ShepherdMergedInput = {
  laneId: string;
  store: { read(): Promise<FactoryState> };
  /** The engine's guarded `closeLane`: it closes the lane and removes its checkout, deleting the branch because the
   *  lane opened a pull request, and refuses with its own card when the checkout holds work. */
  close: (laneId: string, options?: { force?: boolean }) => Promise<FactoryLaneCloseResult>;
  /** Inspect the lane's checkout before anything is closed: the merged guard's precheck. The removal itself is the
   *  close port's, so the checkout and its branch are removed once, by the code that owns that guard. */
  cleanup: Pick<FactoryWorktreePort, "inspect">;
  /** Raise the tier-3 card the guard's refusal produces (the store's `raiseDecision`). */
  raise: (input: RaiseDecisionInput) => Promise<FactoryDecision>;
  /** Whether every session the lane's checkout hosts is archived; defaults to true. */
  sessionsArchived?: (lane: FactoryLane) => Promise<boolean>;
  now?: () => Date;
};

/** What `onPullRequestMerged` answered: the lane closed, the cleanup refused, or nothing to do. */
export type ShepherdMergedResult =
  | { kind: "closed"; lane: FactoryLane; cleanup?: FactoryLaneWorktreeRemoval; at: string }
  | { kind: "refused"; laneId: string; risks: WorktreeRisk[]; reason: string; decisionId?: string; card?: string; at: string }
  | { kind: "skipped"; laneId: string; reason: string; at: string };

/**
 * Settle one lane whose pull request merged: inspect its checkout, approve only what the merged cleanup approves,
 * otherwise close the lane (which removes the checkout and deletes its branch) — and where any risk holds, close
 * nothing, remove nothing, and raise one tier-3 card through the injected raiser. The close is the engine's guarded
 * one, so a race that turns the checkout dirty after the precheck still removes nothing: that close answers
 * `{ kind: "risk" }` and raises its own card, which this call reports as a refusal without raising a second one.
 */
export async function onPullRequestMerged(input: ShepherdMergedInput): Promise<ShepherdMergedResult> {
  const at = (input.now?.() ?? new Date()).toISOString();
  const state = await input.store.read();
  const lane = state.lanes.find((each) => each.id === input.laneId);
  if (!lane) throw new FactoryNotFoundError(`Unknown lane: ${input.laneId}`);
  if (!lane.worktree) {
    const closed = await input.close(lane.id);
    if (closed.kind === "risk") {
      return { kind: "refused", laneId: lane.id, risks: closed.risks.map(worktreeRiskOf), reason: "The lane's close refused: it reported a worktree risk.", card: CLOSE_GUARD_HEADLINE, at };
    }
    return {
      kind: "closed",
      lane: closed.lane,
      ...(closed.cleanup !== undefined ? { cleanup: closed.cleanup } : {}),
      at,
    };
  }
  const worktree = lane.worktree;
  const inspection = await input.cleanup.inspect({ repository: worktree.repository, path: worktree.path, branch: worktree.branch });
  const sessionsArchived = await (input.sessionsArchived?.(lane) ?? Promise.resolve(true));
  const decision = mergedCleanupDecision({ worktree, inspection, sessionsArchived });
  if (decision.kind === "refuse") {
    // One merged cleanup card per lane: a second settle while it is open reports that card instead of raising another.
    const existing = state.decisions.find(
      (each) => each.laneId === lane.id && each.status === "open" && each.impact.headline === MERGED_CLEANUP_HEADLINE,
    );
    if (existing !== undefined) {
      return { kind: "refused", laneId: lane.id, risks: decision.risks, reason: decision.reason, decisionId: existing.id, card: MERGED_CLEANUP_HEADLINE, at };
    }
    const card = mergedCleanupCard({ lane, decision });
    const raised = await input.raise(card).catch(() => undefined);
    return {
      kind: "refused",
      laneId: lane.id,
      risks: decision.risks,
      reason: decision.reason,
      ...(raised !== undefined ? { decisionId: raised.id } : {}),
      card: MERGED_CLEANUP_HEADLINE,
      at,
    };
  }
  if (decision.kind === "skip") return { kind: "skipped", laneId: lane.id, reason: decision.reason, at };
  const closed = await input.close(lane.id);
  if (closed.kind === "risk") {
    // The close re-inspected and found work the precheck did not (or raised its own card): report it, raise nothing new.
    const latest = await input.store.read().catch(() => state);
    const openCard = latest.decisions.find(
      (each) => each.laneId === lane.id && each.status === "open" && each.impact.headline === CLOSE_GUARD_HEADLINE,
    );
    return {
      kind: "refused",
      laneId: lane.id,
      risks: closed.risks.map(worktreeRiskOf),
      reason: "The lane's close refused: its checkout holds work again.",
      ...(openCard !== undefined ? { decisionId: openCard.id } : {}),
      card: CLOSE_GUARD_HEADLINE,
      at,
    };
  }
  return {
    kind: "closed",
    lane: closed.lane,
    ...(closed.cleanup !== undefined ? { cleanup: closed.cleanup } : {}),
    at,
  };
}

/** What stopping and dismissing one pull request's shepherd watcher found and did. */
export type DismissedShepherdWatcher = {
  watcherId: string;
  state: WatcherState;
  stopped: boolean;
  dismissed: boolean;
  /** Why the watcher was left in place when it could not be stopped or dismissed. */
  reason?: string;
};

/** What `dismissShepherdWatcher` did for one pull request's shepherd watchers. */
export type DismissShepherdWatcherResult = { laneId: string; watchers: DismissedShepherdWatcher[] };

/**
 * Stop and dismiss every shepherd watcher of this conversation that waits on this pull request. Each running
 * watcher is stopped first, through the watcher service's optional `stop`; a service without it, or one that
 * refuses a stop or removal, is reported on that watcher rather than thrown, so an ending lane records what was
 * left behind instead of failing its close. Returns every matching watcher and what happened to each.
 */
export async function dismissShepherdWatcher(input: {
  sessionId: string;
  prUrl: string;
  laneId: string;
  watchers: ShepherdWatcherPort;
}): Promise<DismissShepherdWatcherResult> {
  const prUrl = input.prUrl.trim();
  const listed = await input.watchers.list(input.sessionId);
  const matching = listed.filter((watcher) => isShepherdWatcher(watcher) && watcher.target === prUrl);
  const watchers: DismissedShepherdWatcher[] = [];
  for (const existing of matching) {
    let stopped = false;
    let dismissed = false;
    let reason: string | undefined;
    if (existing.state === "running") {
      if (input.watchers.stop === undefined) {
        reason = "The watcher service cannot stop a watcher.";
      } else {
        try {
          await input.watchers.stop(input.sessionId, existing.id);
          stopped = true;
        } catch (error) {
          reason = `The watcher could not be stopped: ${messageOf(error)}`;
        }
      }
    }
    if (reason === undefined) {
      if (input.watchers.remove === undefined) {
        reason = "The watcher service cannot remove a watcher.";
      } else {
        try {
          await input.watchers.remove(input.sessionId, existing.id);
          dismissed = true;
        } catch (error) {
          reason = `The watcher could not be dismissed: ${messageOf(error)}`;
        }
      }
    }
    watchers.push({
      watcherId: existing.id,
      state: existing.state,
      stopped,
      dismissed,
      ...(reason !== undefined ? { reason } : {}),
    });
  }
  return { laneId: input.laneId, watchers };
}

/** What `onPullRequestClosed` did to the lane's watcher of that pull request. */
export type ShepherdClosedResult = { laneId: string; watcherId?: string; stopped: boolean; dismissed: boolean; reason?: string };

/**
 * Stop and dismiss the lane's shepherd watcher when its pull request closed without merging. Merging is the only
 * end a lane has, so the lane itself is left exactly as it was: its leader, its checkout and its ledger stay for the
 * operator, and only the watcher that was waiting on a pull request that no longer exists is settled. A watcher that
 * is already settled is dismissed when the service can remove it, and a conversation with no watcher of that pull
 * request answers `stopped: false` with the reason.
 */
export async function onPullRequestClosed(input: {
  sessionId: string;
  prUrl: string;
  laneId: string;
  watchers: ShepherdWatcherPort;
}): Promise<ShepherdClosedResult> {
  const prUrl = input.prUrl.trim();
  const result = await dismissShepherdWatcher({ ...input, prUrl });
  const first = result.watchers[0];
  if (first === undefined) {
    return { laneId: input.laneId, stopped: false, dismissed: false, reason: `No shepherd watcher of ${clip(prUrl, 200)} is running for this conversation.` };
  }
  const reasons = result.watchers.flatMap((watcher) => watcher.reason !== undefined ? [watcher.reason] : []);
  return {
    laneId: input.laneId,
    watcherId: first.watcherId,
    stopped: result.watchers.some((watcher) => watcher.stopped),
    dismissed: result.watchers.every((watcher) => watcher.dismissed),
    ...(reasons.length > 0 ? { reason: reasons.join("; ") } : {}),
  };
}

/** The lane-store calls `withdrawStalePullRequestCards` needs, kept to exactly the three the gateway's `beforeReport`
 * hook used. */
export type WithdrawStalePullRequestCardsStore = {
  read(): Promise<Pick<FactoryState, "lanes" | "artifacts">>;
  supersedePullRequestCards(input: SupersedePullRequestCardsInput): Promise<SupersededPullRequestCards>;
  recordArtifact(input: RecordArtifactInput): Promise<unknown>;
};

/** What `withdrawStalePullRequestCards` did for a settled watcher: stale GitHub-action cards withdrawn, none to
 *  withdraw, supersede refused, or nothing applicable. */
export type WithdrawStalePullRequestCardsResult =
  | { action: "ignored"; reason: "not-stale" | "no-lane" }
  | {
    action: "withdrawn" | "unchanged" | "failed";
    laneId: string;
    /** The reason recorded on the dismissed cards and lane notes. */
    reason: string;
    settle: "closed" | "changed";
    attention?: string;
    dismissed: FactoryDecision[];
    error?: string;
  };

/**
 * The lane-level `beforeReport` effect of a settled shepherd watcher: when the pull request closed without merging
 * (exit 1) or changed (exit 3), withdraw the lane's open merge and mark-ready cards before the leader is told and
 * record the same lane notes the gateway wrote — `Merge card withdrawn` for cards withdrawn,
 * `Pull request cards not withdrawn` when supersede failed, and `Pull request closed without merging` for a close.
 * A merge (exit 0), any other settle, or a watcher whose target names no stored lane does nothing. Never throws for
 * a store rejection; the watcher service still announces the settle.
 */
export async function withdrawStalePullRequestCards(input: {
  watcher: Pick<Watcher, "purpose" | "state" | "exitCode" | "lastLine" | "target">;
  store: WithdrawStalePullRequestCardsStore;
}): Promise<WithdrawStalePullRequestCardsResult> {
  const { watcher, store } = input;
  const outcome = shepherdSettleOutcome(watcher);
  const attention = shepherdAttentionOutcome(watcher);
  const closed = outcome === "closed";
  if (!closed && attention === undefined) return { action: "ignored", reason: "not-stale" };
  const lane = laneWithPullRequest(await store.read(), watcher.target);
  if (lane === undefined) return { action: "ignored", reason: "no-lane" };
  const reason = closed
    ? `Pull request ${watcher.target} closed without merging.`
    : `Pull request ${watcher.target} needs attention: ${attention}`;
  let dismissed: FactoryDecision[] = [];
  let failure: string | undefined;
  try {
    dismissed = (await store.supersedePullRequestCards({ laneId: lane.id, reason })).dismissed;
  } catch (error) {
    failure = messageOf(error);
  }
  if (dismissed.length > 0) {
    const cards = dismissed.map((each) => each.id).join(", ");
    await store.recordArtifact({
      laneId: lane.id,
      kind: "note",
      label: "Merge card withdrawn",
      content: `${reason} Withdrew ${String(dismissed.length)} open GitHub action card${dismissed.length === 1 ? "" : "s"} (${cards}).`,
    }).catch(() => undefined);
  } else if (failure !== undefined) {
    await store.recordArtifact({
      laneId: lane.id,
      kind: "note",
      label: "Pull request cards not withdrawn",
      content: `${reason} Its open GitHub action cards could not be withdrawn: ${failure}`,
    }).catch(() => undefined);
  }
  if (closed) {
    await store.recordArtifact({
      laneId: lane.id,
      kind: "note",
      label: "Pull request closed without merging",
      content: `${reason} The lane stays open.`,
    }).catch(() => undefined);
  }
  return {
    action: failure !== undefined ? "failed" : dismissed.length > 0 ? "withdrawn" : "unchanged",
    laneId: lane.id,
    reason,
    settle: closed ? "closed" : "changed",
    ...(attention !== undefined ? { attention } : {}),
    dismissed,
    ...(failure !== undefined ? { error: failure } : {}),
  };
}

/** The lane-store calls `rearmShepherdWatcherAfterChange` needs, kept to the two the gateway's re-arm branch used. */
export type RearmShepherdWatcherStore = {
  read(): Promise<Pick<FactoryState, "lanes" | "artifacts">>;
  recordArtifact(input: RecordArtifactInput): Promise<unknown>;
};

/** What `rearmShepherdWatcherAfterChange` did: re-armed (or left a live watcher) on a lane still in hand, skipped, or
 *  recorded why the watcher was not re-armed. */
export type RearmShepherdWatcherResult = {
  laneId?: string;
  action?: "started" | "rearmed" | "replaced" | "left_alone" | "failed" | "skipped";
  error?: string;
};

/**
 * The lane-level `onSettled` effect of a shepherd watcher that reported a change (exit 3): re-arm the same pull
 * request's watcher for a lane still in hand, using the lane's current leader session (falling back to the settling
 * watcher's conversation when it names none). A lane that is missing or terminal, or a watcher that is not an exit-3
 * change, does nothing. When ensuring the watcher fails (an error answer or a throw), records the
 * `Shepherd watcher not re-armed` lane note and answers `action: "failed"` with the error; never throws.
 */
export async function rearmShepherdWatcherAfterChange(input: {
  watcher: Pick<Watcher, "purpose" | "state" | "exitCode" | "lastLine" | "target">;
  sessionId: string;
  store: RearmShepherdWatcherStore;
  ensureWatcher: (input: { lane: FactoryLane; sessionId: string; prUrl: string }) => Promise<FactoryShepherdWatchResult>;
}): Promise<RearmShepherdWatcherResult> {
  const attention = shepherdAttentionOutcome(input.watcher);
  if (attention === undefined) return { action: "skipped" };
  const lane = laneWithPullRequest(await input.store.read(), input.watcher.target);
  if (lane === undefined) return { action: "skipped" };
  if (isTerminalLaneStatus(lane.status)) return { laneId: lane.id, action: "skipped" };
  const leaderSessionId = lane.leaderSessionId ?? input.sessionId;
  let action: RearmShepherdWatcherResult["action"];
  let error: string | undefined;
  try {
    const result = await input.ensureWatcher({ lane, sessionId: leaderSessionId, prUrl: input.watcher.target });
    if (result.ok) action = result.action;
    else error = result.error;
  } catch (caught) {
    error = messageOf(caught);
  }
  if (error !== undefined) {
    await input.store.recordArtifact({
      laneId: lane.id,
      kind: "note",
      label: "Shepherd watcher not re-armed",
      content: `The pull request changed (${attention}) and its shepherd watcher on ${input.watcher.target} was not re-armed: ${error}`,
    }).catch(() => undefined);
    return { laneId: lane.id, action: "failed", error };
  }
  return { laneId: lane.id, action };
}

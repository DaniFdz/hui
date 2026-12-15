/**
 * What a stretch's calls prove and how a call measures its clock: the duration a tool row draws, and the file,
 * pull-request, issue and session references a call can prove from its own call data. Pure wording and extraction, so
 * the Reasoning Summary card (`lib/reasoning-summary.ts`), `views/chat/reasoning-summary.ts` and the tool row helpers
 * (`views/chat/tool-call-group.ts`) only draw what this decides.
 */
import { toolFilePath } from "./tool-cards.ts";
import type { ToolItem } from "./tool-kinds.ts";

/** A clock as a tool row writes it: `12s`, `3m 04s`, `1h 02m`. Padding seconds keeps a counting clock from jittering
 * the header's width; a span under a second reads `0s`, never a fraction. */
export function activityDuration(ms: number | undefined): string | undefined {
  if (ms === undefined || !Number.isFinite(ms) || ms < 0) return undefined;
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`;
  return `${Math.floor(seconds / 3600)}h ${String(Math.floor(seconds / 60) % 60).padStart(2, "0")}m`;
}

/** What a call proved about where it happened, in the order its row draws it. */
export type ToolReference =
  | { kind: "file"; path: string }
  | { kind: "pull" | "issue"; number: number; href: string }
  | { kind: "session"; query: string };

const PULL_REQUEST = /https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/(pull|issues)\/\d+/gu;
const SESSION_REFERENCE = /session:([A-Za-z0-9][A-Za-z0-9_-]*)/gu;
/** The OS temp roots: a path under them is scratch the agent wrote and threw away, not a file worth a chip. */
const TEMPORARY_PATH = /^\/(?:private\/)?(?:tmp|var\/tmp|var\/folders)\//u;

/** What the call itself carries: its arguments and the output the model got, never a request for more. */
function callText(item: ToolItem): string {
  let args = "";
  if (typeof item.args === "string") args = item.args;
  else if (item.args !== undefined) {
    try {
      args = JSON.stringify(item.args) ?? "";
    } catch {
      args = "";
    }
  }
  return `${args}\n${item.output ?? ""}`;
}

/** The references one call's own data proves, in the row's order (its file, its pull requests and issues, then the
 * sessions it named), deduplicated and capped so a row cannot grow a wall of chips. A link no call printed and a session
 * no call named with `session:<id>` are left out rather than guessed. */
export function toolReferences(item: ToolItem, limit = 3): ToolReference[] {
  const references: ToolReference[] = [];
  const path = toolFilePath(item);
  if (path) references.push({ kind: "file", path });
  const text = callText(item);
  const seen = new Set<string>();
  for (const match of text.matchAll(PULL_REQUEST)) {
    if (seen.has(match[0])) continue;
    seen.add(match[0]);
    references.push({ kind: match[1] === "pull" ? "pull" : "issue", number: Number(match[0].slice(match[0].lastIndexOf("/") + 1)), href: match[0] });
  }
  for (const match of text.matchAll(SESSION_REFERENCE)) {
    const query = match[1]!;
    if (seen.has(`session:${query}`)) continue;
    seen.add(`session:${query}`);
    references.push({ kind: "session", query });
  }
  return references.slice(0, limit);
}

/** Whether a reference belongs on the summary's chip line: a file under a temp root is scratch unless the conversation
 * itself works there, and a chip that cannot go anywhere is left off rather than drawn dead. */
export function usefulReference(reference: ToolReference, cwd?: string): boolean {
  if (reference.kind !== "file" || !TEMPORARY_PATH.test(reference.path)) return true;
  if (!cwd) return false;
  // Trimming the slashes leaves the root itself empty, and a conversation rooted at `/` works in every temp root.
  const root = cwd.replace(/\/+$/u, "");
  return root === "" || reference.path === root || reference.path.startsWith(`${root}/`);
}

/** The chip a pull request or issue reads as: `PR #580`, `Issue #12`. Its number is all the call proved. */
export function toolReferenceLabel(reference: Extract<ToolReference, { kind: "pull" | "issue" }>): string {
  return `${reference.kind === "pull" ? "PR" : "Issue"} #${reference.number}`;
}

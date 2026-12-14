/** Agent findings in Run status: a helper's and this session's suggest_task cards aggregated as findings, their
 * severities, live arrival while the panel stays open, the agent filters, and a finding opening its suggestion card
 * (AGENT-082). */
import { expect, type Screen } from "e2e";
import { test } from "../../fixtures/hui.ts";
import { expectChatTitle } from "../sess/chat-header.ts";
import { openRunStatus } from "./run-status.ts";

type Call = { name: string; input: Record<string, unknown> };

const call = (name: string, input: Record<string, unknown>) => `E2E_CALL:${Buffer.from(JSON.stringify({ name, input })).toString("base64url")}`;
const calls = (...list: Call[]) => `E2E_CALL:${Buffer.from(JSON.stringify(list)).toString("base64url")}`;
/** A helper's finding held before its tool call runs, so the open panel receives it only once the test lets go. */
const holdFinding = (entry: Call) => `E2E_HOLD_FINDING:${Buffer.from(JSON.stringify(entry)).toString("base64url")}`;
/** A `suggest_task` call: its title, its severity and where the problem is, plus the problem and fix text a finding row
 * and an opened card read. */
const suggest = (title: string, severity: string, location: string, problem: string): Call => ({
  name: "suggest_task",
  input: { title, severity, location, problem, fix: `Confirm the root cause and fix it: ${title}.` },
});
const helper = (label: string, task: string): Call => ({ name: "sessions_spawn", input: { label, task } });

const OWN = { title: "Pager skips the last row", problem: "After a filter change the pager drops its last row.", location: "pager.ts:10" } as const;
const WARNING = { title: "Constant could be immutable", location: "Pool.sol:12" } as const;
const CRITICAL = { title: "Return value of transfer not checked", problem: "The transfer call's return value is never checked.", location: "Token.sol:88" } as const;
const SLOW = "Slow auditor";
const GAS = "Gas review";

/** A session snapshot's findings and helpers, as the gateway answers `POST /__hui/sessions/:id/open`. */
type Opened = {
  snapshot: {
    findings?: readonly Record<string, unknown>[];
    subagents?: readonly { title?: string; status?: string }[];
  };
};

/** What a snapshot records of a finding, in one line per finding, sorted so two findings recorded in the same
 * millisecond cannot reorder the check. */
const recordedLine = (finding: Record<string, unknown>) =>
  `${String(finding["severity"])} from ${String(finding["agent"])}: ${String(finding["title"])} at ${String(finding["location"] ?? "")}`;
const active = (status: string | undefined) => status === "running" || status === "starting" || status === "queued";

/** The suggestion card a finding names in the open transcript, by its title. */
const card = (screen: Screen, title: string) => screen.getByTestId("suggested-task").filter({ hasText: title });

/** One feed row, by the selector its class gives it: the test reads its entrance animation there. */
const FEED_ROW = ".chat-run-status__finding";

test("findings from a session and its helpers arrive live in Run status, filter by agent and open their suggestion cards", { tags: ["AGENT-082"] }, async ({ screen, hui }) => {
  const session = await hui.createSession({ title: "Findings parent" });
  await hui.open(`/sessions/${session.id}`);

  // One turn records this session's own note and starts two helpers: one holds its critical finding until the test
  // releases it, the other records a warning on its own.
  const slow = helper(SLOW, holdFinding(suggest(CRITICAL.title, "critical", CRITICAL.location, CRITICAL.problem)));
  const gasFinding = suggest(WARNING.title, "warning", WARNING.location, "The pool's constant is written once and never changes.");
  const gas = helper(GAS, call(gasFinding.name, gasFinding.input));
  await hui.prompt(session, calls(suggest(OWN.title, "note", OWN.location, OWN.problem), slow, gas));

  // The held helper is mid-turn: nothing of its finding is recorded yet.
  await hui.provider.held();
  const snapshotOf = async () => (await hui.api<Opened>("POST", `/__hui/sessions/${session.id}/open`)).snapshot;
  await expect.poll(async () => {
    const snapshot = await snapshotOf();
    const slowHelper = (snapshot.subagents ?? []).find((entry) => entry.title === SLOW);
    return {
      recorded: (snapshot.findings ?? []).map(recordedLine).sort(),
      slow: active(slowHelper?.status) ? "active" : String(slowHelper?.status ?? "missing"),
    };
  }, { timeout: 60_000 }).toEqual({
    recorded: [
      `note from Findings parent: ${OWN.title} at ${OWN.location}`,
      `warning from ${GAS}: ${WARNING.title} at ${WARNING.location}`,
    ],
    slow: "active",
  });

  // The closed pill counts the findings, and a closed panel builds no Findings rows at all.
  const trigger = screen.getByTestId("run-status-trigger");
  await expect(trigger).toBeVisible();
  await expect(trigger).toHaveAccessibleName(/2 findings/u);
  await expect(screen.getByTestId("run-status-findings")).toHaveCount(0);

  const popover = await openRunStatus(screen);
  const findings = popover.getByTestId("run-status-findings");
  await expect(findings).toBeVisible();
  // The section head carries the nonzero severities, and the feed the two findings recorded so far.
  await expect.poll(async () => hui.textOf(findings), { timeout: 30_000 }).toContain("1 warning · 1 note");
  const warningRow = findings.getByRole("button", { name: /^Warning finding: Constant could be immutable, from Gas review, at Pool\.sol:12, /u });
  const noteRow = findings.getByRole("button", { name: /^Note finding: Pager skips the last row, from this session, at pager\.ts:10, /u });
  await expect(warningRow).toBeVisible();
  await expect(noteRow).toBeVisible();
  const criticalRow = findings.getByRole("button", { name: /^Critical finding: Return value of transfer not checked, from Slow auditor, at Token\.sol:88, /u });
  await expect(criticalRow).toBeHidden();

  // The agent rows name the running helper and this session, each with its finding counts.
  const agents = findings.getByRole("group", { name: "Finding agents" });
  const slowAgent = agents.getByRole("button", { name: /^Slow auditor, /u });
  await expect(slowAgent).toHaveAccessibleName(/^Slow auditor, running, /u);
  await expect(agents.getByRole("button", { name: /^This session, /u })).toBeVisible();

  // Releasing the held helper records its critical finding while the panel stays open: the row arrives in the feed,
  // the totals change, and the helper's row settles with its finding.
  await hui.provider.release();
  await expect(criticalRow).toBeVisible();
  await expect.poll(async () => hui.textOf(findings), { timeout: 60_000 }).toContain("1 critical · 1 warning · 1 note");
  await expect(slowAgent).toHaveAccessibleName(/^Slow auditor, completed, .*1 critical finding/u);

  // Pressing an agent filters the feed to it, and pressing it again brings the whole tree back.
  await slowAgent.tap();
  await expect(slowAgent).toHaveAttribute("aria-pressed", "true");
  await expect(criticalRow).toBeVisible();
  await expect(warningRow).toBeHidden();
  await expect(noteRow).toBeHidden();
  await slowAgent.tap();
  await expect(slowAgent).toHaveAttribute("aria-pressed", "false");
  await expect(warningRow).toBeVisible();
  await expect(noteRow).toBeVisible();

  // This session's own finding closes the panel and expands its card in place, with its severity chip and location.
  await noteRow.tap();
  const ownCard = card(screen, OWN.title);
  await expect(ownCard.getByRole("heading", { name: "Problem" })).toBeVisible();
  await expect(ownCard.getByText(OWN.problem, { exact: true })).toBeVisible();
  await expect(ownCard.getByText("Note", { exact: true })).toBeVisible();
  await expect(ownCard.getByText(OWN.location, { exact: true })).toBeVisible();
  await expect(popover).toBeHidden();
  // The close hands no focus back to the pill once the card's reveal has focused its summary.
  await expect(ownCard.getByTestId("suggestion-summary")).toBeFocused();

  // Dismissing this session's own card drops its finding from the tree: the closed pill's count and the reopened
  // section follow, and the note row is gone.
  await ownCard.getByRole("button", { name: "Dismiss suggestion" }).tap();
  await expect.poll(async () => ((await snapshotOf()).findings ?? []).map(recordedLine).sort(), { timeout: 30_000 }).toEqual([
    `critical from ${SLOW}: ${CRITICAL.title} at ${CRITICAL.location}`,
    `warning from ${GAS}: ${WARNING.title} at ${WARNING.location}`,
  ]);
  await expect(ownCard).toBeHidden();
  await expect(trigger).toHaveAccessibleName(/2 findings \(1 critical · 1 warning\)/u);

  // A helper's finding opens that helper's session with its own card expanded.
  const reopened = await openRunStatus(screen);
  const reopenedFindings = reopened.getByTestId("run-status-findings");
  await expect.poll(async () => hui.textOf(reopenedFindings), { timeout: 30_000 }).toContain("1 critical · 1 warning");
  await expect(reopenedFindings.getByRole("button", { name: /^Note finding: Pager skips the last row/u })).toHaveCount(0);
  const reopenedCritical = reopenedFindings.getByRole("button", { name: /^Critical finding: Return value of transfer not checked, /u });
  await expect(reopenedCritical).toBeVisible();
  await reopenedCritical.tap();
  await expectChatTitle(screen, SLOW);
  const childCard = card(screen, CRITICAL.title);
  await expect(childCard.getByRole("heading", { name: "Problem" })).toBeVisible();
  await expect(childCard.getByText(CRITICAL.problem, { exact: true })).toBeVisible();
  await expect(childCard.getByText("Critical", { exact: true })).toBeVisible();
  await expect(childCard.getByText(CRITICAL.location, { exact: true })).toBeVisible();
});

test("a finding row animates into the feed, and reduced motion takes that entrance away", { tags: ["AGENT-082"] }, async ({ screen, hui }) => {
  const entrance = async () => (await hui.selectorAnimation(FEED_ROW))?.animationName ?? "";
  await hui.reducedMotion("no-preference");
  const session = await hui.createSession({ title: "Finding entrance" });
  await hui.open(`/sessions/${session.id}`);
  await hui.prompt(session, call("suggest_task", suggest("Toast never dismisses", "warning", "toast.ts:4", "The toast stays until a reload.").input));
  // A conversation holding only findings keeps the pill, labelled Status, naming its one finding and severity.
  const trigger = screen.getByTestId("run-status-trigger");
  await expect(trigger).toBeVisible();
  await expect(trigger).toHaveAccessibleName(/^Run status: Status, 1 finding \(1 warning\)/u);
  const popover = await openRunStatus(screen);
  await expect(popover.getByTestId("run-status-findings").getByRole("button", { name: /^Warning finding: Toast never dismisses/u })).toBeVisible();
  expect(await entrance()).not.toBe("");
  expect(await entrance()).not.toBe("none");

  // The same row in a window that asks for reduced motion draws at once, with no entrance at all.
  await hui.reducedMotion("reduce");
  const quiet = await hui.createSession({ title: "Finding entrance quiet" });
  await hui.open(`/sessions/${quiet.id}`);
  await hui.prompt(quiet, call("suggest_task", suggest("Empty note shows a blank row", "note", "notes.ts:9", "A note with no body draws an empty row.").input));
  const quietPopover = await openRunStatus(screen);
  await expect(quietPopover.getByTestId("run-status-findings").getByRole("button", { name: /^Note finding: Empty note shows a blank row/u })).toBeVisible();
  expect(await entrance()).toBe("none");
  await hui.reducedMotion("no-preference");
});

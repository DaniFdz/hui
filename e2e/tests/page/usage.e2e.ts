/** Usage reports the tokens and recorded PI cost estimates of real turns, and follows its range, chart, search and sort (PAGE-021). */
import { expect, type Screen } from "e2e";
import { test, type Hui } from "../../fixtures/hui.ts";
import type { UsageReport } from "../../../src/api/schema/diagnostics.ts";

async function richTurn(screen: Screen, hui: Hui, title: string) {
  const session = await hui.createSession({ title });
  await hui.open(`/sessions/${session.id}`);
  await expect(screen.getByLabel("Session status: Idle")).toBeVisible();
  await screen.getByLabel("Message").fill("E2E_RICH");
  await screen.getByRole("button", "Send message").tap();
  await expect(screen.getByTestId("transcript").getByText("Tool complete")).toBeVisible();
  await expect(screen.getByLabel("Session status: Idle")).toBeVisible();
  return session;
}

/**
 * The range the control reports, read from the wrapper's own ISO attributes. A committed date renders in the page's
 * locale format inside the fields, so their text is never a value to compare with an ISO day; the host carries the
 * same value the page loads by, whichever side drew the fields.
 */
async function shownRange(screen: Screen) {
  const range = screen.getByTestId("usage-range");
  return { from: (await range.getAttribute("from")) ?? "", to: (await range.getAttribute("to")) ?? "" };
}

/** A day written the way a locale-formatted field writes it: the day number, alone between its separators. */
function showsDay(iso: string) {
  return new RegExp(`(?:^|\\D)0?${Number(iso.slice(8))}(?:\\D|$)`, "u");
}

/** The ISO day `days` after `iso`. */
function addDays(iso: string, days: number) {
  return new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

/** The same day of the next month; `iso` is always a mid-month day here, which every month has. */
function nextMonth(iso: string) {
  const [year, month] = iso.split("-").map(Number) as [number, number];
  return `${month === 12 ? year + 1 : year}-${String(month === 12 ? 1 : month + 1).padStart(2, "0")}-${iso.slice(8)}`;
}

test("Usage reports a real turn's tokens, its recorded PI cost and its session", { tags: ["PAGE-021"], platforms: ["web"] }, async ({ screen, hui }) => {
  const meter = screen.getByTestId("usage-meter");
  const sessions = screen.getByTestId("usage-sessions");
  const rows = () => sessions.getByTestId("usage-session-row");
  const chart = screen.getByTestId("usage-chart");

  await richTurn(screen, hui, "Usage coverage");
  for (const text of ["USAGE_BEFORE_COMPACTION", `USAGE_KEPT ${"kept ".repeat(400)}`]) {
    await screen.getByLabel("Message").fill(text);
    await screen.getByRole("button", "Send message").tap();
    await expect(screen.getByLabel("Session status: Idle")).toBeVisible();
    await expect(screen.getByTestId("transcript").getByText(text, { exact: true })).toBeVisible();
  }
  await hui.open("/usage");
  await expect(screen.getByTestId("usage-report")).toBeVisible();

  await expect(meter).toBeVisible();
  await expect(meter).toContainText("tokens", { ignoreCase: true });
  await expect(meter).toContainText("PI cost estimate", { ignoreCase: true });
  await expect(meter).toContainText("$0.00");
  await expect(meter).toContainText(/\d+ sessions? · avg/u, { ignoreCase: true });
  await expect(meter.getByRole("table", { name: "Tokens by type" })).toBeVisible();
  await expect(meter.getByRole("rowheader", { name: /Output/u })).toBeVisible();
  await expect(meter.getByRole("columnheader", { name: "Share" })).toBeVisible();
  await expect(meter).not.toContainText("Unavailable", { ignoreCase: true });
  await expect(chart.getByRole("button", /· [1-9][\d,]* tokens · \$0\.00 · /u)).toBeVisible();
  await expect(screen.getByText("hui-e2e/fixture", { exact: false })).toBeVisible();
  // The row carries the model's share as its own text. The sentence that pressing it filters the list is the tooltip,
  // which a touch pointer never opens, so it is read as the tooltip's content rather than as something on screen.
  const modelRow = screen.getByTestId("usage-models").getByRole("button", /fixture/u);
  await expect(modelRow).toContainText(/\d+ tokens/u);
  await expect(modelRow).toContainText(/\d+%/u);
  await expect(modelRow).toHaveAttribute("data-hui-tooltip", /· [\d,.]+ tokens · \d+% · Click to show only these sessions$/u);

  const beforeCompaction = await meter.allTextContents();
  await expect(rows().getByRole("button", /^Usage coverage/u)).toBeVisible();
  await rows().getByRole("button", /^Usage coverage/u).tap();
  await expect(screen.getByTestId("transcript").getByText("Tool complete")).toBeVisible();
  await screen.getByLabel("Message").fill("/compact");
  await screen.getByRole("button", "Send message").tap();
  await expect(screen.getByText(/Context compacted/u)).toBeVisible();
  await hui.open("/usage");
  const outsideEntries = screen.getByTestId("usage-unplaced");
  await expect(outsideEntries).toContainText("2 tokens, $0.00, for all recorded time");
  await expect.poll(() => meter.allTextContents()).toEqual(beforeCompaction);
  await screen.getByRole("button", /No recorded usage/u).first().tap();
  await screen.getByTestId("usage-selection").getByRole("button", /^Show only/u).tap();
  await expect(screen.getByText("No usage in this range.")).toBeVisible();
  await expect(outsideEntries).toContainText("2 tokens, $0.00, for all recorded time");
  await screen.getByRole("button", "All").tap();
  await expect(rows().getByRole("button", /^Usage coverage/u)).toBeVisible();
  await expect(outsideEntries).toContainText("2 tokens, $0.00, for all recorded time");
  await screen.getByPlaceholder("Search sessions by title, ID or model").fill("no matching session");
  await expect(screen.getByText("No sessions match your search.")).toBeVisible();
  await expect(outsideEntries).toContainText("2 tokens, $0.00, for all recorded time");
});

test("Usage follows its range, its time zone and its chart", { tags: ["PAGE-021"], platforms: ["web"] }, async ({ screen, hui }) => {
  const chart = screen.getByTestId("usage-chart");

  await richTurn(screen, hui, "Usage range");
  await hui.open("/usage");
  await expect(chart).toBeVisible();
  await expect(chart).toContainText(/\d{4}-\d{2}-\d{2} to \d{4}-\d{2}-\d{2} ·/u);
  await expect(screen.getByLabel("Range presets")).toBeVisible();
  await expect(screen.getByLabel("Chart metric")).toBeVisible();
  await expect(screen.getByLabel("Token breakdown")).toBeVisible();
  const chooseRange = async (preset: string, days: number) => {
    await screen.getByRole("button", preset).tap();
    await expect.poll(async () => { const { from, to } = await shownRange(screen); return (Date.parse(to) - Date.parse(from)) / 86_400_000 + 1; }).toBe(days);
    const range = await shownRange(screen);
    await expect(chart).toContainText(`${range.from} to ${range.to}`);
    return range;
  };
  for (const [preset, days] of [["Today", 1], ["7d", 7], ["90d", 90], ["1y", 366], ["All", 1]] as const) await chooseRange(preset, days);
  await chooseRange("1y", 366);
  await expect(chart).toContainText("Monthly token usage", { ignoreCase: true });
  await expect(chart.getByRole("button", /^[A-Z][a-z]{2} \d{4} · [\d,]+ tokens · /u).first()).toBeVisible();
  const calendar = screen.getByTestId("usage-heatmap");
  await expect(calendar).toBeVisible();
  await expect(calendar.getByRole("heading", "Daily activity")).toBeVisible();
  await chooseRange("90d", 90);
  await expect(chart).toContainText("Weekly token usage", { ignoreCase: true });
  await expect(calendar).toBeVisible();
  const selection = screen.getByTestId("usage-selection");
  const beforeSelection = await shownRange(screen);
  await chart.getByRole("button", / to [A-Z][a-z]{2} \d{1,2} · [\d,]+ tokens · /u).last().tap();
  await expect(selection).toBeVisible();
  await expect.poll(() => shownRange(screen)).toEqual(beforeSelection);
  await selection.getByRole("button", /^Show only/u).tap();
  await expect.poll(async () => { const { from, to } = await shownRange(screen); return (Date.parse(to) - Date.parse(from)) / 86_400_000 + 1; }).toBeLessThanOrEqual(7);
  const grouped = await shownRange(screen);
  await expect(chart).toContainText(`${grouped.from} to ${grouped.to}`);
  const month = await chooseRange("30d", 30);
  await expect(chart).toContainText("Daily token usage", { ignoreCase: true });
  await expect(screen.getByTestId("usage-heatmap")).toBeHidden();
  await screen.getByLabel("From").fill(month.to);
  await chooseRange("30d", 30);
  // The preset rewrites the control, so the field it was typed into shows the preset's start again, in its own format.
  await expect.poll(() => shownRange(screen)).toEqual(month);
  await expect(screen.getByLabel("From")).toHaveValue(showsDay(month.from));

  const zone = () => hui.picker(screen, { prefix: "Time zone:" });
  const pickZone = async (option: string) => {
    await zone().tap();
    await screen.getByTestId("picker-list", { visible: true }).getByText(option, { exact: true }).tap();
  };
  await pickZone("UTC");
  await expect(chart).toContainText("· UTC");
  await pickZone("Local");
  await expect(zone()).toHaveAttribute("aria-label", "Time zone: Local");
  await expect(screen.getByTestId("usage-report")).toHaveAttribute("aria-busy", "false");
  const beforeDisplay = await screen.getByTestId("usage-meter").allTextContents();

  for (let pass = 0; pass < 2; pass++) {
    await screen.getByRole("button", "Cost").tap();
    await expect(chart).toContainText("Daily cost estimates", { ignoreCase: true });
    await expect(screen.getByRole("button", "Total")).toBeHidden();
    await screen.getByRole("button", "Tokens").tap();
    await expect(chart).toContainText("Daily token usage", { ignoreCase: true });
  }
  await screen.getByRole("button", "By type").tap();
  await expect(screen.getByRole("button", "By type")).toHaveAttribute("aria-pressed", "true");
  await screen.getByRole("button", "Total").tap();
  await expect(screen.getByRole("button", "Total")).toHaveAttribute("aria-pressed", "true");
  const days = chart.getByRole("button", / · [\d,]+ tokens · /u);
  await days.first().press("End");
  await expect(days.last()).toBeFocused();
  await days.last().press("Home");
  await expect(days.first()).toBeFocused();
  await expect.poll(() => screen.getByTestId("usage-meter").allTextContents()).toEqual(beforeDisplay);

  await screen.getByRole("button", /· [1-9][\d,]* tokens · \$0\.00 · /u).tap();
  await expect(screen.getByTestId("usage-selection")).toBeVisible();
  await screen.getByTestId("usage-selection").getByRole("button", /^Show only/u).tap();
  await expect.poll(async () => { const { from, to } = await shownRange(screen); return from === to; }).toBe(true);
  const day = await shownRange(screen);
  await expect(chart).toContainText(`${day.from} to ${day.to}`);

  const week = await chooseRange("7d", 7);
  await screen.getByLabel("From").fill(week.to);
  await screen.getByRole("button", "Apply range").tap();
  await expect(chart).toContainText(`${week.to} to ${week.to}`);
  // A typed ISO date is still parsed by the field, and the range it applies is exactly that day at both ends.
  await expect.poll(() => shownRange(screen)).toEqual({ from: week.to, to: week.to });

  await chooseRange("30d", 30);
  await expect(screen.getByRole("button", /No recorded usage/u).first()).toBeVisible();
  await screen.getByRole("button", /No recorded usage/u).first().tap();
  await screen.getByTestId("usage-selection").getByRole("button", /^Show only/u).tap();
  await expect(screen.getByText("No usage in this range.")).toBeVisible();
});

test("Usage picks a day for each end of its range in the calendar beside From and To", { tags: ["PAGE-021"], platforms: ["web"] }, async ({ screen, hui }) => {
  const chart = screen.getByTestId("usage-chart");
  const range = screen.getByTestId("usage-range");
  const calendar = screen.getByRole("button", { name: /^Choose dates/u });
  const dialog = screen.getByRole("dialog", { name: "Choose dates" });

  await richTurn(screen, hui, "Usage calendar");
  await hui.open("/usage");
  await expect(chart).toBeVisible();

  /**
   * Every day the calendar draws, in order, with the ISO day it stands for. The library names a day in the page's locale
   * (*Monday, November 30, 2026*), so the ISO it carries on the cell is what a test can compare with the range it reads
   * back, on any machine.
   */
  const days = async () => Promise.all((await dialog.getByRole("gridcell").all()).map(async (cell) => ({
    cell,
    iso: (await cell.getAttribute("data-value")) ?? "",
  })));
  const dayCell = async (iso: string) => {
    const cell = (await days()).find((day) => day.iso === iso)?.cell;
    if (!cell) throw new Error(`the calendar drew no day for ${iso}`);
    return cell;
  };
  /** The day the calendar acts on: its roving focus stop carries the tab stop, and a key press starts from it. */
  const focusStop = async () => {
    for (const cell of await dialog.getByRole("gridcell").all()) if ((await cell.getAttribute("tabindex")) === "0") return cell;
    return undefined;
  };
  const focused = async () => {
    const cell = await focusStop();
    if (!cell) throw new Error("the calendar drew no focused day");
    return cell;
  };
  const focusedIso = async () => {
    const cell = await focusStop();
    return cell === undefined ? null : (await cell.getAttribute("data-value")) ?? null;
  };

  // One day first: the calendar opens on the selected day's month, so today's usage is inside the range applied below.
  await screen.getByRole("button", "Today").tap();
  await expect.poll(async () => { const { from, to } = await shownRange(screen); return from.length > 0 && from === to; }).toBe(true);
  const today = (await shownRange(screen)).from;
  const month = today.slice(0, 7);
  const middle = `${month}-15`;

  await calendar.tap();
  await expect(dialog).toBeVisible();
  await expect.poll(async () => (await days()).some((day) => day.iso === middle)).toBe(true);

  // The keyboard walks the calendar: a day at a time, a week at a time, to the ends of the week and a month at a time.
  await (await dayCell(middle)).press("ArrowRight");
  await expect.poll(focusedIso).toBe(addDays(middle, 1));
  await (await dayCell(middle)).press("ArrowDown");
  await expect.poll(focusedIso).toBe(addDays(middle, 7));
  await (await dayCell(middle)).press("End");
  await expect.poll(focusedIso).not.toBe(middle);
  const weekEnd = (await focusedIso()) ?? "";
  await (await focused()).press("Home");
  const weekStart = (await focusedIso()) ?? "";
  expect(Date.parse(weekEnd) - Date.parse(weekStart), "End and Home are the two ends of one week").toBe(6 * 86_400_000);
  expect(weekStart <= middle && middle <= weekEnd, "the week they jumped to holds the day they started from").toBe(true);
  await (await dayCell(middle)).press("PageDown");
  await expect.poll(focusedIso).toBe(nextMonth(middle));
  await (await focused()).press("PageUp");
  await expect.poll(focusedIso).toBe(middle);

  // A day for each end, one day apart: today and tomorrow, or today and yesterday when today is the month's last day.
  const lastDay = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).getUTCDate();
  const start = Number(today.slice(8)) === lastDay ? addDays(today, -1) : today;
  const end = addDays(start, 1);
  await (await dayCell(start)).press("Enter");
  // One end only: the calendar stays open and the field it filled shows that day.
  await expect(dialog).toBeVisible();
  await expect(screen.getByLabel("From")).toHaveValue(showsDay(start));
  await (await focused()).press("ArrowRight");
  await expect.poll(focusedIso).toBe(end);
  await (await focused()).press("Enter");
  await expect(dialog).toBeHidden();

  // Both ends are set: each field shows its own day, the control reports exactly those ISO days and the calendar button
  // names the range it would reopen on.
  await expect(screen.getByLabel("From")).toHaveValue(showsDay(start));
  await expect(screen.getByLabel("To")).toHaveValue(showsDay(end));
  await expect.poll(() => shownRange(screen)).toEqual({ from: start, to: end });
  await expect(range).toHaveAttribute("from", start);
  await expect(range).toHaveAttribute("to", end);
  await expect(calendar).toHaveAccessibleName(/^Choose dates, .+ to .+$/u);

  await screen.getByRole("button", "Apply range").tap();
  await expect(chart).toContainText(`${start} to ${end}`);
  await expect.poll(() => shownRange(screen)).toEqual({ from: start, to: end });

  // Escape closes it again and puts focus back on the button that opened it.
  await calendar.tap();
  await expect(dialog).toBeVisible();
  await (await focused()).press("Escape");
  await expect(dialog).toBeHidden();
  await expect(calendar).toBeFocused();
});

test("Usage searches its sessions by title, id or model, sorts them and reads them again", { tags: ["PAGE-021"], platforms: ["web"] }, async ({ screen, hui }) => {
  const sessions = screen.getByTestId("usage-session-rows");
  const meter = screen.getByTestId("usage-meter");
  const filter = screen.getByLabel("Filter sessions");
  const clear = screen.getByRole("button", "Clear search");
  const sort = hui.picker(screen, { prefix: "Sort sessions:" });
  const sortBy = async (option: string) => {
    await sort.tap();
    await screen.getByTestId("picker-list", { visible: true }).getByText(option, { exact: true }).tap();
    await expect(sort).toHaveAttribute("aria-label", `Sort sessions: ${option}`);
  };
  const rows = () => sessions.getByTestId("usage-session-row");
  // The page lists every session that recorded usage, a bot's chat included: the counts here are this test's own.
  const ours = () => rows().filter({ hasText: /Usage coverage/u });
  const titles = async () => (await ours().allTextContents())
    .map((text) => /Usage coverage (alpha|beta)/u.exec(text)?.[1] ?? text);

  const first = await richTurn(screen, hui, "Usage coverage alpha");
  await screen.getByLabel("Message").fill("E2E_RICH");
  await screen.getByRole("button", "Send message").tap();
  await expect(screen.getByLabel("Session status: Idle")).toBeVisible();
  await expect(screen.getByTestId("transcript").getByText("Tool complete")).toHaveCount(2);
  await richTurn(screen, hui, "Usage coverage beta");

  await hui.open("/usage");
  await expect(sessions).toBeVisible();
  await expect(ours()).toHaveCount(2);
  await expect.poll(titles).toEqual(["beta", "alpha"]);

  await sortBy("Tokens");
  await expect.poll(titles).toEqual(["alpha", "beta"]);
  await sortBy("Cost");
  await expect(ours()).toHaveCount(2);

  await filter.fill("alpha");
  await expect(rows()).toHaveCount(1);
  await expect(meter).toContainText(/\b1 session\b/iu);
  await expect(clear).toBeVisible();
  await filter.fill("nothing recorded matches this");
  await expect(screen.getByText("No sessions match your search.")).toBeVisible();
  await clear.tap();
  await expect(filter).toHaveValue("");
  await expect(ours()).toHaveCount(2);
  await expect(clear).toBeHidden();

  await filter.fill(first.id);
  await expect(rows()).toHaveCount(1);
  await clear.tap();
  await filter.fill("hui-e2e/fixture");
  await expect(ours()).toHaveCount(2);
  await clear.tap();

  const before = await meter.allTextContents();
  const calls = async () => (await hui.api<UsageReport>("GET", "/__hui/usage")).sessions.find(({ id }) => id === first.id)?.metrics.calls ?? 0;
  const recorded = await calls();
  await hui.api("POST", `/__hui/sessions/${first.id}/prompt`, { text: "E2E_RICH" });
  await expect.poll(calls).toBeGreaterThan(recorded);
  await screen.getByRole("button", "Refresh").tap();
  await expect.poll(() => meter.allTextContents()).not.toEqual(before);
  await expect(ours()).toHaveCount(2);
  await expect(screen.getByTestId("usage-report")).toBeVisible();
});
test("Usage starts a session that explains an expensive session or pull request, and says when it already did", { tags: ["PAGE-046"], platforms: ["web"] }, async ({ screen, hui }) => {
  const shipping = await hui.createSession({ title: "Shipping the checkout fix" });
  await hui.open(`/sessions/${shipping.id}`);
  await expect(screen.getByLabel("Session status: Idle")).toBeVisible();
  await screen.getByLabel("Message").fill("E2E_PULL_REQUEST");
  await screen.getByRole("button", "Send message").tap();
  const transcript = screen.getByTestId("transcript");
  await expect(transcript.getByText("Tool complete")).toBeVisible();
  await expect(screen.getByLabel("Session status: Idle")).toBeVisible();

  await hui.open("/usage");
  const sessions = screen.getByTestId("usage-sessions");
  const pullRequests = screen.getByTestId("usage-pull-requests");
  await expect(pullRequests).toBeVisible();
  await expect(pullRequests.getByText("hui-e2e/fixture#7")).toHaveAttribute("href", "https://github.com/hui-e2e/fixture/pull/7");
  await expect(pullRequests.getByTestId("usage-pull-request")).toContainText("Shipping the checkout fix");

  const row = sessions.getByTestId("usage-session-row");
  await row.getByRole("button", "Investigate why Shipping the checkout fix was expensive").tap();
  await expect(screen.getByTestId("session-title")).toHaveText('Why was "Shipping the checkout fix" expensive?');
  await expect(transcript.getByText('Why was "Shipping the checkout fix" expensive?', { exact: false })).toBeVisible();
  await expect(transcript.getByText("What it recorded", { exact: false })).toBeVisible();
  await expect(transcript.getByText("What to work out", { exact: false })).toBeVisible();
  await expect(transcript.getByText("All sessions in range", { exact: false })).toBeVisible();
  // The investigation's follow-ups arrive as cards the operator can start.
  await expect(screen.getByText("Suggested task", { exact: false })).toBeVisible();
  await expect(screen.getByText("Add a lint that fails on whole-file reads of generated files")).toBeVisible();
  const sessionReport = await hui.url();

  // The row says HUI already explained it, and its action opens that report
  // instead of starting a second one.
  await hui.open("/usage");
  await expect(row.getByTestId("usage-investigated")).toHaveText("Investigated");
  await row.getByRole("button", "Open the investigation of Shipping the checkout fix").tap();
  await expect.poll(() => hui.url()).toBe(sessionReport);
  await expect(transcript.getByText("What to work out", { exact: false })).toBeVisible();
  await expect(screen.getByRole("link", /Why was "Shipping the checkout fix" expensive\?/u)).toHaveCount(1);

  await hui.open("/usage");
  await expect(pullRequests).toBeVisible();
  await pullRequests.getByRole("button", "Investigate why hui-e2e/fixture#7 was expensive").tap();
  await expect(screen.getByTestId("session-title")).toHaveText("Why was hui-e2e/fixture#7 expensive?");
  await expect(transcript.getByText("The sessions behind it", { exact: false })).toBeVisible();
  await expect(transcript.getByText("Shipping the checkout fix", { exact: false })).toBeVisible();
  const pullRequestReport = await hui.url();

  await hui.open("/usage");
  await expect(pullRequests.getByTestId("usage-investigated")).toHaveText("Investigated");
  await pullRequests.getByRole("button", "Open the investigation of hui-e2e/fixture#7").tap();
  await expect.poll(() => hui.url()).toBe(pullRequestReport);
  await expect(screen.getByRole("link", /Why was hui-e2e\/fixture#7 expensive\?/u)).toHaveCount(1);
});

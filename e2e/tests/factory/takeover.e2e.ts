/** Taking over a Factory lane's conversations (FACTORY-011) and keeping the Factory's own conversations out of ordinary
 * session lists (FACTORY-012). */
import { expect } from "e2e";
import { test, type Hui } from "../../fixtures/hui.ts";
import { factoryLane } from "./fixtures.ts";

/** Turns the preview on through the gateway, as Labs' switch does. */
async function enableFactory(hui: Hui): Promise<void> {
  const settings = await hui.api<Record<string, unknown> & { labs: Record<string, unknown> }>("GET", "/__hui/settings");
  await hui.api("PUT", "/__hui/settings", { ...settings, labs: { ...settings.labs, factory: true } });
}

/** A sidebar row's accessible name for a session title. */
const row = (title: string) => new RegExp(`^${title}, status `, "u");

const paused = () => factoryLane({ status: "paused", waitingDecisionId: undefined });

test("Task View takes over the lane's leader session or a live worker session", { tags: ["FACTORY-011"], platforms: ["web"] }, async ({ screen, hui }) => {
  await enableFactory(hui);
  const leaderChat = await hui.createSession({ title: "Lane leader chat" });
  const workerChat = await hui.createSession({ title: "Implement the cache split" });
  const workers = await hui.answerAll("GET", /\/__hui\/factory\/lanes\/lane-e2e\/workers$/u, JSON.stringify({
    workers: [{ id: workerChat.id, title: "Implement the cache split", status: "running", updatedAt: new Date().toISOString() }],
  }));
  try {
    await hui.open("/factory?lane=lane-e2e");
    await expect(screen.getByTestId("factory-lane-takeover")).toBeVisible();
    await expect(screen.getByTestId("factory-takeover-session")).toBeVisible();
    const worker = screen.getByTestId("factory-lane-worker");
    await expect(worker).toContainText("Implement the cache split");
    await expect(worker).toContainText("Working");

    // Taking the worker over sends its own session id, then opens that conversation as an ordinary session.
    const workerTakeover = await hui.intercept("POST", /\/__hui\/factory\/lanes\/lane-e2e\/takeover$/u);
    await screen.getByLabel("Take over worker: Implement the cache split").tap();
    await workerTakeover.arrived();
    expect(JSON.parse(workerTakeover.request().body)).toEqual({ sessionId: workerChat.id });
    await workerTakeover.answer(JSON.stringify({
      lane: paused(), sessionId: workerChat.id, target: { kind: "session", id: workerChat.id },
    }));
    await expect.poll(() => hui.url()).toContain(`/sessions/${workerChat.id}`);
    await expect(screen.getByText("Implement the cache split").first()).toBeVisible();

    // The leader's own button names no session: the gateway answers its leader conversation.
    await hui.open("/factory?lane=lane-e2e");
    const leaderTakeover = await hui.intercept("POST", /\/__hui\/factory\/lanes\/lane-e2e\/takeover$/u);
    await screen.getByTestId("factory-takeover-session").tap();
    await leaderTakeover.arrived();
    expect(JSON.parse(leaderTakeover.request().body)).toEqual({});
    await leaderTakeover.answer(JSON.stringify({
      lane: paused(), sessionId: leaderChat.id, target: { kind: "session", id: leaderChat.id },
    }));
    await expect.poll(() => hui.url()).toContain(`/sessions/${leaderChat.id}`);
  } finally {
    await workers.stop();
  }
});

test("Task View shows Resume lane for a paused lane and a direct PR link when a PR artifact exists", { tags: ["FACTORY-011"], platforms: ["web"] }, async ({ screen, hui }) => {
  await enableFactory(hui);
  const pausedDetail = await hui.answerAll("GET", /\/__hui\/factory\/lanes\/lane-e2e$/u, JSON.stringify({
    lane: paused(),
    decisions: [],
    artifacts: [{
      id: "art-pr-782",
      laneId: "lane-e2e",
      stageId: "pr",
      kind: "pr",
      label: "DaniFdz/hui#782",
      href: "https://github.com/DaniFdz/hui/pull/782",
      createdAt: "2026-12-22T13:10:00.000Z",
    }],
  }));
  try {
    await hui.open("/factory?lane=lane-e2e");
    const prLink = screen.getByTestId("factory-lane-pr");
    await expect(prLink).toBeVisible();
    await expect(prLink).toContainText("DaniFdz/hui#782");
    const resumeButton = screen.getByTestId("factory-lane-resume");
    await expect(resumeButton).toBeVisible();
    const resuming = await hui.intercept("POST", /\/__hui\/factory\/lanes\/lane-e2e\/resume$/u);
    await resumeButton.tap();
    await resuming.arrived();
    await pausedDetail.stop();
    await resuming.answer(JSON.stringify({
      lane: factoryLane({ status: "running", waitingDecisionId: undefined }),
      decisions: [],
      artifacts: [{
        id: "art-pr-782",
        laneId: "lane-e2e",
        stageId: "pr",
        kind: "pr",
        label: "DaniFdz/hui#782",
        href: "https://github.com/DaniFdz/hui/pull/782",
        createdAt: "2026-12-22T13:10:00.000Z",
      }],
    }));
    await expect(screen.getByTestId("factory-lane-detail")).toContainText(/Running/iu);
    await expect(screen.getByTestId("factory-lane-resume")).toHaveCount(0);
  } finally {
    await pausedDetail.stop();
  }
});

test("Factory lanes and General Chief draw no row in the ordinary session list, and a taken-over one keeps its row", { tags: ["FACTORY-012"], platforms: ["web"] }, async ({ screen, hui }) => {
  await enableFactory(hui);
  await hui.createSession({ title: "Ordinary chat" });
  const started = await hui.api<{ lane: { id: string; leaderSessionId?: string } }>("POST", "/__hui/factory/lanes", {
    title: "Hidden lane", prompt: "Do the hidden lane work.", cwd: hui.workspace, worktree: false,
  });
  const leaderSessionId = started.lane.leaderSessionId;
  expect(leaderSessionId).toBeTruthy();
  const sessionsOf = async () => (await hui.api<{ groups: { sessions: { id: string; title: string }[] }[] }>("GET", "/__hui/sessions"))
    .groups.flatMap((group) => group.sessions);
  const leaderTitle = (await sessionsOf()).find((session) => session.id === leaderSessionId)?.title ?? "";
  expect(leaderTitle).toContain("Hidden lane");

  // Entering the Factory page creates General Chief's one conversation, which is a session record like any other.
  await hui.open("/factory");
  await expect(screen.getByTestId("factory-page")).toBeVisible();
  await expect.poll(async () => (await sessionsOf()).some((session) => session.title === "General Chief")).toBe(true);

  // The ordinary list still draws an ordinary conversation, and neither the lane's leader session nor General Chief.
  await hui.open("/");
  await hui.sessionList();
  await expect(screen.getByLabel(row("Ordinary chat"))).toBeVisible();
  await expect(screen.getByLabel(row(leaderTitle))).toHaveCount(0);
  await expect(screen.getByLabel(row("General Chief"))).toHaveCount(0);
  await expect(screen.getByTestId("session-row").filter({ hasText: leaderTitle })).toHaveCount(0);

  // Taking the lane's leader conversation over opens it as a session, and its row shows while it is in front.
  await hui.open(`/factory?lane=${started.lane.id}`);
  await expect(screen.getByTestId("factory-takeover-session")).toBeVisible();
  const session = await hui.intercept("POST", /\/__hui\/factory\/lanes\/[^/]+\/takeover$/u);
  await screen.getByTestId("factory-takeover-session").tap();
  await session.arrived();
  await session.answer(JSON.stringify({
    lane: factoryLane({ id: started.lane.id, title: "Hidden lane", status: "paused", waitingDecisionId: undefined }),
    sessionId: leaderSessionId,
    target: { kind: "session", id: leaderSessionId },
  }));
  await expect.poll(() => hui.url()).toContain(`/sessions/${leaderSessionId}`);
  await hui.sessionList();
  await expect(screen.getByLabel(row(leaderTitle))).toBeVisible();
});

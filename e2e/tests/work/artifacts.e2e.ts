/** Live per-conversation artifacts: agent upsert/show/remove, live inline previews with Open in Artifacts footer, artifact:<id> chips in replies, collapsed rail badge and Artifacts Work view on desktop and phone (WORK-090). */
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect } from "e2e";
import { test } from "../../fixtures/hui.ts";
import { backToChat, reopenWork } from "./work-views.ts";

const artifactCall = (input: Record<string, unknown>) =>
  `E2E_CALL:${Buffer.from(JSON.stringify({ name: "artifact", input })).toString("base64url")}`;
const replyText = (text: string) =>
  `E2E_REPLY:${Buffer.from(text).toString("base64url")}`;

// Minimal valid 1x1 PNG pixel so media staging and <img> decoding succeed cleanly.
const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

test("agents publish, show inline and reference artifacts with live updates, and opening from chat or Work reveals them in Artifacts", { tags: ["WORK-090"] }, async ({ screen, hui }) => {
  const repository = await hui.repository();
  await writeFile(join(repository.path, "status.png"), TINY_PNG);
  const session = await hui.createSession({ title: "Live Artifacts", cwd: repository.path });

  await hui.open(`/sessions/${session.id}`);

  // Publish four different artifact kinds via the real agent tool; show the PR inline right away.
  await hui.prompt(session, artifactCall({
    action: "upsert",
    id: "pr",
    kind: "pr",
    title: "PR #438 — Artifacts panel",
    url: "https://github.com/DaniFdz/HUI/pull/438",
    summary: "Draft — wiring server store",
    inline: true,
  }));

  // The gateway wires the artifact store into the prompt: the session's next request carries the section, so the
  // agent still knows what its panel shows after a compaction.
  await expect.poll(async () => (await hui.api<{ artifacts: Array<{ id: string }> }>("GET", `/__hui/sessions/${session.id}/artifacts`)).artifacts.map(({ id }) => id), { timeout: 30_000 }).toContain("pr");
  const tools = await hui.api<{ prompt: string }>("GET", `/__hui/sessions/${session.id}/tools`);
  expect(tools.prompt).toContain("## Artifacts");
  expect(tools.prompt).toContain("- `pr` (pr, v1, updated just now): PR #438 — Artifacts panel — Draft — wiring server store");
  await hui.prompt(session, artifactCall({
    action: "upsert",
    id: "architecture",
    kind: "mermaid",
    title: "System Architecture",
    content: "flowchart LR\n  Agent[Agent tool] --> Store[(ArtifactStore)]\n  Store --> UI[Artifacts View]",
  }));
  await hui.prompt(session, artifactCall({
    action: "upsert",
    id: "poc",
    kind: "html",
    title: "Interactive POC",
    content: "<div style='padding:12px;font-family:var(--font-body)'><strong>Live POC Ready</strong></div>",
  }));
  await hui.prompt(session, artifactCall({
    action: "upsert",
    id: "preview",
    kind: "media",
    title: "Current UI Status",
    path: "status.png",
    summary: "Latest desktop screenshot",
  }));

  // Inline live preview appears right in the chat with the artifact link caption directly below it.
  const inlineCard = screen.getByTestId("artifact-inline").first();
  await expect(inlineCard).toBeVisible();
  const inlineLink = inlineCard.getByRole("button", "Open PR #438 — Artifacts panel in Artifacts");
  await expect(inlineLink).toBeVisible();
  await expect(inlineCard.getByText(/Draft — wiring server store/u)).toBeVisible();

  // Assistant prose mentioning artifact:<id> becomes a clickable live chip.
  await hui.prompt(session, replyText("Take a look at `artifact:pr` and artifact:architecture while I finish tests."));
  const chip = screen.getByRole("button", "Open System Architecture in Artifacts");
  await expect(chip).toBeVisible();

  // Silent background edit updates BOTH the inline preview in chat and the live chips automatically.
  await hui.prompt(session, artifactCall({
    action: "upsert",
    id: "pr",
    summary: "Ready for review — all checks passing",
  }));
  await expect(inlineCard.getByText(/v2 · Ready for review — all checks passing/u)).toBeVisible();

  // On wide screens the collapsed rail also surfaces Show Artifacts; clicking the inline link opens the side panel.
  const railArtifacts = screen.getByRole("button", "Show Artifacts");
  if (await screen.getByRole("button", "Show Work pane").isVisible()) {
    await expect(railArtifacts).toBeVisible();
  }
  await inlineLink.tap();

  const pane = screen.getByLabel("Work pane");
  await expect(pane.getByRole("tab", /^Artifacts/u)).toHaveAttribute("aria-selected", "true");
  const list = screen.getByLabel("Conversation artifacts");
  await expect(list.getByTestId("artifact-card")).toHaveCount(4);
  await expect(list.getByText("PR #438 — Artifacts panel")).toBeVisible();
  await expect(list.getByText("System Architecture")).toBeVisible();
  await expect(list.getByText("Interactive POC").first()).toBeVisible();
  await expect(list.getByText("Interactive widget · sandboxed")).toBeVisible();
  await expect(list.getByText("Current UI Status")).toBeVisible();
  await expect(list.getByText("Ready for review — all checks passing")).toBeVisible();

  // Filter artifacts pills narrow the dashboard; clicking an artifact chip clears the filter back to reveal its card.
  const filters = screen.getByLabel("Filter artifacts");
  await filters.getByRole("button", "PR #438 — Artifacts panel").tap();
  await expect(list.getByTestId("artifact-card")).toHaveCount(1);
  await backToChat(screen);
  await chip.tap();
  await expect(list.getByTestId("artifact-card")).toHaveCount(4);

  // Refresh artifacts reloads cleanly.
  await screen.getByRole("button", "Refresh artifacts").tap();
  await expect(list.getByTestId("artifact-card")).toHaveCount(4);

  // Operator removes one artifact and reloads to verify persistence of the rest.
  await list.getByRole("button", "Remove Interactive POC").tap();
  await expect(list.getByTestId("artifact-card")).toHaveCount(3);
  await expect(list.getByText("Interactive POC").first()).toBeHidden();

  await hui.reload();
  await reopenWork(screen, "Artifacts");
  const reloadedList = screen.getByLabel("Conversation artifacts");
  await expect(reloadedList.getByTestId("artifact-card")).toHaveCount(3);
  await expect(reloadedList.getByText("Ready for review — all checks passing")).toBeVisible();

  // The operator's removal is a tombstone: the agent cannot recreate the removed id.
  await backToChat(screen);
  const retriedReply = `E2E_SAY:${Buffer.from("Retried the removed id.", "utf8").toString("base64url")}`;
  await hui.prompt(session, `${artifactCall({
    action: "upsert",
    id: "poc",
    kind: "html",
    title: "Interactive POC again",
    content: "<div>Should not come back</div>",
  })} ${retriedReply}`);
  await expect(screen.getByText("Retried the removed id.")).toBeVisible();
  const afterRetry = await hui.api<{ artifacts: Array<{ id: string }> }>("GET", `/__hui/sessions/${session.id}/artifacts`);
  expect(afterRetry.artifacts.map(({ id }) => id)).not.toContain("poc");
});

/** An answered question card confirms itself and collapses to its row, and that row stays under the turns that follow (AGENT-082). */
import { expect } from "e2e";
import { test, type Hui } from "../../fixtures/hui.ts";

type Question = { header: string; question: string; options: { label: string; description: string }[] };

const ask = (...questions: Question[]) =>
  `E2E_CALL:${Buffer.from(JSON.stringify({ name: "ask_user_question", input: { questions } })).toString("base64url")}`;

const DATABASE: Question = {
  header: "Database",
  question: "Which database should the service use?",
  options: [
    { label: "Postgres", description: "Relational, already deployed." },
    { label: "SQLite", description: "One file, no server." },
  ],
};

const CARD = '[data-testid="question-card"]';
const RESOLVED = '[data-testid="question-resolved"]';

const asked = async (hui: Hui, title: string) => {
  const session = await hui.createSession({ title });
  await hui.open(`/sessions/${session.id}`);
  await hui.prompt(session, ask(DATABASE));
  return session;
};

test("an answered question confirms itself, collapses to its row, and the row stays", { tags: ["AGENT-082"], platforms: ["web"] }, async ({ screen, hui }) => {
  const transcript = screen.getByTestId("transcript");
  const card = screen.getByTestId("question-card");
  const option = card.getByTestId("question-option").filter({ hasText: "Postgres" });
  const session = await asked(hui, "Answered question");
  await expect(screen.getByLabel("Session status: Waiting for your answer")).toBeVisible();
  await option.tap();
  await expect(option).toBeChecked();

  // The collapse is read frame by frame inside the page: the card closes from the height it was read at, and the
  // confirmed row stays painted at full opacity all the way down.
  const folding = await hui.morphFrames(CARD, CARD, () => card.getByRole("button", "Submit").tap(), [RESOLVED]);
  const painted = folding.filter((frame) => frame.box.painted);
  const read = Math.max(...painted.map((frame) => frame.box.height));
  expect(read, "the card starts the collapse at the height it was read at").toBeGreaterThan(250);
  const confirmed = painted.filter((frame) => (frame.tracked?.[RESOLVED]?.opacity ?? 0) > 0.9);
  expect(confirmed.length, "the confirmed row is painted at full opacity across the collapse, not in one frame").toBeGreaterThan(2);
  // The row has words, not just a box: a confirmation that folded away empty would pass every read above.
  expect([...new Set(confirmed.map((frame) => frame.tracked?.[RESOLVED]?.text ?? ""))],
    "the row reads the answer was sent and the pick it recorded, on every frame it is painted").toEqual(["Answer sent Postgres"]);

  // Nothing is left on it to answer, type into or decline, and the collapse ends on the row it keeps: no frame goes
  // below that row's own height, and the card is still there at exactly it once the collapse is over.
  await expect(card.getByTestId("question-option")).toHaveCount(0);
  await expect(card.getByRole("button", "Cancel")).toHaveCount(0);
  const kept = await hui.rect(RESOLVED);
  const settled = await hui.rect(CARD);
  expect(kept?.height ?? 0, "the confirmed row is still painted after the collapse").toBeGreaterThan(0);
  expect(Math.min(...painted.map((frame) => frame.box.height)),
    "the card closes to the row it keeps rather than to nothing, so it is there when the collapse ends")
    .toBeGreaterThanOrEqual((settled?.height ?? 0) - 2);
  expect(settled?.height ?? 0, "and the card is one row's height, not the height it was read at").toBeLessThan(read / 3);
  expect((settled?.height ?? 0) - (kept?.height ?? 0), "which is that row with its own padding and border around it")
    .toBeLessThan(40);
  // The answer went first: the session reads Running, not Waiting, before the card has moved.
  await expect(screen.getByLabel("Session status: Waiting for your answer")).toHaveCount(0);

  // The row is content under the chat, not a confirmation that expires: the next prompt the operator sends leaves it
  // where it is, and it is still nothing to press.
  await hui.prompt(session, "Now write it down.");
  await expect(transcript.getByText("Now write it down.")).toBeVisible();
  await expect(card).toBeVisible();
  await expect(screen.getByTestId("question-resolved")).toHaveText(/Answer sent Postgres/u);
  await expect(card.getByRole("button")).toHaveCount(0);
  await expect(transcript.getByLabel("Your answers").getByText("Postgres")).toBeVisible();
});

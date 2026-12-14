/** An answered question card confirms itself where it stands, then folds away, and the session is out of Waiting before it goes (AGENT-082). */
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
};

test("an answered question confirms itself, then folds away", { tags: ["AGENT-082"], platforms: ["web"] }, async ({ screen, hui }) => {
  const transcript = screen.getByTestId("transcript");
  const card = screen.getByTestId("question-card");
  const option = card.getByTestId("question-option").filter({ hasText: "Postgres" });
  await asked(hui, "Answered question");
  await expect(screen.getByLabel("Session status: Waiting for your answer")).toBeVisible();
  await option.tap();
  await expect(option).toBeChecked();

  // The fold is read frame by frame inside the page, because the row it keeps is only there for the length of it: the
  // card closes from the height it was read at, and the confirmed row stays painted at full opacity while it does.
  const folding = await hui.morphFrames(CARD, CARD, () => card.getByRole("button", "Submit").tap(), [RESOLVED]);
  const painted = folding.filter((frame) => frame.box.painted);
  const read = Math.max(...painted.map((frame) => frame.box.height));
  expect(read, "the card starts the fold at the height it was read at").toBeGreaterThan(250);
  // A share of that height, not a pixel count: the sampler stops on the frame before the card is removed, which each
  // engine reaches at its own residual, and what this proves is that the fold closed on the card rather than stopping.
  expect(Math.min(...painted.map((frame) => frame.box.height)), "and closes to a fraction of it")
    .toBeLessThan(read / 10);
  const confirmed = painted.filter((frame) => (frame.tracked?.[RESOLVED]?.opacity ?? 0) > 0.9);
  expect(confirmed.length, "the confirmed row is painted at full opacity across the fold, not in one frame").toBeGreaterThan(2);
  expect(confirmed[0]?.box.height ?? 0, "and from the start of it, while the card still holds the height it was read at")
    .toBeGreaterThan(150);
  // The row has words, not just a box: a confirmation that folded away empty would pass every read above.
  expect([...new Set(confirmed.map((frame) => frame.tracked?.[RESOLVED]?.text ?? ""))],
    "the row reads the answer was sent and the pick it recorded, on every frame it is painted").toEqual(["Answer sent Postgres"]);

  // Nothing is left on it to answer, type into or decline.
  await expect(card.getByTestId("question-option")).toHaveCount(0);
  await expect(card.getByRole("button", "Cancel")).toHaveCount(0);
  // The answer went first: the session reads Running, not Waiting, and the card leaves the transcript after its fold.
  await expect(screen.getByLabel("Session status: Waiting for your answer")).toHaveCount(0);
  await expect(card).toHaveCount(0);
  await expect(transcript.getByLabel("Your answers").getByText("Postgres")).toBeVisible();
});

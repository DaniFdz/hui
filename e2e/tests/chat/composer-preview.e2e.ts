/**
 * The composer draws the Slack markers the operator types as formatting in place, keeping the source intact
 * (CHAT-091), and every key that edits a block still edits the draft instead of sending it (CHAT-091, CHAT-092). A
 * dictated sentence lands at the caret of that draft without sending anything (CHAT-101).
 *
 * The two surfaces are read for what each owns. What the draft *holds* is the form field the send reads
 * (`data-testid="composer-markdown"`, under the visible chat's `chat-composer-shell`): the visible editor draws the
 * markers away, so its own value is the formatted text it shows, never the source. What the draft *draws* is read from
 * the page — the words on a line, the runs it styles (`cm-md-*`) and the marker characters it leaves out — and the caret
 * is moved with the same keys the operator uses, because a marker stays visible on the line the selection touches.
 *
 * The microphone is the web target's own: `hui.allowMedia()` grants Chromium's fake capture device, which both headless
 * phone targets refuse for a device they do not have, so the dictation leg keeps to the web, as `dictation.e2e.ts` does
 * (CHAT-101 excludes the phone for that reason).
 */
import { expect, type Locator, type Role } from "e2e";
import { test, type Hui } from "../../fixtures/hui.ts";
import { DICTATION_FIXTURE_TEXT } from "../../fixtures/dictation-fixture.mjs";

const mark = (target: Locator, role: string) => target.getByRole(role as Role);

/** What the composer draws, with the whitespace between the lines it draws collapsed. */
const drawn = async (hui: Hui, editor: Locator) => (await hui.textOf(editor)).replace(/\s+/gu, " ").trim();

/** Longer than the third of a second under which a press on the microphone is only a tap. */
const A_REAL_HOLD_MS = 1_000;

test("typing Slack markers draws the words formatted with no marker on a line the caret has left, and the field keeps the source", { tags: ["CHAT-091"] }, async ({ screen, hui }) => {
  const message = screen.getByLabel("Message");
  const wire = screen.getByTestId("chat-composer-shell", { visible: true }).getByTestId("composer-markdown");

  const session = await hui.createSession({ title: "Markers in place" });
  await hui.open(`/sessions/${session.id}`);
  await expect(screen.getByLabel("Session status: Idle")).toBeVisible();

  // One line carrying every inline marker, then a line of its own below it: the caret has left the marked line.
  await message.pressSequentially("*bold* _italic_ ~strike~ `code`");
  await message.press("Shift+Enter");
  await expect(wire).toHaveValue("*bold* _italic_ ~strike~ `code`\n");

  // Drawn: the words stand where their markers were, and no marker character is left on that line.
  await expect.poll(async () => drawn(hui, message)).toBe("bold italic strike code");

  // Each word is drawn in the format its marker asked for: the run, its word and the style the page resolves.
  expect(await hui.contentOf(".cm-md-bold")).toBe("bold");
  expect(await hui.styleOf(".cm-md-bold", "font-weight")).toBe("700");
  expect(await hui.contentOf(".cm-md-italic")).toBe("italic");
  expect(await hui.styleOf(".cm-md-italic", "font-style")).toBe("italic");
  expect(await hui.contentOf(".cm-md-strike")).toBe("strike");
  expect(await hui.styleOf(".cm-md-strike", "text-decoration-line")).toBe("line-through");
  expect(await hui.contentOf(".cm-md-code")).toBe("code");
  expect(await hui.styleOf(".cm-md-code", "font-family")).toMatch(/mono/iu);
});

test("moving the caret back onto a marked line draws its markers, muted, and moving away hides them again", { tags: ["CHAT-091"] }, async ({ screen, hui }) => {
  const message = screen.getByLabel("Message");
  const wire = screen.getByTestId("chat-composer-shell", { visible: true }).getByTestId("composer-markdown");

  const session = await hui.createSession({ title: "Markers on the caret's line" });
  await hui.open(`/sessions/${session.id}`);
  await expect(screen.getByLabel("Session status: Idle")).toBeVisible();

  await message.pressSequentially("*bold* words");
  await message.press("Shift+Enter");
  // The caret sits on the empty line below, so the marked line draws its words alone.
  await expect.poll(async () => drawn(hui, message)).toBe("bold words");
  await expect(wire).toHaveValue("*bold* words\n");

  // Back on the marked line: both markers are drawn as text, muted beside the words they format.
  await message.press("ArrowUp");
  await expect.poll(async () => drawn(hui, message)).toBe("*bold* words");
  expect((await hui.measure(".cm-md-marker")).map(({ text }) => text)).toEqual(["*", "*"]);
  expect(await hui.styleOf(".cm-md-marker", "color")).not.toBe(await hui.styleOf(".cm-content", "color"));

  // Away again: the markers are gone from the page and the field still holds them.
  await message.press("ArrowDown");
  await expect.poll(async () => drawn(hui, message)).toBe("bold words");
  expect(await hui.drawn(".cm-md-marker")).toBe(false);
  await expect(wire).toHaveValue("*bold* words\n");
});

test("sending a marked draft renders its bold, italic, strikethrough and code with no literal marker in the bubble", { tags: ["CHAT-091"] }, async ({ screen, hui }) => {
  const message = screen.getByLabel("Message");
  const wire = screen.getByTestId("chat-composer-shell", { visible: true }).getByTestId("composer-markdown");
  const transcript = screen.getByTestId("transcript", { visible: true });

  const session = await hui.createSession({ title: "Marked send" });
  await hui.open(`/sessions/${session.id}`);
  await expect(screen.getByLabel("Session status: Idle")).toBeVisible();

  await message.fill("*bolder* _slanted_ ~gone~ `snippet`");
  await expect(wire).toHaveValue("*bolder* _slanted_ ~gone~ `snippet`");
  await screen.getByRole("button", "Send message").tap();
  await expect(transcript.getByText("Fixture response.")).toBeVisible();

  // The bubble reads the same words the draft drew: bold, italic, struck through and inline code, one run each.
  await expect(mark(transcript, "strong")).toHaveText(["bolder"]);
  await expect(mark(transcript, "emphasis")).toHaveText(["slanted"]);
  await expect(transcript.getByText("gone", { exact: true })).toBeVisible();
  expect(await hui.styleOf(".chat-text s", "text-decoration-line")).toBe("line-through");
  await expect(transcript.getByText("snippet", { exact: true })).toBeVisible();
  expect(await hui.contentOf(".chat-text code")).toBe("snippet");

  // No marker character reaches the operator's bubble, whatever the composer wrote.
  for (const marker of ["*bolder*", "_slanted_", "~gone~", "`snippet`", "**bolder**", "*slanted*", "~~gone~~"]) {
    await expect(transcript.getByText(marker, { exact: false })).toHaveCount(0, { timeout: 1000 });
  }
  await expect(wire).toHaveValue("");
  await expect(screen.getByLabel("Session status: Idle")).toBeVisible();
});

test("every block key edits the draft rather than sending it: fence Enter, list Enter, quote Shift+Enter, list Tab and Cmd/Ctrl+Enter", { tags: ["CHAT-091"] }, async ({ screen, hui }) => {
  const message = screen.getByLabel("Message");
  const wire = screen.getByTestId("chat-composer-shell", { visible: true }).getByTestId("composer-markdown");
  const transcript = screen.getByTestId("transcript", { visible: true });

  const session = await hui.createSession({ title: "Block keys" });
  await hui.open(`/sessions/${session.id}`);
  await expect(screen.getByLabel("Session status: Idle")).toBeVisible();

  // Typing a fence and pressing Enter closes it below the caret at once, so the block exists before the code does.
  await message.pressSequentially("```");
  await message.press("Enter");
  await expect(wire).toHaveValue("```\n\n```\n");
  await message.pressSequentially("code");
  await expect(wire).toHaveValue("```\ncode\n```\n");
  // The block's lines draw as code, and the fences stay dimmed text the operator still owns.
  expect(await hui.styleOf(".cm-md-code-line", "font-family")).toMatch(/mono/iu);
  expect(await hui.styleOf(".cm-md-fence-line", "color")).not.toBe(await hui.styleOf(".cm-content", "color"));
  // Enter in its body is one more line, and the block's empty last line leaves it for a paragraph below.
  await message.press("Enter");
  await expect(wire).toHaveValue("```\ncode\n\n```\n");
  await message.press("Enter");
  await expect(wire).toHaveValue("```\ncode\n```\n\n");

  // A list draws a marker per item, a quote carries a rule and a table's rows read in monospace, all around the
  // literal characters the operator typed.
  const blocks = "- one\n1. two\n> quoted\n| a | b |\n| - | - |";
  await message.fill(blocks);
  await expect(wire).toHaveValue(blocks);
  const items = (await hui.measure(".cm-md-list-line")).filter((node) => node.drawn);
  expect(items.map(({ text }) => text)).toEqual(["one", "two"]);
  expect((await hui.measure(".cm-md-quote-line")).filter((node) => node.drawn)).toHaveLength(1);
  expect((await hui.measure(".cm-md-table-line")).filter((node) => node.drawn)).toHaveLength(2);
  expect((await hui.measure(".cm-md-marker")).map(({ text }) => text).join("")).toContain(">");

  // Enter keeps a table's rows going with the same cells, and a row holding no text ends the table.
  await message.fill("| name | count |");
  await message.press("Enter");
  await expect(wire).toHaveValue("| name | count |\n|  |  |");
  await message.press("Enter");
  await expect(wire).toHaveValue("| name | count |\n\n");

  // An empty item's own delete leaves the list in one press, and one holding text deletes like any other line.
  await message.fill("- one");
  await message.press("Enter");
  await expect(wire).toHaveValue("- one\n- ");
  await message.press("Backspace");
  await expect(wire).toHaveValue("- one\n");
  await message.fill("- one");
  await message.press("Backspace");
  await expect(wire).toHaveValue("- on");

  // Enter continues a list on its next marker, and on an item holding no text it ends the list.
  await message.fill("- one");
  await message.press("Enter");
  await expect(wire).toHaveValue("- one\n- ");
  await message.pressSequentially("two");
  await message.press("Enter");
  await expect(wire).toHaveValue("- one\n- two\n- ");
  await message.press("Enter");
  await expect(wire).toHaveValue("- one\n- two\n\n");

  // Shift+Enter continues a quote with its own marker and leaves it on the empty quoted line.
  await message.fill("> quoted");
  await message.press("Shift+Enter");
  await expect(wire).toHaveValue("> quoted\n> ");
  await message.press("Shift+Enter");
  await expect(wire).toHaveValue("> quoted\n\n");

  // Tab indents a list item and Shift+Tab outdents it.
  await message.fill("- item");
  await message.press("Tab");
  await expect(wire).toHaveValue("  - item");
  await message.press("Shift+Tab");
  await expect(wire).toHaveValue("- item");

  // Nothing above sent anything, and Cmd/Ctrl+Enter is what does.
  await expect(transcript.getByText("code", { exact: true })).toHaveCount(0);
  await expect(screen.getByLabel("Session status: Idle")).toBeVisible();
  await message.fill("*sent* from the keyboard");
  await message.press("ControlOrMeta+Enter");
  await expect(transcript.getByText("sent from the keyboard", { exact: true })).toBeVisible();
  await expect(transcript.getByText("*sent*", { exact: false })).toHaveCount(0);
  await expect(wire).toHaveValue("");
});

test("Cmd/Ctrl+Z undoes a typed word in the draft", { tags: ["CHAT-092"], platforms: ["web"] }, async ({ screen, hui }) => {
  const message = screen.getByLabel("Message");
  const wire = screen.getByTestId("chat-composer-shell", { visible: true }).getByTestId("composer-markdown");

  const session = await hui.createSession({ title: "Undo a typed word" });
  await hui.open(`/sessions/${session.id}`);
  await expect(screen.getByLabel("Session status: Idle")).toBeVisible();

  await message.pressSequentially("undoes me");
  await expect(wire).toHaveValue("undoes me");
  await message.press("ControlOrMeta+z");
  await expect(wire).toHaveValue("");
});

test("a dictated sentence lands at the caret after the draft's markers and nothing is sent", { tags: ["CHAT-101"], platforms: ["web"] }, async ({ screen, hui }) => {
  const message = screen.getByLabel("Message", { visible: true });
  const wire = screen.getByTestId("chat-composer-shell", { visible: true }).getByTestId("composer-markdown");
  const dictate = screen.getByRole("button", "Dictate", { visible: true });
  const status = screen.getByTestId("dictation-status");
  const transcript = screen.getByTestId("transcript", { visible: true });

  const session = await hui.createSession({ title: "Dictation into a marked draft" });
  await hui.allowMedia();
  await hui.open(`/sessions/${session.id}`);
  await expect(screen.getByLabel("Session status: Idle")).toBeVisible();
  await hui.controllableClock();
  await message.fill("*kept* draft");
  await expect(dictate).toBeEnabled();

  const held = await hui.holdOpen(dictate);
  await expect(status).toHaveText("Recording… release to transcribe");
  await hui.advanceClock(A_REAL_HOLD_MS);
  await held.release();

  // The transcript goes in at the caret, one space after the draft's last word, and the markers it was dictated
  // beside are still the field's own source.
  await expect(wire).toHaveValue(`*kept* draft ${DICTATION_FIXTURE_TEXT}`);
  await expect(status).toHaveText("");
  await expect(dictate).toBeVisible();
  // Dictating is typing: no operator bubble and no reply.
  await expect(transcript.getByText(DICTATION_FIXTURE_TEXT)).toHaveCount(0);
  await expect(transcript.getByText("Fixture response.")).toHaveCount(0);
  await expect(screen.getByLabel("Session status: Idle")).toBeVisible();
});

/** ChatGPT-style plain Markdown composer: raw editable Markdown with no block traps, open-fence Enter, Markdown wrap shortcuts, paste-URL-on-selection, and rendered Markdown in sent prompts (CHAT-091, CHAT-092).
 *
 * A draft's exact Markdown is read from the form field the send reads (`data-testid="composer-markdown"`, under the
 * visible chat's `chat-composer-shell`): the visible editor draws the Slack markers away, so its own value is the
 * formatted text it draws, never the source. Typing, Tab, Shift+Tab and focus stay on the visible editor, which is the
 * element labelled Message. What the box draws in place of those markers is `composer-preview.e2e.ts`'s proof. */
import { expect, type Locator, type Role } from "e2e";
import { test } from "../../fixtures/hui.ts";

const mark = (target: Locator, role: string) => target.getByRole(role as Role);

test("plain Markdown stays editable with open-fence Enter and renders once sent", { tags: ["CHAT-091"] }, async ({ screen, hui }) => {
  const message = screen.getByLabel("Message");
  const wire = screen.getByTestId("chat-composer-shell", { visible: true }).getByTestId("composer-markdown");
  const transcript = screen.getByTestId("transcript", { visible: true });
  const idle = screen.getByLabel("Session status: Idle");

  const session = await hui.createSession({ title: "Markdown composer" });
  await hui.open(`/sessions/${session.id}`);
  await expect(idle).toBeVisible();

  // Typing raw Markdown keeps every marker in the draft's own source. A fence line plus Enter closes the block at
  // once, so the code goes between its runs and nothing half-written is ever sent.
  await message.pressSequentially("Check **auth.ts** and `parseToken()`:");
  await message.press("Shift+Enter");
  await message.pressSequentially("```ts");
  await message.press("Enter");
  await message.pressSequentially("const ok = true;");
  await message.press("Enter");
  await message.press("Enter");
  await expect(wire).toHaveValue("Check **auth.ts** and `parseToken()`:\n```ts\nconst ok = true;\n```\n\n");
  await message.pressSequentially("after the block");
  await expect(wire).toHaveValue("Check **auth.ts** and `parseToken()`:\n```ts\nconst ok = true;\n```\nafter the block\n");

  // Sending renders the Markdown cleanly in the chat bubble (bold, inline code, fenced code block).
  await screen.getByRole("button", "Send message").tap();
  await expect(mark(transcript, "strong")).toHaveText("auth.ts");
  await expect(transcript.getByText("const ok = true;")).toBeVisible();
  await expect(transcript.getByText("Fixture response.")).toBeVisible();
  await expect(wire).toHaveValue("");
  await expect(idle).toBeVisible();

  // Slack's markers are what the box writes: `*bold*`, `_italic_` and `*_both_*` reach the agent as the Markdown they
  // mean, and the operator's own bubble draws them bold, italic and both.
  await message.fill("Slack says *bold*, _italic_ and *_both_*.");
  await screen.getByRole("button", "Send message").tap();
  await expect(transcript.getByText("Slack says", { exact: false })).toBeVisible();
  await expect(mark(transcript, "strong").nth(1)).toHaveText("bold");
  await expect(mark(transcript, "emphasis").first()).toHaveText("italic");
  await expect(transcript.getByText("both", { exact: true })).toBeVisible();
  for (const marker of ["*bold*", "_italic_", "*_both_*", "**bold**", "*italic*"]) {
    await expect(transcript.getByText(marker, { exact: false })).toHaveCount(0, { timeout: 1000 });
  }
  await expect(idle).toBeVisible();

  // Tables and quotes stay plain editable text in the composer and render on send.
  const table = "| name | count |\n| --- | --- |\n| alpha | 1 |";
  await message.fill(table);
  await expect(wire).toHaveValue(table);
  await screen.getByRole("button", "Send message").tap();
  await expect(transcript.getByRole("table")).toBeVisible();
  await expect(transcript.getByRole("columnheader")).toHaveText(["name", "count"]);
  await expect(idle).toBeVisible();
});

test("Enter sends once the fence is closed, and the box keeps the Slack markers as text", { tags: ["CHAT-092"], platforms: ["web"] }, async ({ screen, hui }) => {
  const message = screen.getByLabel("Message");
  const wire = screen.getByTestId("chat-composer-shell", { visible: true }).getByTestId("composer-markdown");
  const transcript = screen.getByTestId("transcript", { visible: true });
  const idle = screen.getByLabel("Session status: Idle");

  const session = await hui.createSession({ title: "Fence then send" });
  await hui.open(`/sessions/${session.id}`);
  await expect(idle).toBeVisible();

  await message.pressSequentially("```");
  await message.press("Enter");
  await message.pressSequentially("code");
  // Enter inside the closed block is a line, never a send.
  await message.press("Enter");
  await expect(wire).toHaveValue("```\ncode\n\n```\n");
  // Its empty last line leaves the block, where Enter sends as it always did.
  await message.press("Enter");
  await expect(wire).toHaveValue("```\ncode\n```\n\n");
  await message.press("Enter");
  await expect(transcript.getByText("code", { exact: true }).first()).toBeVisible();
  await expect(transcript.getByText("Fixture response.")).toBeVisible();
  await expect(wire).toHaveValue("");
  await expect(idle).toBeVisible();
});

test("Slack wrap shortcuts, paste-URL-on-selection, list Tab indent and undo work on keyboard", { tags: ["CHAT-092"], platforms: ["web"] }, async ({ screen, hui }) => {
  const message = screen.getByLabel("Message");
  const wire = screen.getByTestId("chat-composer-shell", { visible: true }).getByTestId("composer-markdown");
  const idle = screen.getByLabel("Session status: Idle");

  const session = await hui.createSession({ title: "Markdown shortcuts" });
  await hui.open(`/sessions/${session.id}`);
  await expect(idle).toBeVisible();

  // The box writes Slack's markers: ⌘B is `*bold*`, ⌘I is `_italic_`, ⌘E is a code span, and each toggles back.
  await message.fill("plain words");
  await message.press("ControlOrMeta+a");
  await message.press("ControlOrMeta+b");
  await expect(wire).toHaveValue("*plain words*");
  await message.press("ControlOrMeta+b");
  await expect(wire).toHaveValue("plain words");

  await message.press("ControlOrMeta+a");
  await message.press("ControlOrMeta+i");
  await expect(wire).toHaveValue("_plain words_");
  await message.press("ControlOrMeta+z");
  await expect(wire).toHaveValue("plain words");

  await message.press("ControlOrMeta+a");
  await message.press("ControlOrMeta+e");
  await expect(wire).toHaveValue("`plain words`");

  // Paste URL over selected text wraps it as a Markdown link.
  await message.fill("read docs");
  await message.press("ControlOrMeta+a");
  await hui.paste("https://example.com/guide");
  await expect(wire).toHaveValue("[read docs](https://example.com/guide)");

  // Tab indents a Markdown list item by two spaces and Shift+Tab outdents it; outside lists/fences Tab leaves the box.
  await message.fill("- item");
  await message.press("Tab");
  await expect(wire).toHaveValue("  - item");
  await message.press("Shift+Tab");
  await expect(wire).toHaveValue("- item");

  await message.fill("plain prose");
  await expect(message).toBeFocused();
  await message.press("Tab");
  await expect(message).not.toBeFocused();
});

test("Shift+Enter leaves a fence or a quote, and Enter continues and ends a list", { tags: ["CHAT-091", "CHAT-092"] }, async ({ screen, hui }) => {
  const message = screen.getByLabel("Message");
  const wire = screen.getByTestId("chat-composer-shell", { visible: true }).getByTestId("composer-markdown");
  const transcript = screen.getByTestId("transcript", { visible: true });
  const idle = screen.getByLabel("Session status: Idle");

  const session = await hui.createSession({ title: "Markdown blocks" });
  await hui.open(`/sessions/${session.id}`);
  await expect(idle).toBeVisible();

  // A fence line plus Enter closes the block at once; its body takes lines, and its empty last line leaves it.
  await message.pressSequentially("```");
  await message.press("Enter");
  await message.pressSequentially("code");
  await message.press("Enter");
  await expect(wire).toHaveValue("```\ncode\n\n```\n");
  await message.press("Enter");
  await expect(wire).toHaveValue("```\ncode\n```\n\n");
  await message.pressSequentially("after the block");
  await expect(wire).toHaveValue("```\ncode\n```\nafter the block\n");

  // Shift+Enter continues a quote with its own marker; on the empty quoted line it ends the quote one blank line below.
  await message.fill("> quoted");
  await message.press("Shift+Enter");
  await expect(wire).toHaveValue("> quoted\n> ");
  await message.press("Shift+Enter");
  await expect(wire).toHaveValue("> quoted\n\n");
  await message.pressSequentially("plain words");
  await expect(wire).toHaveValue("> quoted\n\nplain words");

  // Enter and Shift+Enter both continue a bullet list, keep an ordered list's numbering, and end the list on an item
  // holding no text.
  await message.fill("- one");
  await message.press("Shift+Enter");
  await expect(wire).toHaveValue("- one\n- ");
  await message.pressSequentially("two");
  await message.press("Shift+Enter");
  await expect(wire).toHaveValue("- one\n- two\n- ");
  await message.press("Shift+Enter");
  await expect(wire).toHaveValue("- one\n- two\n\n");
  await message.pressSequentially("outside the list");
  await expect(wire).toHaveValue("- one\n- two\n\noutside the list");

  await message.fill("1. first");
  await message.press("Enter");
  await expect(wire).toHaveValue("1. first\n2. ");
  await message.pressSequentially("second");
  await message.press("Shift+Enter");
  await expect(wire).toHaveValue("1. first\n2. second\n3. ");

  // The whole draft, block markers and all, is one send: it renders as lists and a quote, the prose after each one
  // outside it.
  await message.fill("- one\n- two\n\n> quoted\n\nplain after");
  await screen.getByRole("button", "Send message").tap();
  await expect(transcript.getByText("one")).toBeVisible();
  await expect(transcript.getByText("quoted")).toBeVisible();
  await expect(transcript.getByText("plain after")).toBeVisible();
  await expect(transcript.getByText("Fixture response.")).toBeVisible();
  await expect(wire).toHaveValue("");
  await expect(idle).toBeVisible();
});

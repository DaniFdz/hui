/** A reply's disclosure blocks, callouts and code blocks: a details summary toggles its body, alert quotes become titled callouts, code blocks copy, wrap and reveal their hidden lines, and a fence's attributes label, number, highlight, colour and bound its block (RICH-003, RICH-013, RICH-007, RICH-008, RICH-061). */
import { expect, type Locator, type Screen } from "e2e";
import { test, type Hui } from "../../fixtures/hui.ts";

async function reply(screen: Screen, hui: Hui, markdown: string) {
  const session = await hui.createSession({ title: "Rich reply" });
  await hui.prompt(session, `E2E_REPLY:${Buffer.from(markdown).toString("base64url")}`);
  await hui.open(`/sessions/${session.id}`);
  const transcript = screen.getByTestId("transcript");
  await expect(transcript.getByRole("button", "Copy response")).toBeVisible();
  return transcript;
}

const edges = async (target: Locator) => {
  const { x, y, width, height } = (await target.boundingBox())!;
  return { left: x, right: x + width, top: y, bottom: y + height };
};

test("A details block shows only its summary, and activating the summary shows its body, then hides it again", { tags: ["RICH-003"] }, async ({ screen, hui }) => {
  const transcript = await reply(screen, hui, "Before the block.\n\n<details><summary>More formatting</summary>\n\nThe body behind the summary.\n\n</details>\n\nAfter the block.");
  const summary = transcript.getByText("More formatting");
  const body = transcript.getByText("The body behind the summary.");
  await expect(summary).toBeVisible();
  await expect(transcript.getByText("After the block.")).toBeVisible();
  await expect(body).toBeHidden();

  await hui.tapAt(summary);
  await expect(body).toBeVisible();
  await hui.tapAt(summary);
  await expect(body).toBeHidden();
  await expect(summary).toBeVisible();
});

test("Alert quotes render as callouts titled Note, Tip, Important, Warning and Caution, and an ordinary quote stays plain", { tags: ["RICH-013"], platforms: ["web"] }, async ({ screen, hui }) => {
  const titles = ["Note", "Tip", "Important", "Warning", "Caution"];
  const transcript = await reply(screen, hui, [...titles.map((title) => `> [!${title.toUpperCase()}]\n> The ${title.toLowerCase()} body.`), "> An ordinary quote."].join("\n\n"));
  for (const title of titles) {
    const callout = transcript.getByLabel(title);
    await expect(callout.getByText(title, { exact: true })).toBeVisible();
    await expect(callout).toContainText(`The ${title.toLowerCase()} body.`);
    await expect(transcript.getByText(title, { exact: true })).toHaveCount(1);
  }
  await expect(transcript.getByText("An ordinary quote.")).toBeVisible();
  await expect(transcript.getByText(/\[!/u)).toBeHidden();
});

test("Copy code copies the block without its trailing newline, reads Copied, then Copy code again", { tags: ["RICH-007"], platforms: ["web"] }, async ({ screen, hui }) => {
  await hui.clipboard();
  const transcript = await reply(screen, hui, "```python\nprint(\"one\")\nprint(\"two\")\n```");
  await expect(transcript.getByText("Python", { exact: true })).toBeVisible();
  await transcript.getByRole("button", "Copy code").tap();
  await expect(transcript.getByRole("button", "Copied")).toBeVisible();
  await expect.poll(() => hui.copied()).toBe("print(\"one\")\nprint(\"two\")");
  await expect(transcript.getByRole("button", "Copy code")).toBeVisible();
  await expect(transcript.getByRole("button", "Copied")).toBeHidden();
});

test("When the clipboard refuses, Copy code reads Copy failed, then Copy code again", { tags: ["RICH-007"], platforms: ["web"] }, async ({ screen, hui }) => {
  await hui.clipboard({ refuse: true });
  const transcript = await reply(screen, hui, "```sh\necho refused\n```");
  await expect(transcript.getByText("Shell", { exact: true })).toBeVisible();
  await transcript.getByRole("button", "Copy code").tap();
  await expect(transcript.getByRole("button", "Copy failed")).toBeVisible();
  await expect(transcript.getByRole("button", "Copy code")).toBeVisible();
  await expect(transcript.getByRole("button", "Copy failed")).toBeHidden();
  expect(await hui.copied()).toBe("");
});

test("Enable word wrap wraps a block's long line and becomes Disable word wrap, which brings back horizontal scrolling", { tags: ["RICH-008"], platforms: ["web"] }, async ({ screen, hui }) => {
  const transcript = await reply(screen, hui, `\`\`\`ts\nconst banner = "${"wide ".repeat(80).trim()}";\nconst done = true;\n\`\`\``);
  const code = transcript.getByText(/^const banner/u);
  await expect(code).toBeVisible();
  const overflowing = async () => {
    const box = await hui.textOverflow(".code-block-viewport");
    return box !== null && box.scrollWidth > box.clientWidth + 1;
  };
  await expect.poll(overflowing).toBe(true);

  await transcript.getByRole("button", "Enable word wrap").tap();
  await expect(transcript.getByRole("button", "Disable word wrap")).toBeVisible();
  await expect.poll(overflowing).toBe(false);

  await transcript.getByRole("button", "Disable word wrap").tap();
  await expect(transcript.getByRole("button", "Enable word wrap")).toBeVisible();
  await expect.poll(overflowing).toBe(true);
  const start = (await edges(code)).left;
  await hui.scrollSideways(code);
  await expect.poll(async () => (await edges(code)).left).toBeLessThan(start);
});

test("A block taller than its limit shows Show N hidden lines, which reveals the rest", { tags: ["RICH-008"], platforms: ["web"] }, async ({ screen, hui }) => {
  const lines = Array.from({ length: 12 }, (_, index) => `step(${index + 1});`);
  const transcript = await reply(screen, hui, `\`\`\`ts\n${lines.join("\n")}\n\`\`\`\n\nAfter the code.`);
  const show = transcript.getByRole("button", "Show 5 hidden lines");
  const code = transcript.getByText(/^step\(1\);/u);
  const after = transcript.getByText("After the code.");
  const revealed = async () => (await edges(code)).bottom <= (await edges(after)).top;
  await expect(show).toBeVisible();
  await expect.poll(revealed).toBe(false);

  await show.tap();
  await expect(show).toBeHidden();
  await expect.poll(revealed).toBe(true);
});

/** The eleven-line TypeScript reply the attribute test reads: enough lines to number and to mark lines 8 and 9. */
const REVIEWER_SOURCE = [
  'import { readFile } from "node:fs/promises";',
  "export async function review(path: string) {",
  '  const text = await readFile(path, "utf8");',
  '  const rows = text.split("\\n");',
  "  const problems: string[] = [];",
  "  for (const [index, row] of rows.entries()) {",
  '    if (row.includes("TODO")) problems.push(path + ":" + index);',
  "  }",
  '  if (problems.length > 0) throw new Error(problems.join(", "));',
  "  return rows.length;",
  "}",
].join("\n");

test("A fence's filename replaces the language, showLineNumbers numbers every line, highlightLines marks its lines and coloured keywords differ from plain code, and Copy code copies the bare code", { tags: ["RICH-061"], platforms: ["web"] }, async ({ screen, hui }) => {
  await hui.clipboard();
  const transcript = await reply(screen, hui, `\`\`\`ts filename="agents/reviewer.ts" showLineNumbers highlightLines="8-9"\n${REVIEWER_SOURCE}\n\`\`\``);

  await expect(transcript.getByText("agents/reviewer.ts", { exact: true })).toBeVisible();
  await expect(transcript.getByText("TypeScript", { exact: true })).toHaveCount(0);
  const numbers = await hui.measure(".code-block-line-number");
  expect(numbers.map((line) => line.text)).toEqual(Array.from({ length: 11 }, (_, index) => String(index + 1)));
  expect(numbers.every((line) => line.drawn)).toBe(true);
  const markedLines = await hui.measure(".code-block-line.is-highlighted");
  expect(markedLines).toHaveLength(2);
  // Highlighting lines 8 and 9 keeps every line visible instead of folding after the seventh.
  await expect(transcript.getByRole("button", { name: /hidden line/u })).toHaveCount(0);

  const highlighted = await hui.styleOf(".code-block-line.is-highlighted", "background-color");
  const plain = await hui.styleOf(".code-block-line:not(.is-highlighted)", "background-color");
  expect(highlighted).not.toBe(plain);
  const keyword = await hui.styleOf(".code-block-token--kw", "color");
  const codeText = await hui.styleOf(".code-block-text", "color");
  expect(keyword).not.toBe(codeText);

  await transcript.getByRole("button", "Copy code").tap();
  await expect.poll(() => hui.copied()).toBe(REVIEWER_SOURCE);
});

test("maxHeight scrolls a long block inside itself instead of offering hidden lines, wrap starts wrapped, copyable=false hides Copy code and an unknown attribute keeps the fence", { tags: ["RICH-061"], platforms: ["web"] }, async ({ screen, hui }) => {
  const long = Array.from({ length: 24 }, (_, index) => `const row${index + 1} = "${"wide ".repeat(30).trim()}";`);
  const transcript = await reply(screen, hui, `\`\`\`ts maxHeight="120" wrap\n${long.join("\n")}\n\`\`\`\n\n\`\`\`ts copyable=false\nconst hidden = true;\n\`\`\`\n\n\`\`\`ts unknownOption="7"\nconst kept = true;\n\`\`\``);

  await expect(transcript.getByRole("button", { name: /hidden line/u })).toHaveCount(0);
  await expect(transcript.getByRole("button", "Disable word wrap")).toBeVisible();
  await expect.poll(async () => {
    const box = await hui.textOverflow(".code-block-wrapper.is-wrapped .code-block-viewport");
    return box !== null && box.scrollWidth <= box.clientWidth + 1;
  }).toBe(true);
  await expect(transcript.getByRole("region", { name: "TypeScript, code" })).toBeVisible();
  await expect.poll(async () => (await hui.scrolls(".code-block-viewport")).some((node) => node.scroll > node.client)).toBe(true);

  await expect(transcript.getByText("const hidden = true;", { exact: true })).toBeVisible();
  await expect(transcript.getByText("const kept = true;", { exact: true })).toBeVisible();
  // The scrolling block and the one with an unknown attribute keep Copy code; the copyable=false block hides it.
  await expect(transcript.getByRole("button", "Copy code")).toHaveCount(2);
});

test("TypeScript, JSON, Bash and Python fences colour their tokens while an unknown language stays plain text", { tags: ["RICH-061"], platforms: ["web"] }, async ({ screen, hui }) => {
  const transcript = await reply(screen, hui, [
    "```ts\nconst ready = true;\n```",
    '```json\n{"key": 1, "ok": true}\n```',
    '```bash\necho "hi"\n```',
    "```python\ndef greet(): pass\n```",
    "```unknown\nplain text\n```",
  ].join("\n\n"));

  for (const [language, token] of [["ts", "kw"], ["json", "key"], ["bash", "str"], ["python", "kw"]] as const) {
    const tokenColor = await hui.styleOf(`.language-${language} .code-block-token--${token}`, "color");
    const codeColor = await hui.styleOf(`.language-${language}`, "color");
    expect(tokenColor).not.toBe(codeColor);
  }
  await expect(transcript.getByText("unknown", { exact: true })).toBeVisible();
  await expect(transcript.getByText("plain text", { exact: true })).toBeVisible();
  expect(await hui.measure(".language-unknown span")).toHaveLength(0);
});

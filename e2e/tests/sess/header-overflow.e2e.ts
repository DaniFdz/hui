/** A long session title and its metadata shorten to one line with the full title in the heading's tooltip, Open parent
 * and Continue keep only their icons in a narrow header, and at the 320px pane minimum and on a phone the surviving
 * header controls, from the model chip to Continue and Close session pane, stay inside the header and reachable by Tab
 * (SESS-056). The context ring sits in the composer, before the microphone. A bot's chat is the same header with its own
 * controls: at 360px it still names the bot readably and fits every control it draws inside one row. */
import { expect, type Locator } from "e2e";
import { test } from "../../fixtures/hui.ts";

const TITLE = "A very long session title that keeps going well past the width of a narrow chat pane header";

/** Whether `control` lies inside `header`'s own box, which is where a header's controls belong. */
const inside = async (header: Locator, control: Locator) => {
  const [outer, box] = [await header.boundingBox(), await control.boundingBox()];
  if (!outer || !box) return false;
  return box.x >= outer.x - 0.5 && box.x + box.width <= outer.x + outer.width + 0.5
    && box.y >= outer.y - 0.5 && box.y + box.height <= outer.y + outer.height + 0.5;
};

test("a long title and its metadata shorten to one line with the full title in the tooltip, and a narrow or phone header keeps its controls inside it and in the Tab order", { tags: ["SESS-056"], platforms: ["web"] }, async ({ screen, hui }) => {
  const panes = screen.getByTestId("session-pane");
  const divider = screen.getByTestId("pane-divider");
  const step = async (key: string) => {
    await hui.keyboard.down(key);
    await hui.keyboard.up(key);
  };
  /** The active pane draws its actions: each sits inside the header, is reachable, and comes next in the Tab walk. The
   * model chip and the context ring lead the actions group as disclosure summaries of their own, so the walk names them
   * as the nodes they are rather than by a role. */
  const headerControls = async (pane: Locator, controls: readonly Locator[]) => {
    const header = pane.getByTestId("chat-header");
    for (const control of controls) {
      await expect.poll(() => inside(header, control)).toBe(true);
      expect(await hui.reachable(control)).toBe(true);
    }
    await pane.getByRole("button", "Move panel").focus();
    for (const control of controls) {
      await step("Tab");
      await expect(control).toBeFocused();
    }
  };
  /** How wide a header action's written label is: the words, or the 1px of the visually hidden copy. */
  const labelWidth = async (pane: Locator, text: string) => (await pane.getByText(text, { exact: true }).boundingBox())!.width;
  const activate = async (pane: Locator) => {
    await pane.getByTestId("session-title").tap();
    await expect(pane).toHaveAttribute("aria-current", "true");
  };
  const parent = await hui.createSession({ title: "Header parent" });
  const child = await hui.createSubagent(parent);
  await hui.api("PATCH", `/__hui/sessions/${child.id}`, { title: TITLE });
  const worker = await hui.createSession({ title: "Worker chat", tool: "pi" });
  await hui.prompt(worker, "Answer once so Continue has a history");

  await hui.wideScreen(2200);
  await hui.open(`/sessions/${child.id}`);
  await hui.sessionList();
  await (await hui.sessionMenu("Worker chat")).getByText("Open in split pane", { visible: true }).tap();
  await expect(panes).toHaveCount(2);
  const subagentPane = panes.nth(0);
  const workerPane = panes.nth(1);
  await expect(subagentPane.getByTestId("session-title")).toHaveText(TITLE);
  await expect(workerPane.getByTestId("session-title")).toHaveText("Worker chat");

  // The title keeps its full text in the heading's tooltip, and both it and the metadata take one line.
  await activate(subagentPane);
  const heading = subagentPane.getByTestId("session-title");
  await expect(heading).toHaveAttribute("title", TITLE);
  const meta = subagentPane.getByText("Subagent · OTHER · Idle");
  await expect(meta).toHaveAttribute("title", hui.workspace);
  for (const line of [heading, meta]) {
    const size = (await hui.look(line)).size;
    expect((await line.boundingBox())!.height).toBeLessThan(size * 2);
  }
  // A wide header writes Open parent and Continue out.
  expect(await labelWidth(subagentPane, "Open parent")).toBeGreaterThan(40);
  await activate(workerPane);
  expect(await labelWidth(workerPane, "Continue")).toBeGreaterThan(40);

  // At the 320px pane minimum the worker's header keeps Continue as a labeled icon beside the close control, both
  // inside it and in the Tab order.
  const maximum = (await divider.getAttribute("aria-valuemax"))!;
  const paneRight = async () => (await workerPane.boundingBox())!.x + (await workerPane.boundingBox())!.width;
  await hui.dragBy(divider, { dx: (await paneRight()) - (await divider.boundingBox())!.x - 2, dy: 0 },
    async () => expect(divider).toHaveAttribute("aria-valuenow", maximum));
  await expect.poll(async () => Math.round((await workerPane.boundingBox())!.width)).toBe(320);
  await expect(workerPane.getByRole("button", "Continue without a prompt")).toBeVisible();
  await expect.poll(() => labelWidth(workerPane, "Continue")).toBeLessThanOrEqual(1);
  // The header's own controls lead that walk — the model chip, then the actions the pane adds — while the context ring
  // stays in the composer.
  await headerControls(workerPane, [
    workerPane.getByTestId("model-picker-trigger"),
    workerPane.getByRole("button", "Continue without a prompt"),
    workerPane.getByRole("button", "Close session pane"),
  ]);

  // The subagent's pane holds Open parent the same way when it is the narrow one.
  const minimum = (await divider.getAttribute("aria-valuemin"))!;
  await activate(subagentPane);
  await hui.dragBy(divider, { dx: -(await divider.boundingBox())!.x + 2, dy: 0 },
    async () => expect(divider).toHaveAttribute("aria-valuenow", minimum));
  await expect.poll(async () => Math.round((await subagentPane.boundingBox())!.width)).toBe(320);
  await expect(subagentPane.getByRole("button", "Open parent")).toBeVisible();
  await expect.poll(() => labelWidth(subagentPane, "Open parent")).toBeLessThanOrEqual(1);
  expect(await hui.textOf(subagentPane.getByTestId("session-title"))).toBe(TITLE);
  // The header's own controls lead that walk, and the leading group's Open parent comes before them: the order is the
  // header's own.
  await headerControls(subagentPane, [
    subagentPane.getByRole("button", "Open parent"),
    subagentPane.getByTestId("model-picker-trigger"),
    subagentPane.getByRole("button", "Close session pane"),
  ]);

  // On a phone the open session's header holds the same controls, its pane chooser being the Active panel selector.
  await hui.phoneScreen();
  await hui.open(`/sessions/${worker.id}`);
  const phonePane = screen.getByTestId("session-pane", { visible: true });
  await expect(phonePane).toHaveCount(1);
  // The address focuses the pane already showing the worker, its second view here, instead of repeating it in the
  // first: the panel selector names the second pane.
  await expect(hui.picker(phonePane, { prefix: "Active panel: 2 · Chat · Worker chat" })).toBeVisible();
  const phoneHeader = phonePane.getByTestId("chat-header");
  for (const control of [phonePane.getByRole("button", "Continue without a prompt"),
    phonePane.getByRole("button", "Close session pane"), hui.picker(phonePane, { prefix: "Active panel:" })]) {
    await expect(control).toBeVisible();
    expect(await hui.reachable(control)).toBe(true);
  }
  for (const control of [phonePane.getByRole("button", "Continue without a prompt"),
    phonePane.getByRole("button", "Close session pane")]) {
    await expect.poll(() => inside(phoneHeader, control)).toBe(true);
  }
  await phonePane.getByRole("button", "Continue without a prompt").focus();
  await step("Tab");
  await expect(phonePane.getByRole("button", "Close session pane")).toBeFocused();
});

test("a bot's chat at 360px keeps the bot's name readable and every control it draws inside one header row", { tags: ["SESS-056"], platforms: ["web"] }, async ({ screen, hui }) => {
  const bot = (await hui.api<{ bot: { id: string } }>("POST", "/__hui/bots", { name: "Solo", title: "Fixture helper", soul: "# Who I am\nA fixture bot.\n" })).bot;
  // A 360px phone is narrower than either phone target's own viewport: the header has to fit there too, so a name or a
  // control that only fits at 390px is a defect the phone targets cannot see.
  await hui.wideScreen(360, 844);
  await hui.open(`/bots/${bot.id}`);
  const header = screen.getByTestId("chat-header");
  const name = header.getByRole("heading", { name: "Solo", level: 2 });
  await expect(name).toBeVisible();
  await expect(header.getByText("Fixture helper · Idle")).toBeVisible();
  // The bot's own name keeps the room a reader needs instead of collapsing to its first letters, and the row it leads
  // keeps the model card's chip beside it: one row, under 70px, never wrapped onto a second.
  await expect.poll(async () => Math.round((await name.boundingBox())!.width)).toBeGreaterThanOrEqual(80);
  await expect.poll(async () => Math.round((await header.boundingBox())!.height)).toBeLessThan(70);
  // Every control the bot's header draws fits inside the 360px header and can be operated there. A run status pill is
  // drawn only for a goal, a plan or a batch, so it is not on this row; the model chip and the panel toggle are all of
  // it. The context ring and the microphone live in the composer, below.
  const controls = [
    header.getByTestId("model-picker-trigger"),
    header.getByRole("button", "Show the bot panel"),
  ];
  for (const control of controls) {
    await expect(control).toBeVisible();
    await expect.poll(() => inside(header, control)).toBe(true);
    expect(await hui.reachable(control)).toBe(true);
    const box = (await control.boundingBox())!;
    expect(Math.round(box.x + box.width)).toBeLessThanOrEqual(360);
  }
  // The header holds no second menu: the panel toggle is the bot's one header control.
  await expect(header.getByRole("button", /^Actions for/u)).toHaveCount(0);
  // The composer keeps the context ring before the microphone, both inside the 360px row and reachable.
  const ring = screen.getByLabel(/^Context window:/u);
  const dictate = screen.getByLabel("Dictate");
  for (const control of [ring, dictate]) {
    await expect(control).toBeVisible();
    expect(await hui.reachable(control)).toBe(true);
    const box = (await control.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(Math.round(box.x + box.width)).toBeLessThanOrEqual(360);
  }
  expect((await ring.boundingBox())!.x).toBeLessThan((await dictate.boundingBox())!.x);
  // They work where they sit: the chip opens its own picker, the ring its context popover inside the viewport, and the
  // panel control the panel; closing each leaves the header as it was.
  const escape = async () => {
    await hui.keyboard.down("Escape");
    await hui.keyboard.up("Escape");
  };
  await controls[0]!.tap();
  await expect(screen.getByTestId("model-picker-popover")).toBeVisible();
  await escape();
  await expect(screen.getByTestId("model-picker-popover")).toBeHidden();
  await ring.tap();
  const popover = screen.getByLabel("Context usage");
  await expect(popover).toBeVisible();
  await expect.poll(async () => {
    const box = (await popover.boundingBox())!;
    return Math.round(box.x) >= 0 && Math.round(box.x + box.width) <= 360;
  }).toBe(true);
  await escape();
  await expect(popover).toBeHidden();
  await header.getByRole("button", "Show the bot panel").tap();
  await expect(screen.getByLabel("Solo: bot panel")).toBeVisible();
  await escape();
  await expect(screen.getByLabel("Solo: bot panel")).toBeHidden();
  await expect.poll(async () => Math.round((await name.boundingBox())!.width)).toBeGreaterThanOrEqual(80);
});

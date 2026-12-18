/** Every Settings page keeps one anatomy — its title and introduction, sections that name themselves, at most one control per row beside its label, one height across the controls a row puts beside it, and no sideways scrolling — at a desktop width and at a phone's, where the navigation drawer still reaches each page (SET-102). */
import { expect, type Screen } from "e2e";
import { test, type Hui } from "../../fixtures/hui.ts";

/** The pages in the order Settings lists them, with the label each one's title shows. */
const PAGES = [
  { path: "appearance", label: "Appearance" },
  { path: "notifications", label: "Notifications" },
  { path: "connection", label: "Gateway" },
  { path: "integrations", label: "Integrations" },
  { path: "workers", label: "Workers" },
  { path: "factory", label: "Factory" },
  { path: "models", label: "Models" },
  { path: "plugins", label: "Plugins" },
  { path: "extensions", label: "Extensions" },
  { path: "skills", label: "Skills" },
  { path: "tools", label: "Tools" },
  { path: "memory", label: "Memory" },
  { path: "automation", label: "Automation" },
  { path: "security", label: "Privacy & Security" },
  { path: "worktrees", label: "Worktrees" },
  { path: "diagnostics", label: "Diagnostics" },
] as const;

/** A row's control slot, and the one control a page puts in it. */
const CONTROL = ".settings-row:not(.settings-row--stacked) > .settings-row__control";
/**
 * The controls that take the sheets' shared control height — `--settings-control-height`, 32px on a desktop and 44px on
 * touch: the shared button, the shared single-line field, and the picker Settings owns. Two shapes are left out, and the
 * pinned `openclaw-reference/settings-controls.css` names both: a textarea keeps its natural height, and a switch keeps
 * the 1.25em track HUI draws, whose host still takes the 44px touch target a coarse pointer or a narrow screen gives
 * every control — the `hui-switch` groups below compare those.
 */
const SHARED_CONTROL = `${CONTROL} > :is(.btn, .settings-input:not(textarea), hui-select-picker)`;
const SWITCH = `${CONTROL} > hui-switch`;
/** The page's own box, by the id the shell sets, so a page script cannot name its way past this read. */
const PAGE = "[data-testid='settings-page']";

/** The one height a run of controls agrees on, or a sentence naming the control that stands out of it. */
function uneven(label: string, controls: readonly { text: string; height: number }[]): string[] {
  const shared = controls[0]?.height;
  if (shared === undefined) return [];
  return controls
    .filter((control) => Math.abs(control.height - shared) > 1)
    .map((control) => `${label}: "${name(control.text)}" is ${control.height}px tall against ${shared}px for the rest of the page`);
}

const name = (text: string) => (text.length > 60 ? `${text.slice(0, 60)}…` : text);

/**
 * What one open page breaks of the anatomy, each problem named with the page and the row it is about: the drawn page
 * introduction, a section heading in every drawn section beside a description in at least one of them, at most one drawn
 * control in every row and no row inside another, one height across the controls a row puts beside its label, and neither
 * the document nor the page wider than the `width` it is laid out in.
 */
async function anatomyProblems(screen: Screen, hui: Hui, page: (typeof PAGES)[number], width: number): Promise<string[]> {
  const problems: string[] = [];
  const drawing = async (selector: string, parts: readonly string[] = []) => (await hui.measure(selector, parts)).filter((node) => node.drawn);

  await expect(screen.getByTestId("settings-page-title")).toHaveText(page.label);

  // The page opens with its own introduction: the state slot shares the class, so a state block is not an introduction.
  const intros = await drawing("[data-testid='settings-page'] .settings-page__intro:not([data-settings-state])");
  if (intros.length === 0) problems.push(`${page.label}: no .settings-page__intro draws`);
  else if (intros[0]!.text === "") problems.push(`${page.label}: the introduction draws no text`);

  // Every section names itself, and at least one says what the settings in it are for.
  if ((await drawing("h2.settings-section__heading")).length === 0) problems.push(`${page.label}: no h2.settings-section__heading draws`);
  for (const section of await drawing("section.settings-section", ["h2.settings-section__heading"])) {
    if ((section.parts[0] ?? 0) === 0) problems.push(`${page.label}: a section draws no heading`);
  }
  const descriptions = (await drawing(".settings-section__desc")).filter((node) => node.text !== "");
  if (descriptions.length === 0) problems.push(`${page.label}: no drawn section describes itself`);

  // A row says what it is and owns at most one control, and a row never holds another row. A row with neither text nor a
  // control is a line the page forgot to fill.
  const rows = await drawing(".settings-row", [".settings-row__control", ".settings-row", ".settings-row__text"]);
  for (const row of rows) {
    const [controls, nested, texts] = row.parts as [number, number, number];
    if (controls > 1) problems.push(`${page.label}: the row "${name(row.text)}" holds ${controls} .settings-row__control`);
    if (nested !== 0) problems.push(`${page.label}: the row "${name(row.text)}" holds ${nested} more rows`);
    if (texts === 0 && controls === 0) problems.push(`${page.label}: the row "${name(row.text)}" draws neither text nor a control`);
  }

  // The controls a row puts beside its label share one height, so a column of rows reads as one column.
  problems.push(...uneven(page.label, (await drawing(SHARED_CONTROL)).filter((node) => node.height > 0)));
  problems.push(...uneven(page.label, (await drawing(SWITCH)).filter((node) => node.height > 0)));

  // Nothing scrolls sideways: not the document, and not the page's own box, at this width.
  const root = await hui.textOverflow(":root");
  if (root !== null && root.scrollWidth > width + 1) problems.push(`${page.label}: the document is ${root.scrollWidth}px wide in a ${width}px viewport`);
  const box = await hui.textOverflow(PAGE);
  if (box !== null && box.scrollWidth > width + 1) problems.push(`${page.label}: .settings-page is ${box.scrollWidth}px wide in a ${width}px viewport`);
  return problems;
}

/** Waits for one page to settle into the anatomy at `width`, then fails with every problem the page still shows. */
async function expectAnatomy(screen: Screen, hui: Hui, page: (typeof PAGES)[number], width: number): Promise<void> {
  await expect.poll(() => anatomyProblems(screen, hui, page, width), { message: `${page.label} keeps the Settings anatomy at ${width}px` }).toEqual([]);
}

test("every Settings page keeps the same anatomy at a desktop width and at a phone's, where the drawer still reaches it", { tags: ["SET-102"], platforms: ["web"] }, async ({ screen, hui }) => {
  // The web target lays the page out at 1440 × 900 (e2e.config.ts), which is the desktop this test reads. A phone target
  // has no desktop width and hui.wideScreen() refuses there, so the wide reading is taken at the width the target is in.
  const wide = await hui.viewportSize();
  for (const page of PAGES) {
    await hui.open(`/settings/${page.path}`);
    await expectAnatomy(screen, hui, page, wide.width);
  }

  // A switch selector that stopped matching would leave the height comparison above reading nothing, so one page that
  // draws switches proves the anatomy reads them. Appearance holds the two link-preview switches.
  await hui.open("/settings/appearance");
  await expect.poll(
    async () => (await hui.measure(SWITCH)).filter((node) => node.drawn && node.height > 0).length,
    { message: "the anatomy reads the switches Appearance draws" },
  ).toBeGreaterThan(0);

  // Appearance's Import card is the page's one disclosure: it reveals the form it names, at the caret in its field.
  const field = screen.getByPlaceholder("https://tweakcn.com/themes/...");
  await hui.open("/settings/appearance");
  await expect(screen.getByRole("button", "Import")).toBeVisible();
  await expect(field).toBeHidden();
  await screen.getByRole("button", "Import").tap();
  await expect(screen.getByRole("button", "Import theme")).toBeVisible();
  await expect(field).toBeFocused();

  // A phone keeps the same anatomy at 390 × 844, and its page list is a drawer that opens a page and closes behind it.
  await hui.phoneScreen();
  const narrow = await hui.viewportSize();
  for (const page of PAGES) {
    await hui.open(`/settings/${page.path}`);
    await expectAnatomy(screen, hui, page, narrow.width);
  }
  const open = screen.getByRole("button", "Open navigation");
  await open.tap();
  await expect(screen.getByRole("button", { name: "Close navigation", expanded: true })).toBeVisible();
  await expect(screen.getByLabel("Settings pages")).toBeVisible();
  await screen.getByTestId("settings-page-link").filter({ hasText: "Memory" }).tap();
  await expect(screen.getByTestId("settings-page-title")).toHaveText("Memory");
  await expect(open).toBeVisible();
  await expectAnatomy(screen, hui, PAGES.find((page) => page.path === "memory")!, narrow.width);

  // A phone's switch keeps both halves of the anatomy: the host takes the 44px target the touch rules give it, and the
  // track drawn inside it stays 1.25em (17.5px at Settings' 14px text size), so the target grows and the control does not.
  await hui.open("/settings/appearance");
  await expect.poll(async () => {
    const hosts = (await hui.measure(SWITCH)).filter((node) => node.drawn);
    const tracks = (await hui.measure(`${SWITCH} :is(.hui-switch__track, ui-switch)`)).filter((node) => node.drawn);
    return [
      ...(hosts.length === 0 ? ["the anatomy reads no switch on Appearance"] : []),
      ...(tracks.length === 0 ? ["the anatomy reads no track drawn by a switch on Appearance"] : []),
      ...hosts
        .map((node, index) => ({ node, index }))
        .filter(({ node }) => node.height < 44)
        .map(({ node, index }) => `switch ${index + 1} of ${hosts.length} is ${node.height}px tall in a phone's 44px target`),
      ...tracks
        .map((node, index) => ({ node, index }))
        .filter(({ node }) => node.height > 20)
        .map(({ node, index }) => `switch ${index + 1} of ${tracks.length} draws a ${node.height}px track, not its 1.25em`),
    ];
  }, { message: "a phone gives every switch a 44px target around its 1.25em track" }).toEqual([]);
});

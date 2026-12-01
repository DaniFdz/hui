/**
 * `installTooltips`: which controller a page gets, decided by the browser it runs in.
 *
 * The real floor check runs here — Node is below the Popover API floor by itself, so the first test proves today's card is
 * what a browser without overlays gets, and the second stands above the floor by defining the two prototype methods
 * `support.ts` probes. Both controllers are mocked: what this file proves is the choice and the card it is asked for
 * (`.hui-tooltip`, the anchor's `data-hui-tooltip`, never a native `title`), which is `shell.ts`'s whole contract with
 * this module; the SDK-backed provider and the card itself have their own tests.
 *
 * `installTooltips` installs once per page, so every test imports the module again from a fresh registry.
 */
import assert from "node:assert/strict";
import { afterEach, beforeEach, test, vi } from "vitest";

type LegacyOptions = {
  selector: string;
  cardClass: string;
  data: (anchor: HTMLElement) => string | undefined;
  render: (text: string) => unknown;
};

/** Today's controller, recorded: the card, the selector and how the tip is read off the anchor. */
const legacy = vi.hoisted(() => ({
  options: [] as LegacyOptions[],
  installed: [] as unknown[],
}));

vi.mock("./badge-hovercard.ts", () => ({
  BadgeHovercardController: class {
    constructor(options: LegacyOptions) {
      legacy.options.push(options);
    }

    install(root: Document): void {
      legacy.installed.push(root);
    }
  },
}));

/** The UI SDK's provider, recorded: above the floor it is the one thing that gets installed. */
const overlay = vi.hoisted(() => ({ installed: [] as unknown[] }));

vi.mock("./ui-sdk/tooltip.ts", () => ({
  UiTooltipOverlay: class {
    private readonly selector: string;

    constructor(options: { selector: string }) {
      this.selector = options.selector;
    }

    install(root: Document): void {
      overlay.installed.push({ root, selector: this.selector });
    }
  },
}));

beforeEach(() => {
  legacy.options.length = 0;
  legacy.installed.length = 0;
  overlay.installed.length = 0;
  vi.resetModules();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** The attributes a page puts on an anchor for a tip. */
function anchorOf(text: string): HTMLElement {
  return { dataset: { huiTooltip: text } } as unknown as HTMLElement;
}

/** The markup a Lit template draws, without a DOM: its parts and the values bound to them, in order. */
function markup(value: unknown): string {
  if (Array.isArray(value)) return value.map(markup).join("");
  if (typeof value !== "object" || value === null) return value === null || value === undefined || value === false ? "" : String(value);
  const template = value as { strings?: readonly string[]; values?: readonly unknown[] };
  if (template.strings && template.values) return template.strings.map((part, index) => part + markup(template.values?.[index])).join("");
  return template.values ? markup(template.values) : "";
}

test("below the overlay floor every tip keeps today's card, and the SDK's provider is never installed", async () => {
  const { supportsUiSdkOverlays } = await import("./ui-sdk/support.ts");
  // The real check, never a stub of it: Node has no Popover API, so this is the answer every page below the floor gets.
  assert.equal(supportsUiSdkOverlays(), false, "Node is below the overlay floor by itself");
  const { installTooltips, TOOLTIP_SELECTOR } = await import("./tooltip.ts");
  const doc = { document: true };

  installTooltips(doc as unknown as Document);
  // A second install is a no-op: one delegated controller serves the page, however often the shell asks for it.
  installTooltips(doc as unknown as Document);

  assert.deepEqual(overlay.installed, [], "nothing is handed to the library below its floor");
  assert.deepEqual(legacy.installed, [doc], "today's controller is installed, once, on the document it was given");
  const options = legacy.options[0];
  assert.ok(options, "with the options the shell's tooltips have always run on");
  assert.equal(options.selector, TOOLTIP_SELECTOR);
  assert.equal(options.selector, "[data-hui-tooltip]", "the attribute every call site carries");
  assert.equal(options.cardClass, "hui-tooltip", "the box styles/openclaw-shell.css draws");
  assert.equal(options.data(anchorOf("Copy")), "Copy", "the tip is the anchor's own text");
  assert.equal(options.data(anchorOf("")), undefined, "and an empty attribute is no tip at all");
  assert.equal(markup(options.render("Copy")), "Copy", "the card shows the text the anchor carries");
});

test("above the overlay floor every tip is handed to the SDK's one provider", async () => {
  // The Popover API the floor probes, and nothing else: the real check answers with what is defined here.
  vi.stubGlobal("HTMLElement", class { showPopover(): void {} togglePopover(): boolean { return false; } });
  const { supportsUiSdkOverlays } = await import("./ui-sdk/support.ts");
  assert.equal(supportsUiSdkOverlays(), true, "the real floor check answers true above the stubs");
  const { installTooltips, TOOLTIP_SELECTOR } = await import("./tooltip.ts");
  const doc = { document: true };

  installTooltips(doc as unknown as Document);
  installTooltips(doc as unknown as Document);

  assert.deepEqual(overlay.installed, [{ root: doc, selector: TOOLTIP_SELECTOR }],
    "the provider is installed once, on the same document and the same selector");
  assert.deepEqual(legacy.installed, [], "and the card HUI draws itself is never installed beside it");
});

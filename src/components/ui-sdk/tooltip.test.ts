/**
 * `UiTooltipOverlay` in Node: the policy HUI keeps when the UI SDK's tooltip provider is available.
 *
 * The library never loads here — Node is below the Popover API floor, which is what lets a test build the minimum DOM this
 * module walks: elements that hold attributes, a dataset, their children and their connection, a document whose body is
 * on the page, and the page's own timers. The entry is mocked at the loader, the seam every HUI control proves its upgrade
 * at, so a test reads the download count, the options the controller was opened with and the state HUI reads back.
 *
 * What this proves is what HUI decides, never what the library draws: that installing downloads nothing and makes no
 * provider, that the first tip makes exactly one of each, that the delays are HUI's (250ms, 60ms for a sweep, 280ms of
 * pointer-exit grace), that a close the library starts is read back from `isOpen()` rather than from a timer, and that a
 * page going away closes or destroys the provider it is done with. The fallback card is mocked too: that an entry which
 * never arrives hands the page HUI's own controller is the decision, and `components/tooltip.test.ts` proves the card
 * itself.
 */
import assert from "node:assert/strict";
import { afterEach, beforeEach, test, vi } from "vitest";

/** The card's class, the one `styles/openclaw-shell.css` draws. */
const CARD_CLASS = "hui-tooltip";
const SELECTOR = "[data-hui-tooltip]";
const OPEN_DELAY_MS = 250;
const SWEEP_DELAY_MS = 60;
const POINTER_EXIT_GRACE_MS = 280;

type OpenOptions = { anchor?: Element; payload?: unknown };

/** The library's controller as this module drives it, recorded: how often it was asked, and what it was told. */
const sdk = vi.hoisted(() => ({
  /** How often the entry was downloaded. */
  downloads: 0,
  /** Whether the next download fails, as an offline first visit or a chunk a deploy renamed does. */
  fail: false,
  controllers: 0,
  opens: [] as OpenOptions[],
  closes: 0,
  open: false,
  /** Closes the open tip the way the library does on Escape or an outside press: the promise `open()` returned resolves. */
  settle: undefined as undefined | (() => void),
}));

vi.mock("./loader.ts", () => ({
  loadTooltip: async () => {
    sdk.downloads += 1;
    if (sdk.fail) throw new Error("the entry did not load");
    return {
      createTooltipController: () => {
        sdk.controllers += 1;
        return {
          isOpen: () => sdk.open,
          open: (options?: OpenOptions) => {
            sdk.opens.push(options ?? {});
            sdk.open = true;
            return new Promise<unknown>((resolve) => {
              sdk.settle = () => {
                sdk.open = false;
                resolve({ reason: "escape-key", source: "keyboard" });
              };
            });
          },
          close: () => {
            sdk.closes += 1;
            sdk.settle?.();
            return true;
          },
        };
      },
    };
  },
}));

type LegacyOptions = {
  selector: string;
  cardClass: string;
  data: (anchor: HTMLElement) => string | undefined;
  render: (text: string) => unknown;
};

/** The card HUI draws by itself, recorded: the fallback is proven by the controller it is handed, not by its DOM. */
const legacy = vi.hoisted(() => ({
  options: [] as LegacyOptions[],
  installed: [] as unknown[],
  closed: 0,
}));

vi.mock("../badge-hovercard.ts", () => ({
  BadgeHovercardController: class {
    constructor(options: LegacyOptions) {
      legacy.options.push(options);
    }

    install(root: Document): void {
      legacy.installed.push(root);
    }

    close(): void {
      legacy.closed += 1;
    }
  },
}));

const { UiTooltipOverlay } = await import("./tooltip.ts");

beforeEach(() => {
  // The two globals the module's own DOM reads go through: an element check, and `relatedTarget` in a pointer-out event.
  // Node has neither, and the fake elements above are what both answer to.
  vi.stubGlobal("HTMLElement", FakeElement);
  vi.stubGlobal("Node", FakeElement);
  sdk.downloads = 0;
  sdk.fail = false;
  sdk.controllers = 0;
  sdk.opens.length = 0;
  sdk.closes = 0;
  sdk.open = false;
  sdk.settle = undefined;
  legacy.options.length = 0;
  legacy.installed.length = 0;
  legacy.closed = 0;
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** The minimum element the module walks: attributes, a dataset, its children and whether it is on the page. */
class FakeElement {
  readonly localName: string;
  readonly attributes = new Map<string, string>();
  readonly dataset: Record<string, string> = {};
  /** The selectors this element answers to, so `matches` says what the test means it to say. */
  readonly matchesSelectors = new Set<string>();
  readonly children: FakeElement[] = [];
  /** What the element was handed with `dispatchEvent`, so a test reads the event a hover sends the row. */
  readonly dispatched: Event[] = [];
  parent: FakeElement | null = null;
  isConnected = false;
  className = "";
  id = "";
  textContent = "";

  constructor(localName: string) {
    this.localName = localName;
  }

  append(...nodes: FakeElement[]): void {
    for (const node of nodes) {
      node.parent?.removeChild(node);
      node.parent = this;
      node.connected(this.isConnected);
      this.children.push(node);
    }
  }

  remove(): void {
    this.parent?.removeChild(this);
  }

  removeChild(node: FakeElement): void {
    const index = this.children.indexOf(node);
    if (index >= 0) this.children.splice(index, 1);
    node.parent = null;
    node.connected(false);
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  hasAttribute(name: string): boolean {
    return this.attributes.has(name);
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  matches(selector: string): boolean {
    return this.matchesSelectors.has(selector);
  }

  contains(node: unknown): boolean {
    for (let at = node instanceof FakeElement ? node : null; at; at = at.parent) {
      if (at === this) return true;
    }
    return false;
  }

  dispatchEvent(event: Event): boolean {
    this.dispatched.push(event);
    return true;
  }

  private connected(on: boolean): void {
    this.isConnected = on;
    for (const child of this.children) child.connected(on);
  }
}

/** The page's own window: its timers are the real ones, so `vi.useFakeTimers()` drives them. */
class FakeWindow {
  readonly listeners = new Map<string, ((event: unknown) => void)[]>();

  setTimeout(handler: () => void, delay?: number): number {
    return globalThis.setTimeout(handler, delay) as unknown as number;
  }

  clearTimeout(handle: number): void {
    globalThis.clearTimeout(handle);
  }

  addEventListener(type: string, handler: (event: unknown) => void): void {
    this.listeners.set(type, [...this.listeners.get(type) ?? [], handler]);
  }

  removeEventListener(type: string, handler: (event: unknown) => void): void {
    this.listeners.set(type, (this.listeners.get(type) ?? []).filter((entry) => entry !== handler));
  }

  /** The one handler a test drives, so it never builds an event tree to reach it. */
  handler(type: string): ((event: unknown) => void) | undefined {
    return this.listeners.get(type)?.[0];
  }
}

/** The document the module installs on, and the elements it made. */
class FakeDocument {
  readonly body = new FakeElement("body");
  readonly view = new FakeWindow();
  readonly listeners = new Map<string, ((event: unknown) => void)[]>();
  readonly created: FakeElement[] = [];
  activeElement: FakeElement | null = null;
  defaultView: FakeWindow | null = this.view;

  constructor() {
    // The body is the page itself, so everything appended to it is connected.
    this.body.isConnected = true;
  }

  createElement(tag: string): FakeElement {
    const element = new FakeElement(tag);
    this.created.push(element);
    return element;
  }

  addEventListener(type: string, handler: (event: unknown) => void): void {
    this.listeners.set(type, [...this.listeners.get(type) ?? [], handler]);
  }

  removeEventListener(type: string, handler: (event: unknown) => void): void {
    this.listeners.set(type, (this.listeners.get(type) ?? []).filter((entry) => entry !== handler));
  }

  handler(type: string): ((event: unknown) => void) | undefined {
    return this.listeners.get(type)?.[0];
  }

  count(type: string): number {
    return this.listeners.get(type)?.length ?? 0;
  }
}

type Page = { doc: FakeDocument; overlay: InstanceType<typeof UiTooltipOverlay> };

/** A page with the overlay installed, exactly as `components/tooltip.ts` installs it above the floor. */
function page(): Page {
  const doc = new FakeDocument();
  const overlay = new UiTooltipOverlay({ selector: SELECTOR });
  overlay.install(doc as unknown as Document);
  return { doc, overlay };
}

/** An anchor carrying a tip, on the page. */
function anchorOf(text = "Copy"): FakeElement {
  const anchor = new FakeElement("button");
  anchor.dataset["huiTooltip"] = text;
  anchor.matchesSelectors.add(SELECTOR);
  anchor.isConnected = true;
  return anchor;
}

/** A pointer event over `anchor`, as the browser would hand it to a capture listener on the document. */
function pointer(event: Partial<PointerEvent>, ...path: FakeElement[]): PointerEvent {
  return {
    pointerType: "mouse",
    relatedTarget: null,
    composedPath: () => path,
    stopPropagation: () => {},
    preventDefault: () => {},
    ...event,
  } as unknown as PointerEvent;
}

/** The card the provider draws, read back from the page rather than from the module's own fields. */
function cardOf(page: Page): FakeElement {
  const provider = page.doc.body.children[0];
  const content = provider?.children[0];
  const card = content?.children[0];
  assert.ok(provider && content && card, "the provider, its content and HUI's card are on the page");
  return card;
}

/** Lets the module's own promises settle: the download, the open, and the close the library reports. */
async function settle(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0);
}

/** Hovers an anchor and waits out HUI's open delay, so its tip is up. */
async function hover(page: Page, anchor: FakeElement, delay = OPEN_DELAY_MS): Promise<void> {
  page.doc.handler("pointerover")?.(pointer({}, anchor));
  await vi.advanceTimersByTimeAsync(delay);
  await settle();
}

test("installing downloads nothing and makes no provider: the first tip does both, once", async () => {
  const open = page();
  assert.equal(sdk.downloads, 0, "loading the installer downloads no entry");
  assert.equal(open.doc.created.length, 0, "no provider exists before a tooltip opens");

  const anchor = anchorOf();
  const over = pointer({}, anchor);
  open.doc.handler("pointerover")?.(over);
  assert.equal(sdk.downloads, 0, "the open delay has not run yet, so nothing is downloaded");
  assert.equal(open.doc.created.length, 0, "and no provider is made");

  await vi.advanceTimersByTimeAsync(OPEN_DELAY_MS);
  await settle();
  assert.equal(sdk.downloads, 1, "the first tip downloads the entry once");
  assert.equal(sdk.controllers, 1, "one controller drives the one provider");
  assert.deepEqual(open.doc.created.map((element) => element.localName), ["ui-tooltip", "ui-tooltip-content", "div"]);
  assert.deepEqual(sdk.opens, [{ anchor, payload: "Copy" }], "the tip opens against the anchor, carrying its text");
  assert.equal(sdk.open, true, "the library holds it open");

  const card = cardOf(open);
  assert.equal(card.className, CARD_CLASS, "the card is the box openclaw-shell.css draws");
  assert.equal(card.getAttribute("role"), "tooltip", "and it is the tooltip, not the library's box");
  assert.equal(card.textContent, "Copy", "HUI writes the text the anchor carries");
  assert.equal(anchor.getAttribute("aria-describedby"), card.id, "the anchor describes itself with the card");
  assert.equal(anchor.dispatched.length, 1, "the row's own preview is told to stand down");

  // A second tip on the same page reuses the provider and the entry it already downloaded.
  const other = anchorOf("Rename");
  await hover(open, other, SWEEP_DELAY_MS);
  assert.equal(sdk.downloads, 1, "one entry for the whole page");
  assert.equal(open.doc.created.filter((element) => element.localName === "ui-tooltip").length, 1, "and one provider");
  assert.deepEqual(sdk.opens.map((options) => options.payload), ["Copy", "Rename"]);
  assert.equal(anchor.getAttribute("aria-describedby"), null, "the tip that lost the anchor takes its description away");
  assert.equal(other.getAttribute("aria-describedby"), card.id);
});

test("a pointer leaving the anchor waits out the grace, and a return keeps the tip up", async () => {
  const open = page();
  const anchor = anchorOf();
  await hover(open, anchor);

  open.doc.handler("pointerout")?.(pointer({}, anchor));
  await vi.advanceTimersByTimeAsync(POINTER_EXIT_GRACE_MS - 1);
  assert.equal(sdk.closes, 0, "the tip is still up a pixel of time before the grace runs out");

  // Back on the anchor before the grace ends: the close is dropped, not restarted.
  await hover(open, anchor, OPEN_DELAY_MS);
  await vi.advanceTimersByTimeAsync(POINTER_EXIT_GRACE_MS);
  assert.equal(sdk.closes, 0, "a pointer that came back keeps the tip it had");
  assert.equal(anchor.getAttribute("aria-describedby"), cardOf(open).id);

  open.doc.handler("pointerout")?.(pointer({}, anchor));
  await vi.advanceTimersByTimeAsync(POINTER_EXIT_GRACE_MS);
  await settle();
  assert.equal(sdk.closes, 1, "leaving for good closes the tip through the library");
  assert.equal(anchor.getAttribute("aria-describedby"), null, "and HUI's state goes with it");
});

test("a close the library starts resets HUI's state, so the next hover opens the tip again", async () => {
  const open = page();
  const anchor = anchorOf();
  await hover(open, anchor);
  const card = cardOf(open);

  // The library closes it the way it does on Escape or an outside press: nothing in HUI ran.
  assert.ok(sdk.settle, "the controller's open promise is the channel HUI reads the close from");
  sdk.settle();
  await settle();
  assert.equal(sdk.open, false);
  assert.equal(anchor.getAttribute("aria-describedby"), null, "the anchor stops describing a card nobody shows");

  // The next hover opens a tip again: HUI's state was reset by the close, not left holding the old one.
  await hover(open, anchor);
  assert.deepEqual(sdk.opens.map((options) => options.payload), ["Copy", "Copy"], "the same anchor opens again");
  assert.equal(sdk.controllers, 1, "and still through the one provider");
  assert.equal(anchor.getAttribute("aria-describedby"), card.id);
});

test("Escape closes the tip HUI is showing, and a touch pointer never opens one", async () => {
  const open = page();
  const anchor = anchorOf();
  await hover(open, anchor);

  const escape = pointer({ key: "Escape" } as Partial<PointerEvent>);
  const prevented: string[] = [];
  const stopped: string[] = [];
  open.doc.handler("keydown")?.({
    key: "Escape",
    preventDefault: () => prevented.push("preventDefault"),
    stopPropagation: () => stopped.push("stopPropagation"),
  });
  assert.deepEqual(prevented, ["preventDefault"], "the key belongs to the tip while it is up");
  assert.deepEqual(stopped, ["stopPropagation"]);
  assert.equal(sdk.closes, 1, "the library takes the card down");
  assert.equal(anchor.getAttribute("aria-describedby"), null);

  // A tip already dismissed does not swallow the page's own Escape.
  open.doc.handler("keydown")?.({ key: "Escape", preventDefault: () => prevented.push("again"), stopPropagation: () => {} });
  assert.deepEqual(prevented, ["preventDefault"], "nothing is up, so the page keeps its key");
  assert.equal(escape.pointerType, "mouse");

  // A finger on an anchor is a press, not a hover: no tip, and no download left over from it.
  const downloads = sdk.downloads;
  open.doc.handler("pointerover")?.(pointer({ pointerType: "touch" }, anchorOf("Tapped")));
  await vi.advanceTimersByTimeAsync(OPEN_DELAY_MS);
  await settle();
  assert.equal(sdk.downloads, downloads, "a touch pointer never opens a tip");
  assert.equal(sdk.opens.length, 1, "and never asks the library for one");

  // A press on the anchor it describes closes the tip, as it has since HUI drew the card itself.
  await hover(open, anchor);
  assert.equal(sdk.opens.length, 2, "the anchor opens it again");
  open.doc.handler("click")?.(pointer({}, anchor));
  await settle();
  assert.equal(sdk.closes, 2, "a press on the anchor closes the tip");
  assert.equal(anchor.getAttribute("aria-describedby"), null);
});

test("an entry that never arrives hands every tip back to the card HUI draws itself", async () => {
  sdk.fail = true;
  const open = page();
  const anchor = anchorOf();
  await hover(open, anchor, OPEN_DELAY_MS);

  assert.equal(sdk.downloads, 1, "the download was tried");
  assert.equal(open.doc.created.length, 0, "and no half-built provider is left on the page");
  assert.deepEqual(legacy.installed, [open.doc], "today's controller is installed on the same document");
  const options = legacy.options[0];
  assert.ok(options, "with the card HUI has always drawn");
  assert.equal(options.selector, SELECTOR);
  assert.equal(options.cardClass, CARD_CLASS);
  assert.equal(options.data(anchor as unknown as HTMLElement), "Copy", "reading the tip off the anchor as it always did");
  assert.equal(open.doc.count("pointerover"), 0, "the overlay's own listeners are gone, so nothing handles it twice");
});

test("a page going away closes the card, and one leaving for good takes the provider with it", async () => {
  const frozen = page();
  const frozenAnchor = anchorOf();
  await hover(frozen, frozenAnchor);
  frozen.doc.view.handler("pagehide")?.({ persisted: true });
  await settle();
  assert.equal(sdk.closes, 1, "a page frozen into the back/forward cache closes the card it would come back with");
  assert.equal(frozen.doc.body.children.length, 1, "and keeps the provider for the hover after it");
  await hover(frozen, frozenAnchor);
  assert.equal(sdk.opens.length, 2, "the restored page still opens tips");

  const gone = page();
  await hover(gone, anchorOf());
  gone.doc.view.handler("pagehide")?.({ persisted: false });
  await settle();
  assert.deepEqual(gone.doc.body.children, [], "a page going away for good takes the provider with it");
  assert.equal(gone.doc.count("pointerover"), 0, "and its listeners");

  // Nothing opens a provider again once the document is gone.
  const downloads = sdk.downloads;
  const opens = sdk.opens.length;
  gone.doc.handler("pointerover")?.(pointer({}, anchorOf("Too late")));
  await vi.advanceTimersByTimeAsync(OPEN_DELAY_MS);
  await settle();
  assert.equal(sdk.downloads, downloads, "a destroyed overlay downloads nothing");
  assert.equal(sdk.opens.length, opens, "and opens nothing");
  assert.deepEqual(legacy.installed, [], "and never falls back to a card it cannot show");
});

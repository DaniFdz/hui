/**
 * `<hui-command-palette>`: the command palette's field, its result rows and the keyboard HUI's Cmd/Ctrl+K palette has
 * always answered, drawn with HUI's own markup below the control floor in `support.ts` and, above it, with the UI SDK's
 * `<ui-command>` tree.
 *
 * The caller owns everything the palette says and chooses: its groups, headings, row labels and descriptions, the
 * highlighted row's index, the query and what a chosen row does. This element owns only the listbox itself — the rows'
 * classes and ARIA, the empty row, and which key does what — so `views/command-palette.ts` keeps the ranking, the cap,
 * the categories and the action it dispatches, and hands them over as rows.
 *
 * Above the floor the tree is drawn from the first render and the library upgrades it in place when `loader.ts`'s entry
 * lands, so the field is never replaced and never loses focus. The library writes `role="combobox"`, `role="listbox"`,
 * `role="option"`, `aria-selected`, `aria-activedescendant` and `aria-controls`, keeps the authored order (`filter="false"`,
 * because the caller already ranked and filtered), moves the highlight with the arrows and runs it with Enter. Nothing
 * HUI draws writes those attributes above the floor: an authored `id` or `aria-*` would be kept by the library and could
 * point at an element it never wrote.
 *
 * The install is a download, so the palette is usable before it lands. Until it does — and below the floor, and after a
 * download that fails, where the fallback markup replaces the library's — this element answers the keys itself through
 * `commandKey`, the one place the palette's keyboard contract is written, with the same `requestAnimationFrame`
 * scroll-into-view on the arrows. A row press is the caller's until the library is on the page; from then on the
 * library's own press reports `action` and this element stays out of the way, so one press chooses one row.
 *
 * The cold-cache window is drawn as HUI's palette and nothing else: before the entry lands, above the floor, the rows on
 * the page are HUI's own markup with HUI's ids, classes and keys, and the field has not yet got the library's combobox
 * ARIA — it is a field whose arrows, Enter and Escape HUI answers until the library's parts are registered. The handover
 * also writes the one thing HUI still holds on that render: the query the field's text became, which the library's own
 * store starts empty and draws the field from. The keys are handed over on two facts and never one: the download
 * resolved and the library's parts are on the page, measured with `customElements.get`. The module defines its elements
 * while it evaluates and the promise's `.then` runs in its own microtask, so the two can be a microtask apart, and a
 * handover that rested on `#loaded` alone would leave one microtask in which HUI's press and the library's own `action`
 * could both choose a row. From that point on the library brings keys the palette did not have, and they exist above
 * the floor only: PageUp and PageDown move the highlight ten rows, and on a Mac Ctrl+N and Ctrl+P move it one row down
 * and up. Neither the fallback nor a failed download widens HUI's own arrows.
 *
 * Escape is the one key that is always HUI's, in the capture phase: one press closes the palette, as it always has,
 * instead of the library first clearing the search under it.
 */
import { LitElement, html, nothing, type TemplateResult } from "lit";

import { icons } from "../../lib/icons.ts";
import { loadCommand } from "./loader.ts";
import { supportsUiSdkControls } from "./support.ts";

/** How the palette is drawn: the library's tree above the control floor, HUI's own markup below it. */
export type CommandMode = "sdk" | "native";

/** One row of the palette: what it says, and the icon its caller draws for it. */
export type CommandRow = {
  /** The row's own id, which is also the library item's `value`: what an `action` reports back. */
  id: string;
  label: string;
  description: string;
  icon: TemplateResult;
};

/** One group of rows under the heading its caller names. */
export type CommandGroupView = { label: string; rows: readonly CommandRow[] };

/** What the rows say, and which one the caller's keyboard state has highlighted. */
export type CommandPaletteView = {
  groups: readonly CommandGroupView[];
  /** The highlighted row's place in the flat list, across groups. */
  activeIndex: number;
  /** The search text, which the fallback field draws and the library's field is told once, when it takes the field. */
  query: string;
};

/**
 * What a key or a press asks the caller to do. `onIndex` is a place in the flat list, `onRun`/`onPress` a row's id, and
 * `onQuery` the text the operator typed.
 */
export type CommandHandlers = {
  onQuery: (query: string) => void;
  onIndex: (index: number) => void;
  /** A row was pressed before the library owns the rows. Once it does, its own press reports the run as `action`. */
  onPress: (id: string) => void;
  /** The library ran a row: Enter on the highlight, a press, or a row's own shortcut. */
  onRun: (id: string) => void;
};

/** How a caller's index arithmetic wraps: `views/command-palette.ts`'s `nextCommandPaletteIndex`. */
export type CommandIndexStep = (current: number, length: number, key: "ArrowDown" | "ArrowUp") => number;

/** One key's meaning, decided without a DOM so the keyboard contract is proven at the boundary that owns it. */
export type CommandKeyAction =
  /** Escape: close the palette, before anything inside it reacts. */
  | { kind: "close" }
  /** An arrow key: the row the highlight moves to. */
  | { kind: "move"; index: number }
  /** Enter: the row to run, or nothing when the palette has no rows. */
  | { kind: "press"; id: string | undefined };

/** What `commandKey` needs: the rows, the highlight, and whether the library already owns the keyboard. */
export type CommandKeyOptions = {
  /** Whether the library's tree is on the page and registered, so its own keys already work. */
  ownsKeys: boolean;
  rows: readonly CommandRow[];
  activeIndex: number;
  nextIndex: CommandIndexStep;
};

/** A row's place in the flat list, or -1 for an id the palette no longer draws. */
export function commandIndexById(rows: readonly CommandRow[], id: string | null | undefined): number {
  if (id === null || id === undefined) return -1;
  return rows.findIndex((row) => row.id === id);
}

/** The highlighted place, clamped to the rows the palette has: an index left over from a longer list lands on the last row. */
export function commandActiveIndex(activeIndex: number, length: number): number {
  return length === 0 ? 0 : Math.min(activeIndex, length - 1);
}

/** The row the highlight is on, or nothing while the palette has no rows. */
export function commandRowAt(rows: readonly CommandRow[], activeIndex: number): CommandRow | undefined {
  return rows[commandActiveIndex(activeIndex, rows.length)];
}

/**
 * What one key does to the palette. Escape closes it whatever path drew it, in the capture phase, so one press closes
 * the palette rather than clearing the search the library keeps under it. Every other key belongs to the library once
 * its tree is registered; before that — below the floor, or while the entry downloads — the arrows move the highlight
 * through the caller's own index arithmetic and Enter runs the row it is on.
 */
export function commandKey(
  event: Pick<KeyboardEvent, "key">,
  options: CommandKeyOptions,
): CommandKeyAction | undefined {
  if (event.key === "Escape") return { kind: "close" };
  if (options.ownsKeys) return undefined;
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    const length = options.rows.length;
    return { kind: "move", index: options.nextIndex(commandActiveIndex(options.activeIndex, length), length, event.key) };
  }
  if (event.key === "Enter") return { kind: "press", id: commandRowAt(options.rows, options.activeIndex)?.id };
  return undefined;
}

/**
 * Whether a row press is HUI's to answer: only until the library owns the rows. From then on the library's own press
 * reports the run as `action`, and choosing here as well would choose one row twice.
 */
export function commandPressAnswers(id: string, ownsKeys: boolean): string | undefined {
  return ownsKeys ? undefined : id;
}

/**
 * The query the handover writes into the library, or nothing when there is nothing to say. The field is drawn from the
 * library's own store, which starts at the empty string, so the operator's text typed before the entry landed is only
 * kept if that store is told it: one write, on the render that hands the field over. A library that already holds HUI's
 * query — the palette nobody typed into, and every warm one where the entry was on the page before the palette opened —
 * is left alone, so its state is never rewritten for a field that already agrees with it.
 */
export function commandHandoverQuery(query: string, libraryQuery: unknown): string | undefined {
  return libraryQuery === query ? undefined : query;
}

/** A change event's value, as the library reports one: `detail.value`, and nothing for any other event. */
function changeValue(event: Event): unknown {
  return (event as CustomEvent<{ value?: unknown }>).detail?.value;
}

/** The row HUI has always drawn for a palette with no matches: the search glyph, then `No results`. */
function emptyRow(): TemplateResult {
  return html`<span class="nav-item__icon" style="opacity:0.3;width:20px;height:20px">${icons.search}</span><span>No results</span>`;
}

/**
 * The rows of one group, as the fallback draws them: the same classes, ids and ARIA HUI's palette has always drawn, so a
 * browser below the floor reads and looks the same as it did before the library existed.
 */
function nativeRows(view: CommandPaletteView, rows: readonly CommandRow[], handlers: CommandHandlers): TemplateResult {
  const active = commandActiveIndex(view.activeIndex, rows.length);
  return html`${view.groups.map((group) => html`
    <div class="cmd-palette__group-label">${group.label}</div>
    ${group.rows.map((row) => {
      const index = commandIndexById(rows, row.id);
      const highlighted = index === active;
      return html`<div
        id=${`command-palette-option-${index}`}
        class="cmd-palette__item ${highlighted ? "cmd-palette__item--active" : ""}"
        role="option"
        aria-selected=${String(highlighted)}
        @click=${() => handlers.onPress(row.id)}
        @mouseenter=${() => handlers.onIndex(index)}
      >
        <span class="nav-item__icon">${row.icon}</span>
        <span>${row.label}</span>
        <span class="cmd-palette__item-desc">${row.description}</span>
      </div>`;
    })}
  `)}`;
}

/**
 * The rows of one group, as the library draws them: its parts, in HUI's boxes, in the caller's order. The highlighted
 * row carries HUI's own class only until the library's parts are registered: from then on the library marks the row it
 * highlights with `data-highlighted`, of which there is one source of truth, and a class written from HUI's index could
 * disagree with it.
 */
function sdkRows(
  view: CommandPaletteView,
  rows: readonly CommandRow[],
  handlers: CommandHandlers,
  libraryRows: boolean,
): TemplateResult {
  const active = commandActiveIndex(view.activeIndex, rows.length);
  return html`${view.groups.map((group) => html`<ui-command-group>
    <ui-command-group-label class="cmd-palette__group-label">${group.label}</ui-command-group-label>
    ${group.rows.map((row) => html`<ui-command-item
      value=${row.id}
      class="cmd-palette__item ${!libraryRows && commandIndexById(rows, row.id) === active ? "cmd-palette__item--active" : ""}"
      @click=${() => handlers.onPress(row.id)}
    >
      <span class="nav-item__icon">${row.icon}</span>
      <span>${row.label}</span>
      <span class="cmd-palette__item-desc">${row.description}</span>
    </ui-command-item>`)}
  </ui-command-group>`)}`;
}

/**
 * The palette's field and rows on one path. Both draw the same row text — the icon, the label, then the description, so
 * an option reads as its name and never only as an `aria-label` — and the same fixed id on the field, which the library
 * keeps when it upgrades the element.
 *
 * Above the floor the rows live inside the library's `ui-command-list`, and the empty row sits beside it, outside the
 * listbox as the library needs it, inside the scroll box the palette has always had — the box the caller's test id and
 * its max height sit on. Both are drawn on every render, even when the palette has nothing to show: the library keeps
 * the list's own state and the empty part's text, and a list that is removed and re-made under it never settles, leaving
 * `No results` in a stash the operator cannot see.
 *
 * The empty part is hidden by two markers that describe one condition. The library sets `data-empty` on it while it is
 * empty, but it writes nothing before its parts are registered, which is after the entry's download — a cold palette that
 * matches nothing would show a blank gap where `No results` belongs. So this element writes its own marker on every
 * render, `data-hui-empty`, exactly when the palette has no rows, and `styles/ui-sdk-controls.css` hides the part only
 * when neither marker is there: before the entry lands the part shows whenever the palette is empty, and once the
 * library binds the two agree and nothing changes.
 *
 * `libraryRows` says the library's parts are registered and it owns the rows: the highlighted row is then its own
 * `data-highlighted` alone, so HUI stops writing `.cmd-palette__item--active` and the two cannot disagree for a frame.
 * Below the floor the box itself is the listbox, exactly as it was, and it holds the empty row or the rows.
 */
export function commandBody(
  mode: CommandMode,
  view: CommandPaletteView,
  handlers: CommandHandlers,
  libraryRows = false,
): TemplateResult {
  const rows = view.groups.flatMap((group) => group.rows);
  if (mode === "native") {
    return html`<input
      autofocus
      id="command-palette-input"
      class="cmd-palette__input"
      role="combobox"
      aria-autocomplete="list"
      aria-controls="command-palette-listbox"
      aria-activedescendant=${rows.length === 0 ? nothing : `command-palette-option-${commandActiveIndex(view.activeIndex, rows.length)}`}
      aria-expanded="true"
      placeholder="Search or jump to…"
      .value=${view.query}
      @input=${(event: InputEvent) => handlers.onQuery((event.currentTarget as HTMLInputElement).value)}
    />
    <div id="command-palette-listbox" class="cmd-palette__results" role="listbox" data-testid="command-palette-results">
      ${rows.length === 0
        ? html`<div class="cmd-palette__empty" role="status">${emptyRow()}</div>`
        : nativeRows(view, rows, handlers)}
    </div>`;
  }
  return html`<ui-command
    filter="false"
    @valuechange=${(event: Event) => {
      const value = changeValue(event);
      const index = commandIndexById(rows, typeof value === "string" ? value : null);
      if (index >= 0) handlers.onIndex(index);
    }}
    @querychange=${(event: Event) => {
      const value = changeValue(event);
      if (typeof value === "string") handlers.onQuery(value);
    }}
    @action=${(event: Event) => {
      const value = changeValue(event);
      if (typeof value === "string") handlers.onRun(value);
    }}
  >
    <ui-command-input>
      <input
        autofocus
        id="command-palette-input"
        class="cmd-palette__input"
        placeholder="Search or jump to…"
        @input=${(event: InputEvent) => handlers.onQuery((event.currentTarget as HTMLInputElement).value)}
      />
    </ui-command-input>
    <div class="cmd-palette__results" data-testid="command-palette-results">
      <ui-command-empty class="cmd-palette__empty" ?data-hui-empty=${rows.length === 0}>${emptyRow()}</ui-command-empty>
      <ui-command-list>${sdkRows(view, rows, handlers, libraryRows)}</ui-command-list>
    </div>
  </ui-command>`;
}

/**
 * Whether the library's parts are registered: `@ui-sdk/web/command` defines `<ui-command-input>` with the rest of its
 * elements, so its presence is registration. A page without `customElements` — Node — has none.
 */
function registeredInPage(): boolean {
  return typeof customElements !== "undefined" && customElements.get("ui-command-input") !== undefined;
}

/** What a transport is handed, and what a test replaces to stand the library's path up without the library. */
export type CommandTransportOptions = {
  /** Renders the element again, so the path this palette needs reaches the page. */
  refresh: () => void;
  /** The control floor, `support.ts`'s own check unless a test stands the library's path up in Node. */
  aboveFloor?: () => boolean;
  /** The entry's download, `loader.ts`'s own unless a test stands the library's path up in Node. */
  download?: () => Promise<unknown>;
  /** Whether the entry's elements are registered, `customElements.get` unless a test stands the path up in Node. */
  registered?: () => boolean;
};

/**
 * One palette's two paths and the road between them: which one it is drawn on, when the entry is asked for, and whether
 * the library has taken the keyboard yet. The element above it only draws and answers keys, so this holds the behaviour
 * a Node test can drive without a DOM or the library.
 */
export class CommandTransport {
  readonly #refresh: () => void;
  readonly #aboveFloor: () => boolean;
  readonly #download: () => Promise<unknown>;
  readonly #registered: () => boolean;
  #mode: CommandMode;
  /** True once the entry's download resolved, so the library's tree on the page is live. */
  #loaded = false;
  #loading = false;
  /** False once the palette left the page: a download that lands later draws nothing and calls no one back. */
  #live = true;
  /** False until the render that hands the field over has written the library's query. */
  #handedOver = false;

  constructor(options: CommandTransportOptions) {
    this.#refresh = options.refresh;
    this.#aboveFloor = options.aboveFloor ?? supportsUiSdkControls;
    this.#download = options.download ?? loadCommand;
    this.#registered = options.registered ?? registeredInPage;
    this.#mode = this.#aboveFloor() ? "sdk" : "native";
  }

  /** The path this palette draws: the library's tree above the floor, HUI's own markup below it or after a failure. */
  get mode(): CommandMode {
    return this.#mode;
  }

  /** Whether the entry's download has resolved. The library's own parts say whether they are registered: `ownsKeys`. */
  get loaded(): boolean {
    return this.#loaded;
  }

  /**
   * Whether the keys belong to the library: its tree is on the page, the entry has landed, and its parts are registered,
   * so it moves the highlight, runs the highlighted row and keeps `aria-activedescendant` current itself.
   *
   * Registration is measured and not assumed from the download: the module defines its elements while it evaluates and the
   * promise's `.then` runs in its own microtask, so `#loaded` alone would leave one microtask in which HUI's press and the
   * library's own `action` could both choose a row.
   */
  get ownsKeys(): boolean {
    return this.#mode === "sdk" && this.#loaded && this.#registered();
  }

  /** A palette is on screen: above the floor, the entry is asked for once, never before a palette is drawn. */
  shown(): void {
    if (this.#mode !== "sdk" || this.#loaded || this.#loading) return;
    this.#loading = true;
    void this.#download().then(() => {
      this.#loading = false;
      if (!this.#live) return;
      this.#loaded = true;
      this.#refresh();
    }, () => {
      // The entry never arrived (an offline first visit, a chunk a deploy renamed): the fallback markup is the palette,
      // so the operator still gets their rows. Only a reload retries a failed import (see `loader.ts`).
      this.#loading = false;
      if (!this.#live) return;
      this.#mode = "native";
      this.#refresh();
    });
  }

  /**
   * Whether this render is the one that hands the field to the library: true once, on the first render after both facts
   * of the handover hold, and never again. The library draws the field from its own store, which starts empty, so that
   * render is the only one allowed to tell it HUI's query; afterwards the field is the operator's and the library's, and
   * a later render writing it again could only fight what is being typed. A palette that never owns the field — below
   * the floor, or after a download that failed — hands nothing over.
   */
  takeHandover(): boolean {
    if (this.#handedOver || !this.ownsKeys) return false;
    this.#handedOver = true;
    return true;
  }

  /** The palette left the page: whatever the download reports afterwards is nobody's. */
  discard(): void {
    this.#live = false;
  }

  /**
   * The palette is on the page again — re-parented rather than re-made — so it is live again and asks for the entry it
   * may have given up on while it was away. The first connect comes through here too: a palette on screen wants its
   * entry, and a palette that already has it (or is already waiting for it) asks for nothing.
   */
  reconnect(): void {
    this.#live = true;
    this.shown();
  }
}

/**
 * `<hui-command-palette>`: draws the field and the rows on the path this browser gets, and answers the palette's keys
 * itself until the library's tree is live.
 */
export class HuiCommandPalette extends LitElement {
  static override properties = {
    groups: { attribute: false },
    activeIndex: { type: Number },
    query: { type: String },
    nextIndex: { attribute: false },
    onQuery: { attribute: false },
    onActiveIndex: { attribute: false },
    onChoose: { attribute: false },
    onClose: { attribute: false },
  };

  /** The rows, under the headings the caller names. */
  declare groups: readonly CommandGroupView[];
  /** The highlighted row's place in the flat list. */
  declare activeIndex: number;
  /** The search text: the fallback field draws it, and the library's field is told it once, at the handover. */
  declare query: string;
  /** The caller's index arithmetic, so a palette has one wrap rule: `nextCommandPaletteIndex`. */
  declare nextIndex: CommandIndexStep;
  declare onQuery: ((query: string) => void) | undefined;
  declare onActiveIndex: ((index: number) => void) | undefined;
  declare onChoose: ((id: string) => void) | undefined;
  declare onClose: (() => void) | undefined;

  readonly #transport: CommandTransport;
  /** Whether focus was inside this palette before the last update: where it goes back after a path replaced the field. */
  #hadFocus = false;

  constructor() {
    super();
    this.groups = [];
    this.activeIndex = 0;
    this.query = "";
    this.nextIndex = (current, length, key) => (length === 0
      ? 0
      : key === "ArrowDown" ? (current + 1) % length : (current - 1 + length) % length);
    this.#transport = new CommandTransport({ refresh: () => this.requestUpdate() });
  }

  /** The palette is a box in the dialog HUI draws around it, not a shadow root of its own: its rows are the page's. */
  override createRenderRoot(): this {
    return this;
  }

  override connectedCallback(): void {
    super.connectedCallback();
    // The capture phase, so Escape closes the palette before the library's field hears it and clears the search.
    this.addEventListener("keydown", this.#keydown, true);
    // The palette is on screen: the entry downloads now, and a palette that comes back from a re-parenting is live
    // again and asks for the entry it gave up on while it was away.
    this.#transport.reconnect();
  }

  override disconnectedCallback(): void {
    this.removeEventListener("keydown", this.#keydown, true);
    this.#transport.discard();
    super.disconnectedCallback();
  }

  /** The field the palette opens with takes the focus. */
  protected override firstUpdated(): void {
    this.#input()?.focus();
  }

  protected override willUpdate(): void {
    // Read before the update replaces anything: after it, an element that was focused is gone and cannot say so.
    this.#hadFocus = this.#hasFocus();
  }

  protected override updated(): void {
    this.#handOver();
    // A path that replaced the field (a download that failed, a floor below the library's) takes focus with it.
    if (this.#hadFocus && !this.#hasFocus()) this.#input()?.focus();
  }

  /**
   * Hands the field over once. The library's store starts at the empty query and its parts write the field's value from
   * it, so the render that gives it the keyboard is also the one that tells it what the operator has already typed:
   * without that, the entry landing under a query typed against HUI's own rows would clear the field and leave the rows
   * HUI filtered by a text the field no longer shows. HUI's query is the text to hand over because it is the one the
   * rows on the page were ranked from, and the field's own text is what became it on the way there. Nothing writes the
   * library's query again, so typing after the handover stays between the field, the library and the caller's query.
   */
  #handOver(): void {
    if (!this.#transport.takeHandover()) return;
    const library = this.querySelector<HTMLElement & { query?: unknown }>("ui-command");
    if (!library) return;
    const query = commandHandoverQuery(this.query, library.query);
    if (query !== undefined) library.query = query;
  }

  override render(): TemplateResult {
    // The library's parts are registered exactly while its tree owns the keys, and from then on it marks the row it
    // highlights itself, so HUI writes no second marker of its own.
    return commandBody(this.#transport.mode, {
      groups: this.groups,
      activeIndex: this.activeIndex,
      query: this.query,
    }, {
      onQuery: (query) => this.onQuery?.(query),
      onIndex: (index) => this.onActiveIndex?.(index),
      onPress: (id) => {
        const chosen = commandPressAnswers(id, this.#transport.ownsKeys);
        if (chosen !== undefined) this.onChoose?.(chosen);
      },
      onRun: (id) => this.onChoose?.(id),
    }, this.#transport.ownsKeys);
  }

  /** The palette's keys, decided by `commandKey` and answered against the rows on the page. */
  readonly #keydown = (event: KeyboardEvent): void => {
    const action = commandKey(event, {
      ownsKeys: this.#transport.ownsKeys,
      rows: this.#rows(),
      activeIndex: this.activeIndex,
      nextIndex: this.nextIndex,
    });
    if (!action) return;
    event.preventDefault();
    if (action.kind === "close") {
      event.stopPropagation();
      this.onClose?.();
      return;
    }
    if (action.kind === "move") {
      this.onActiveIndex?.(action.index);
      this.#reveal();
      return;
    }
    if (action.id !== undefined) this.onChoose?.(action.id);
  };

  /**
   * Brings the highlighted row into view on the next frame, as the palette always has: the element has not been drawn at
   * its new place yet when the key is answered.
   */
  #reveal(): void {
    const view = this.ownerDocument?.defaultView;
    if (!view) return;
    view.requestAnimationFrame(() => this.querySelector<HTMLElement>(".cmd-palette__item--active")?.scrollIntoView({ block: "nearest" }));
  }

  #rows(): readonly CommandRow[] {
    return this.groups.flatMap((group) => group.rows);
  }

  #input(): HTMLInputElement | null {
    return this.querySelector<HTMLInputElement>("#command-palette-input");
  }

  #hasFocus(): boolean {
    const active: unknown = this.ownerDocument?.activeElement;
    return active instanceof Node && this.contains(active);
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "hui-command-palette": HuiCommandPalette;
  }
}

if (typeof customElements !== "undefined" && !customElements.get("hui-command-palette")) {
  customElements.define("hui-command-palette", HuiCommandPalette);
}

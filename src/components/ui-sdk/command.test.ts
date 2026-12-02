/**
 * `<hui-command-palette>` in Node: the rows each path draws, what one library event means, and which key does what.
 *
 * The library never loads here — Node is below the control floor in `support.ts`, and a test that stands the library's
 * path up replaces the three things this module asks it for: the floor check, the entry's download, and whether the
 * entry's parts are registered. Everything else is the module's own code, driven through the transport, the two
 * templates and the key decision, so no test imports the library and nothing here needs a DOM.
 *
 * That is enough to prove what HUI decides rather than what the library draws: the fallback paints the listbox and the
 * options HUI has always drawn, the library's path authors none of the ARIA the library writes for itself, an option
 * reads as its label then its description with no `aria-label` of its own, the empty part carries HUI's own marker until
 * the library writes its own, the highlighted row has one marker at a time, a `valuechange` names the highlighted row's
 * place, `querychange` and `action` reach the caller, one press chooses one row, Escape closes before anything inside the
 * palette reacts, the keys are the library's only once its parts are registered, the field is handed the query typed
 * before the entry landed exactly once, and the entry downloads only when a palette is on screen — again after one that
 * was discarded comes back.
 */
import assert from "node:assert/strict";
import { html, nothing } from "lit";
import { test } from "vitest";

import {
  commandActiveIndex,
  commandBody,
  commandHandoverQuery,
  commandIndexById,
  commandKey,
  commandPressAnswers,
  commandRowAt,
  CommandTransport,
  type CommandHandlers,
  type CommandKeyOptions,
  type CommandPaletteView,
  type CommandRow,
} from "./command.ts";

/**
 * A rendered template as a page reads it. A value prints as the text or attribute value it would hold, a handler prints
 * as `fn`, and `nothing` prints as its own name: Lit removes the attribute it is bound to, which is a statement a test
 * can make and an empty string cannot. A boolean attribute part (`?data-empty=${…}`) prints as Lit draws it: the
 * attribute with an empty value when the binding is truthy, and nothing at all when it is not.
 */
function view(value: unknown): string {
  if (value === nothing) return "nothing";
  if (typeof value === "function") return "fn";
  if (Array.isArray(value)) return value.map(view).join("");
  if (value && typeof value === "object" && "strings" in value && "values" in value) {
    const template = value as { strings: readonly string[]; values: readonly unknown[] };
    return template.strings.map((part, index) => binding(part, template.values[index])).join("");
  }
  return value === undefined || value === null ? "" : String(value);
}

/** One static part and the value Lit binds after it, as the page would hold them. */
function binding(part: string, value: unknown): string {
  const boolean = /\?([^\s=]+)=$/u.exec(part);
  if (boolean) return `${part.slice(0, boolean.index)}${value ? `${boolean[1]}=""` : ""}`;
  return part + view(value);
}

/** Every handler bound to a static part ending with `part`, such as `@valuechange=`, in drawing order. */
function bound(value: unknown, part: string, found: ((event: Event) => void)[] = []): ((event: Event) => void)[] {
  if (Array.isArray(value)) {
    for (const child of value) bound(child, part, found);
    return found;
  }
  if (typeof value !== "object" || value === null) return found;
  const template = value as { strings?: readonly string[]; values?: readonly unknown[] };
  if (template.strings && template.values) {
    template.strings.forEach((text, index) => {
      const handler = template.values?.[index];
      if (text.endsWith(part) && typeof handler === "function") found.push(handler as (event: Event) => void);
    });
    for (const child of template.values) bound(child, part, found);
  }
  return found;
}

/** The markup with the template's own line breaks collapsed, so an assertion reads like the tag it draws. */
function markup(value: unknown): string {
  return view(value).replace(/\s+/gu, " ");
}

/** A row as the caller hands one over: its id is what the library reports back. */
const row = (id: string, label: string, description: string): CommandRow => ({
  id,
  label,
  description,
  icon: html`<svg data-icon=${id} aria-hidden="true"></svg>`,
});
const ROWS: readonly CommandRow[] = [
  row("page:new-session", "New Session", "Start a new chat"),
  row("page:sessions", "Sessions", "Every chat"),
];
const VIEW: CommandPaletteView = {
  groups: [{ label: "Navigation", rows: ROWS }],
  activeIndex: 1,
  query: "ses",
};

/** The caller's callbacks, recorded: what each event or key asked it to do. */
function recorded() {
  const calls: string[] = [];
  const handlers: CommandHandlers = {
    onQuery: (query) => calls.push(`query:${query}`),
    onIndex: (index) => calls.push(`index:${index}`),
    onPress: (id) => calls.push(`press:${id}`),
    onRun: (id) => calls.push(`run:${id}`),
  };
  return { calls, handlers };
}

/** An event in the shape the library dispatches one: its value under `detail`. */
const change = (value: unknown): Event => new CustomEvent("change", { detail: { value, reason: "list-navigation", source: "keyboard" } });

test("below the floor the palette draws the listbox, the options and the combobox HUI has always drawn", () => {
  const { handlers } = recorded();
  const drawn = markup(commandBody("native", VIEW, handlers));
  // The field is the palette's own combobox, pointing at the listbox by the ids the palette has always used.
  assert.ok(drawn.includes(`<input autofocus id="command-palette-input" class="cmd-palette__input" role="combobox" aria-autocomplete="list" aria-controls="command-palette-listbox" aria-activedescendant=command-palette-option-1 aria-expanded="true" placeholder="Search or jump to…"`), drawn);
  // The box the caller's test id and max height sit on is the listbox itself, as it was.
  assert.ok(drawn.includes(`<div id="command-palette-listbox" class="cmd-palette__results" role="listbox" data-testid="command-palette-results">`), drawn);
  assert.ok(drawn.includes(`<div class="cmd-palette__group-label">Navigation</div>`), drawn);
  // Every row is an option, ids in drawing order, with the highlighted one marked in both places the page reads.
  assert.ok(drawn.includes(`<div id=command-palette-option-0 class="cmd-palette__item " role="option" aria-selected=false`), drawn);
  assert.ok(drawn.includes(`<div id=command-palette-option-1 class="cmd-palette__item cmd-palette__item--active" role="option" aria-selected=true`), drawn);
  assert.equal(drawn.includes("ui-command"), false, "the fallback is HUI's markup, with none of the library's parts");
});

test("a palette with no matches says No results in one row, on either path", () => {
  const { handlers } = recorded();
  const empty = { groups: [], activeIndex: 0, query: "no such thing anywhere" };
  const native = markup(commandBody("native", { ...empty, groups: [] }, handlers));
  assert.ok(native.includes(`<div class="cmd-palette__empty" role="status"><span class="nav-item__icon"`), native);
  assert.ok(native.includes("<span>No results</span>"), native);
  assert.equal(/role="option"/u.test(native), false, "an empty palette draws no option");

  const sdk = markup(commandBody("sdk", empty, handlers));
  // The empty row is the library's part, outside the listbox it must not be inside, and it is drawn on every render.
  assert.ok(sdk.includes(`<ui-command-empty class="cmd-palette__empty" data-hui-empty=""><span class="nav-item__icon"`), sdk);
  assert.ok(sdk.includes("<span>No results</span>"), sdk);
  assert.ok(sdk.includes(`</ui-command-empty> <ui-command-list></ui-command-list>`), sdk);
  assert.equal(sdk.includes("ui-command-group"), false, "an empty palette draws no group to be rows");
});

test("the empty row shows above the floor before the library binds, because HUI marks it itself", () => {
  const { handlers } = recorded();
  // The library writes `data-empty` on the part, but only once its own elements are registered — after the entry's
  // download. Until then the part must show whenever the palette has no rows, so the seam writes the marker the CSS
  // reads beside the library's, and writes it on every render.
  assert.ok(markup(commandBody("sdk", { groups: [], activeIndex: 0, query: "zzz" }, handlers)).includes("data-hui-empty=\"\""));
  assert.equal(markup(commandBody("sdk", VIEW, handlers)).includes("data-hui-empty"), false, "a palette with rows writes no marker, so the part stays hidden");
});

test("above the floor the palette draws the library's tree and writes none of the ARIA the library writes itself", () => {
  const { handlers } = recorded();
  const drawn = markup(commandBody("sdk", VIEW, handlers));
  // The field keeps the id the palette and the app have always named it by; the library writes its roles around it.
  assert.ok(drawn.includes(`<ui-command filter="false"`), drawn);
  assert.ok(drawn.includes(`<ui-command-input> <input autofocus id="command-palette-input" class="cmd-palette__input" placeholder="Search or jump to…"`), drawn);
  // The rows are the library's parts, in the caller's order, each carrying the id the library reports back.
  assert.ok(drawn.includes(`<ui-command-list><ui-command-group> <ui-command-group-label class="cmd-palette__group-label">Navigation</ui-command-group-label>`), drawn);
  assert.ok(drawn.includes(`<ui-command-item value=page:new-session class="cmd-palette__item "`), drawn);
  assert.ok(drawn.includes(`<ui-command-item value=page:sessions class="cmd-palette__item cmd-palette__item--active"`), drawn);
  // The box the test id and the max height sit on holds the empty row beside the list, where the library needs it.
  assert.ok(drawn.includes(`<div class="cmd-palette__results" data-testid="command-palette-results"> <ui-command-empty`), drawn);
  assert.ok(drawn.includes(`</ui-command-empty> <ui-command-list>`), drawn);
  // Nothing here writes the contract the library owns.
  for (const authored of ["role=", "aria-selected=", "aria-activedescendant=", "aria-controls=", "aria-label=", "command-palette-listbox", `id="command-palette-option`]) {
    assert.equal(drawn.includes(authored), false, `the library writes ${authored}, not HUI`);
  }
});

test("the highlighted row has one marker: HUI's class until the library's rows are live, then its own", () => {
  const { handlers } = recorded();
  // Before the entry lands the rows are HUI's markup, so the highlight is HUI's class, which the pinned sheet paints.
  assert.ok(markup(commandBody("sdk", VIEW, handlers)).includes(`<ui-command-item value=page:sessions class="cmd-palette__item cmd-palette__item--active"`));
  // Once the library's parts are registered it marks the row it highlights itself, so HUI writes no class that could
  // disagree with `data-highlighted` — and never writes that marker itself either.
  const owned = markup(commandBody("sdk", VIEW, handlers, true));
  assert.ok(owned.includes(`<ui-command-item value=page:sessions class="cmd-palette__item "`), owned);
  assert.equal(owned.includes("cmd-palette__item--active"), false, "the library's data-highlighted is the only marker once it owns the rows");
  assert.equal(owned.includes("data-highlighted"), false, "the marker is the library's to write");
  // Below the floor there is no library to mark anything, so the class stays for every render.
  assert.ok(markup(commandBody("native", VIEW, handlers, true)).includes(`class="cmd-palette__item cmd-palette__item--active"`));
});
test("an option reads as its label and then its description, with no aria-label of its own", () => {
  const { handlers } = recorded();
  const content = `<span class="nav-item__icon"><svg data-icon=page:sessions aria-hidden="true"></svg></span> <span>Sessions</span> <span class="cmd-palette__item-desc">Every chat</span>`;
  for (const mode of ["native", "sdk"] as const) {
    const drawn = markup(commandBody(mode, VIEW, handlers));
    assert.ok(drawn.includes(content), `${mode}: ${drawn}`);
    assert.equal(/aria-label=/u.test(drawn), false, `${mode}: the row's text is its name`);
  }
});

test("the library's valuechange names the row's place, and its query and action reach the caller", () => {
  const { calls, handlers } = recorded();
  const body = commandBody("sdk", VIEW, handlers);
  const [highlight] = bound(body, "@valuechange=");
  const [query] = bound(body, "@querychange=");
  const [action] = bound(body, "@action=");
  assert.ok(highlight && query && action, "the library's three events are heard on its root");

  highlight(change("page:sessions"));
  assert.deepEqual(calls, ["index:1"], "the second row is the second place in the flat list");
  calls.length = 0;
  highlight(change("page:gone"));
  highlight(change(null));
  assert.deepEqual(calls, [], "a row the palette no longer draws asks for nothing");

  query(change("usage"));
  action(change("page:new-session"));
  assert.deepEqual(calls, ["query:usage", "run:page:new-session"]);
});

test("one press chooses one row: HUI answers it until the library reports the run as action", () => {
  assert.equal(commandPressAnswers("page:sessions", false), "page:sessions", "before the library owns the rows, the press is HUI's");
  assert.equal(commandPressAnswers("page:sessions", true), undefined, "once it does, its own press reports `action`");
});

test("Escape closes the palette whether or not the library owns the keys", () => {
  const options: CommandKeyOptions = { ownsKeys: true, rows: ROWS, activeIndex: 1, nextIndex: () => 0 };
  assert.deepEqual(commandKey({ key: "Escape" }, options), { kind: "close" });
  assert.deepEqual(commandKey({ key: "Escape" }, { ...options, ownsKeys: false }), { kind: "close" });
  // The library's own keys are left to it: it moves the highlight and clears the search itself.
  assert.equal(commandKey({ key: "ArrowDown" }, options), undefined);
  assert.equal(commandKey({ key: "Enter" }, options), undefined);
});

test("until the library owns the keys, the arrows move the highlight through the caller's own wrap and Enter runs the row", () => {
  const seen: string[] = [];
  const options: CommandKeyOptions = {
    ownsKeys: false,
    rows: ROWS,
    activeIndex: 1,
    nextIndex: (current, length, key) => {
      seen.push(`${key}:${current}/${length}`);
      return key === "ArrowDown" ? 0 : length - 1;
    },
  };
  assert.deepEqual(commandKey({ key: "ArrowDown" }, options), { kind: "move", index: 0 });
  assert.deepEqual(commandKey({ key: "ArrowUp" }, options), { kind: "move", index: 1 });
  assert.deepEqual(seen, ["ArrowDown:1/2", "ArrowUp:1/2"], "the caller's arithmetic gets the clamped place and the row count");
  assert.deepEqual(commandKey({ key: "Enter" }, options), { kind: "press", id: "page:sessions" });
  // A page of rows too long for the highlight's index: the last row is what Enter runs, never an index past the end.
  const stale: CommandKeyOptions = { ...options, activeIndex: 9 };
  assert.deepEqual(commandKey({ key: "Enter" }, stale), { kind: "press", id: "page:sessions" });
  assert.deepEqual(commandKey({ key: "Enter" }, { ...options, rows: [] }), { kind: "press", id: undefined }, "an empty palette runs nothing");
  assert.equal(commandKey({ key: "k" }, options), undefined, "every other key is the field's");
});

test("a row's place is read from its id, and a place past the rows is the last row", () => {
  assert.equal(commandIndexById(ROWS, "page:sessions"), 1);
  assert.equal(commandIndexById(ROWS, "page:gone"), -1, "a row the palette no longer draws");
  assert.equal(commandIndexById(ROWS, null), -1);
  assert.equal(commandActiveIndex(9, 2), 1);
  assert.equal(commandActiveIndex(0, 0), 0);
  assert.equal(commandRowAt(ROWS, 0)?.label, "New Session");
  assert.equal(commandRowAt([], 0), undefined);
});

/** A download a test holds open, so the palette can be read before and after the entry lands. */
function pendingDownload() {
  let settle: (value: unknown) => void = () => {};
  let fail: (reason: unknown) => void = () => {};
  let calls = 0;
  const download = () => {
    calls += 1;
    return new Promise<unknown>((resolve, reject) => {
      settle = resolve;
      fail = reject;
    });
  };
  return { download, landing: () => settle("registered"), failing: () => fail(new Error("offline")), calls: () => calls };
}

test("a browser below the floor draws the fallback and downloads nothing, however often it is asked", () => {
  const refresh: number[] = [];
  const transport = new CommandTransport({ aboveFloor: () => false, download: () => { throw new Error("downloaded below the floor"); }, refresh: () => refresh.push(1) });
  transport.shown();
  transport.shown();
  assert.equal(transport.mode, "native");
  assert.equal(transport.loaded, false);
  assert.equal(transport.ownsKeys, false);
  assert.deepEqual(refresh, [], "there is nothing to redraw for a path that never changes");
});

test("above the floor a palette on screen downloads the entry once, and its keys are HUI's until the entry lands", async () => {
  const refresh: number[] = [];
  const entry = pendingDownload();
  const transport = new CommandTransport({ aboveFloor: () => true, download: entry.download, registered: () => true, refresh: () => refresh.push(1) });
  assert.equal(transport.mode, "sdk", "the library's tree is drawn from the first render, inert until the entry lands");
  assert.equal(transport.loaded, false);
  assert.equal(transport.ownsKeys, false, "an unregistered tree answers no key, so the palette answers them itself");

  transport.shown();
  transport.shown();
  assert.equal(entry.calls(), 1, "a second render of the same palette asks once");
  assert.deepEqual(refresh, [], "nothing is redrawn before the entry lands");

  entry.landing();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(transport.loaded, true);
  assert.equal(transport.ownsKeys, true, "the library's tree is live, so its own keys take over");
  assert.deepEqual(refresh, [1], "the element is drawn once more, with the registered tree");
});

test("the keys are the library's only once its parts are registered, which the download is measured against", async () => {
  const entry = pendingDownload();
  let registered = false;
  const transport = new CommandTransport({ aboveFloor: () => true, download: entry.download, registered: () => registered, refresh: () => undefined });
  transport.shown();
  entry.landing();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(transport.loaded, true, "the entry's download resolved");
  assert.equal(transport.ownsKeys, false, "a download that landed with no parts on the page leaves the keys with HUI, so one press chooses one row");
  registered = true;
  assert.equal(transport.ownsKeys, true, "the library's parts are registered, so its own keys take over");
});

test("the field is handed the query once, on the render whose library owns it", async () => {
  // The library draws the field from its own store, which starts at the empty query, so the render that hands it the
  // field is the one that tells it what the operator typed while the entry downloaded — and no later render writes it.
  const entry = pendingDownload();
  let registered = false;
  const transport = new CommandTransport({ aboveFloor: () => true, download: entry.download, registered: () => registered, refresh: () => undefined });
  transport.shown();
  assert.equal(transport.takeHandover(), false, "the entry has not landed: the field on the page is HUI's own");
  entry.landing();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(transport.takeHandover(), false, "a download whose parts never registered owns no field to hand over");
  registered = true;
  assert.equal(transport.takeHandover(), true, "the first render the library owns the field writes the query");
  assert.equal(transport.takeHandover(), false, "and no render after it writes again, so typing stays the field's and the library's");
});

test("a palette below the floor, or one whose entry never landed, hands no field over", async () => {
  const belowFloor = new CommandTransport({ aboveFloor: () => false, download: () => { throw new Error("downloaded below the floor"); }, refresh: () => undefined });
  belowFloor.shown();
  assert.equal(belowFloor.takeHandover(), false, "the fallback field is HUI's, and HUI writes its value on every render");

  const entry = pendingDownload();
  const failed = new CommandTransport({ aboveFloor: () => true, download: entry.download, registered: () => true, refresh: () => undefined });
  failed.shown();
  entry.failing();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(failed.mode, "native", "the markup that replaced the library's is HUI's");
  assert.equal(failed.takeHandover(), false);
});

test("the handover writes HUI's query only when the library's store does not already hold it", () => {
  // The store arrives empty, so the text typed before the entry landed has to be told to it; the palette nobody typed
  // into, and every warm palette whose library was on the page before the palette opened, needs no write at all.
  assert.equal(commandHandoverQuery("zzzznothing", ""), "zzzznothing");
  assert.equal(commandHandoverQuery("sess", undefined), "sess", "a library with no query to read does not already hold the text");
  assert.equal(commandHandoverQuery("sess", "sess"), undefined, "a library that already holds it is left alone");
  assert.equal(commandHandoverQuery("", ""), undefined, "nobody typed, so the field and the library already agree");
});

test("a palette that leaves the page and comes back asks for the entry again", async () => {
  const refresh: number[] = [];
  const entry = pendingDownload();
  const transport = new CommandTransport({ aboveFloor: () => true, download: entry.download, registered: () => true, refresh: () => refresh.push(1) });
  // The first connect comes through the same call: a palette on screen wants its entry.
  transport.reconnect();
  assert.equal(entry.calls(), 1);
  transport.discard();
  entry.landing();
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual(refresh, [], "the download reported while the palette was away");

  transport.reconnect();
  assert.equal(entry.calls(), 2, "a re-parented palette is live again and loads the entry it gave up on");
  entry.landing();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(transport.ownsKeys, true, "the entry that landed while it was on the page is the palette's");
  assert.deepEqual(refresh, [1], "and the palette is drawn once more with the registered tree");
});

test("a download that never lands leaves the palette on HUI's own markup", async () => {
  const refresh: number[] = [];
  const entry = pendingDownload();
  const transport = new CommandTransport({ aboveFloor: () => true, download: entry.download, refresh: () => refresh.push(1) });
  transport.shown();
  entry.failing();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(transport.mode, "native", "an operator still gets the palette, drawn by HUI");
  assert.equal(transport.loaded, false);
  assert.equal(transport.ownsKeys, false);
  assert.deepEqual(refresh, [1]);
});

test("a palette discarded before its entry lands draws nothing when the download reports", async () => {
  const refresh: number[] = [];
  const entry = pendingDownload();
  const transport = new CommandTransport({ aboveFloor: () => true, download: entry.download, refresh: () => refresh.push(1) });
  transport.shown();
  transport.discard();
  entry.landing();
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual(refresh, [], "a palette that left the page is nobody's to redraw");
  assert.equal(transport.ownsKeys, false);
});

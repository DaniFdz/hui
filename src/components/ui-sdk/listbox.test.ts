/**
 * The composer menus' listbox seam in Node: which groups one list draws and in what order, what each option carries —
 * its id, its selected and highlighted state, its icon, description and title — and what one press means.
 *
 * Lit loads without a DOM tree here, so a template is read as the markup it draws and a handler is taken out of it and
 * called with a fake event. Where the focus really is, and whether `aria-activedescendant` names the drawn option, is a
 * browser proof: what this file can prove is that the seam draws no tab stop and asks for no focus at all.
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { html, nothing, type TemplateResult } from "lit";
import { test } from "vitest";

import { listboxOptionId, renderListbox, type ListboxGroup, type ListboxProps } from "./listbox.ts";

const MENU = "composer-slash-commands";

/** A rendered template as the page receives it, with `nothing` written as its own name so a removed attribute is provable. */
function view(value: unknown): string {
  if (value === nothing) return "nothing";
  if (typeof value === "function") return "fn";
  if (Array.isArray(value)) return value.map(view).join("");
  if (value && typeof value === "object" && "strings" in value && "values" in value) {
    const template = value as { strings: readonly string[]; values: unknown[] };
    return template.strings.map((part, index) => part + view(template.values[index])).join("");
  }
  return value === undefined || value === null ? "" : String(value);
}

/** The same markup on one line, so an assertion reads like the tag it draws. */
function flat(value: unknown): string {
  return view(value).replace(/\s+/gu, " ");
}

/** Every value bound to a static part ending with `part`, such as `@click=` or `@pointerdown=`, in drawing order. */
function bound(value: unknown, part: string, found: unknown[] = []): unknown[] {
  if (Array.isArray(value)) {
    for (const child of value) bound(child, part, found);
    return found;
  }
  if (typeof value !== "object" || value === null) return found;
  const template = value as { strings?: readonly string[]; values?: readonly unknown[] };
  if (template.strings && template.values) {
    template.strings.forEach((text, index) => {
      if (text.endsWith(part)) found.push(template.values?.[index]);
    });
    for (const child of template.values) bound(child, part, found);
  }
  return found;
}

/** The handlers bound to `part`, which is how the drawn press and its prevention are proven. */
function handlers(value: unknown, part: string): ((event: unknown) => void)[] {
  return bound(value, part).filter((entry): entry is (event: unknown) => void => typeof entry === "function");
}

/** A ranked list the way the slash menu builds one: ids from the listbox's own helper, one running rank across groups. */
function ranked(groups: readonly { label?: string; names: readonly string[]; status?: TemplateResult }[]): ListboxGroup<string>[] {
  let index = 0;
  return groups.map((group) => ({
    label: group.label,
    status: group.status,
    options: group.names.map((name) => ({ id: listboxOptionId(MENU, index++), label: name, description: `${name} does a thing`, value: name })),
  }));
}

function props(overrides: Partial<ListboxProps<string>> = {}): ListboxProps<string> {
  return {
    id: MENU,
    label: "Commands and paths",
    groups: ranked([{ label: "Skills", names: ["$bro", "$datadog-browser"] }, { label: "Plugin actions", names: ["$view-pr"] }]),
    activeId: listboxOptionId(MENU, 0),
    onPick: () => {},
    ...overrides,
  };
}

const list = (overrides: Partial<ListboxProps<string>> = {}): string => flat(renderListbox(props(overrides)));

test("one listbox names its options, and every group keeps the caller's label and order", () => {
  const drawn = list();
  assert.match(drawn, /<div id=composer-slash-commands role="listbox" aria-label=Commands and paths aria-busy=false>/u);
  assert.deepEqual([...drawn.matchAll(/role="group" aria-label=([^>]+)>/gu)].map((match) => match[1]), ["Skills", "Plugin actions"]);
  assert.deepEqual([...drawn.matchAll(/slash-menu-group__label" aria-hidden="true">([^<]+)</gu)].map((match) => match[1]), ["Skills", "Plugin actions"]);
  assert.deepEqual(
    [...drawn.matchAll(/slash-menu-name">([^<]+)</gu)].map((match) => match[1]),
    ["$bro", "$datadog-browser", "$view-pr"],
    "the options stay in the order the caller ranked them, group by group",
  );
  assert.ok(drawn.indexOf(">Skills<") < drawn.indexOf("id=composer-slash-commands-1"), "a label comes before the options it names");
  assert.ok(drawn.indexOf("id=composer-slash-commands-1") < drawn.indexOf(">Plugin actions<"), "and after the group before it");
});

test("the listbox carries the caller's label and its busy state, which both menus read from their own loads", () => {
  assert.match(list({ label: "Bots and local paths", busy: true }), /role="listbox" aria-label=Bots and local paths aria-busy=true>/u);
  assert.match(list({ busy: false }), /aria-busy=false>/u, "a list with nothing loading says so");
  assert.match(list({ label: "Local paths" }), /aria-busy=false>/u, "and so does one whose caller names no busy state at all");
});

test("a group with no label draws its options straight into the listbox: the `@` menu's own markup, with no wrapper", () => {
  const drawn = list({ groups: ranked([{ names: ["@dani", "src/app.ts"] }]) });
  assert.doesNotMatch(drawn, /role="group"/u, "no group wrapper is invented for the unlabelled list");
  assert.doesNotMatch(drawn, /slash-menu-group__label/u, "and no label is drawn for it");
  assert.match(drawn, /role="listbox"[^>]*> <button type="button" role="option"/u, "the first option is the listbox's own child");
  assert.deepEqual([...drawn.matchAll(/slash-menu-name">([^<]+)</gu)].map((match) => match[1]), ["@dani", "src/app.ts"]);
});

test("each option's id is the one its caller composes for aria-activedescendant", () => {
  assert.equal(listboxOptionId(MENU, 3), "composer-slash-commands-3");
  assert.deepEqual(
    [...list().matchAll(/id=(composer-slash-commands-\d+)(?=[\s>])/gu)].map((match) => match[1]),
    [0, 1, 2].map((index) => listboxOptionId(MENU, index)),
    "the drawn ids are the ranked indexes, the path group carrying on where the commands stopped",
  );
  assert.deepEqual(
    [...list({ groups: [{ label: "Skills", options: [{ id: listboxOptionId(MENU, 0), label: "$bro", value: "bro" }] }] }).matchAll(/id=(composer-slash-commands-\d+)(?=[\s>])/gu)].map((match) => match[1]),
    [listboxOptionId(MENU, 0)],
    "a single-option list draws exactly the one id it ranked, never a suffixed or second one",
  );
});

test("the option the caller's keyboard state names is the only one selected, highlighted and active", () => {
  const drawn = list({ activeId: listboxOptionId(MENU, 1) });
  assert.deepEqual([...drawn.matchAll(/aria-selected=(true|false)/gu)].map((match) => match[1]), ["false", "true", "false"]);
  assert.deepEqual([...drawn.matchAll(/data-highlighted=(true|nothing)/gu)].map((match) => match[1]), ["nothing", "true", "nothing"]);
  assert.equal([...drawn.matchAll(/slash-menu-item slash-menu-item--active"/gu)].length, 1, "one row carries the class the stylesheet paints");
  assert.match(drawn, /aria-selected=true class="slash-menu-item slash-menu-item--active"/u, "and it is the selected one");
  // The active id, the selected state and the highlight are one row: a list that marked one row selected and highlighted
  // another would leave the field's `aria-activedescendant` pointing at neither of the two it paints.
  const activeRow = drawn.split("<button").slice(1).find((row) => row.includes(`id=${listboxOptionId(MENU, 1)} `));
  assert.ok(activeRow, "the row the caller's active id names is drawn");
  assert.match(activeRow!, /aria-selected=true/u, "and that same row is the one ARIA reports as selected");
  assert.match(activeRow!, /data-highlighted=true/u, "which is also the row the highlight paints");
});

test("no option is a tab stop, and the seam neither focuses nor answers a key of its own", async () => {
  const drawn = list();
  assert.equal([...drawn.matchAll(/tabindex="-1"/gu)].length, 3, "every option is reachable from the composer's field only");
  assert.doesNotMatch(drawn, /tabindex=(?:"0"|0)/u, "the list holds no tab stop to enter");
  const source = await readFile(new URL("./listbox.ts", import.meta.url), "utf8");
  assert.doesNotMatch(source, /\.focus\(\)|@key(?:down|up|press)|addEventListener/u, "the seam asks for no focus and no keys");
});

test("a pointer press keeps the composer's field focused, and a press picks the value it carries", () => {
  const picked: string[] = [];
  const drawn = renderListbox(props({ onPick: (value) => picked.push(value) }));
  const downs = handlers(drawn, "@pointerdown=");
  const clicks = handlers(drawn, "@click=");
  assert.equal(downs.length, 3, "one press handler per option");
  assert.equal(clicks.length, 3);
  let prevented = 0;
  for (const down of downs) down({ preventDefault: () => { prevented += 1; } });
  assert.equal(prevented, 3, "every press is default-prevented, so the browser does not move the focus");
  assert.deepEqual(picked, [], "a press alone chooses nothing");
  clicks[2]!({});
  assert.deepEqual(picked, ["$view-pr"], "and the press reports the value that option carries");
});

test("an option the caller disabled is not picked, and says it is disabled", () => {
  const picked: string[] = [];
  const drawn = renderListbox(props({
    groups: [{ options: [{ id: listboxOptionId(MENU, 0), label: "$bro", value: "bro", disabled: true }, { id: listboxOptionId(MENU, 1), label: "$view-pr", value: "view-pr" }] }],
    onPick: (value) => picked.push(value),
  }));
  const clicks = handlers(drawn, "@click=");
  clicks[0]!({});
  assert.deepEqual(picked, [], "a disabled option reports nothing");
  clicks[1]!({});
  assert.deepEqual(picked, ["view-pr"], "its neighbour still does");
  const [disabled, enabled] = flat(drawn).split("<button").slice(1);
  assert.match(disabled!, /aria-disabled=true/u);
  assert.match(disabled!, / disabled=true/u, "and the button itself carries the attribute");
  assert.match(enabled!, /aria-disabled=nothing/u, "the option beside it says neither");
  assert.match(enabled!, / disabled=nothing/u);
});

test("an option draws its icon and description only when it has them, and its title only when the caller sets one", () => {
  const drawn = flat(renderListbox(props({
    groups: [{
      label: "Files and folders",
      options: [
        { id: listboxOptionId(MENU, 0), label: "@dani", description: "Dani · Builder", icon: html`<svg></svg>`, iconClass: "mention-menu__face", title: "Dani", value: "@dani" },
        { id: listboxOptionId(MENU, 1), label: "src/app.ts", value: "src/app.ts" },
      ],
    }],
  })));
  const [, withIcon, plain] = drawn.split("<button");
  assert.match(withIcon!, /<span class=mention-menu__face aria-hidden="true"><svg><\/svg><\/span>/u, "the caller's own icon class, inside the icon span");
  assert.match(withIcon!, /<span class="slash-menu-desc">Dani · Builder<\/span>/u);
  assert.match(withIcon!, /title=Dani/u);
  assert.doesNotMatch(plain!, /slash-menu-icon|slash-menu-desc/u, "an option with no icon or description draws neither span");
  assert.match(plain!, /title=nothing/u, "and no title is invented for it");
  const defaultIcon = flat(renderListbox(props({
    groups: [{ options: [{ id: listboxOptionId(MENU, 0), label: "src", icon: html`<svg></svg>`, value: "src" }] }],
  })));
  assert.match(defaultIcon, /<span class=slash-menu-icon aria-hidden="true">/u, "the default icon class is the one both surfaces already share");
});

test("a group's status rows draw after its label and before its options, where the path rows have always sat", () => {
  const status = html`<div class="slash-menu__status" role="status">Loading local paths…</div>`;
  const drawn = list({ groups: ranked([{ label: "Files and folders", names: ["src/app.ts"], status }]) });
  const label = drawn.indexOf(">Files and folders<");
  const loading = drawn.indexOf("Loading local paths…");
  const option = drawn.indexOf("<button");
  assert.ok(label >= 0 && label < loading, "the group is named first");
  assert.ok(loading < option, "its status fills the list until the options are there");
});

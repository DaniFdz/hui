import assert from "node:assert/strict";
import { test } from "vitest";
import { rowSelector, sessionMenuAction, sessionMenuShortcuts } from "./menu-shortcuts.ts";

const key = (value: string) => ({ key: value, ctrlKey: false, metaKey: false, altKey: false, repeat: false, isComposing: false });

test("displayed session menu mnemonics map to actions, in either case", () => {
  for (const [letter, action] of [["p", "pin"], ["r", "rename"], ["u", "unread"], ["a", "archive"], ["d", "delete"]]) {
    assert.equal(sessionMenuAction(key(letter!)), action);
    assert.equal(sessionMenuAction(key(letter!.toUpperCase())), action);
  }
  for (const value of ["ArrowDown", "Enter", "Tab", "Escape", "x"]) assert.equal(sessionMenuAction(key(value)), undefined);
});

test("modified, composing and repeated keys do not activate menu actions", () => {
  for (const flag of ["ctrlKey", "metaKey", "altKey", "repeat", "isComposing"]) {
    assert.equal(sessionMenuAction({ ...key("a"), [flag]: true }), undefined);
  }
});

/** A row of a live panel, as the finder reads one: the tag its path draws, its value, and where it sits. */
function row(tag: "wa-dropdown-item" | "ui-menu-item", options: { slot?: string; submenu?: boolean; disabled?: boolean } = {}) {
  const clicks: string[] = [];
  const item = {
    localName: tag,
    disabled: options.disabled,
    getAttribute: (name: string) => (name === "slot" ? options.slot ?? null : null),
    closest: (selector: string) => (options.submenu && selector === "ui-menu-sub-content" ? {} : null),
    click: () => clicks.push(tag),
  };
  return { item, clicks };
}

/**
 * A menu as the shortcuts read one: its `open` state and the rows its live panel holds, whichever path drew them. The
 * finder asks for both paths' items in one selector, so the rows are answered from `value` alone.
 */
function menu(options: { open?: boolean; path?: unknown[]; rows?: ReturnType<typeof row>[]; value?: string } = {}) {
  let prevented = 0;
  let stopped = 0;
  const asked: string[] = [];
  const dropdown = {
    open: options.open ?? true,
    querySelectorAll: (selector: string) => {
      asked.push(selector);
      return (options.rows ?? []).map((held) => held.item).filter((item) => selector.includes(`${item.localName}`));
    },
  };
  return {
    dropdown,
    asked,
    send: (type: string) => sessionMenuShortcuts.handleEvent({ type, currentTarget: dropdown } as unknown as Event),
    press: () => sessionMenuShortcuts.handleEvent({
      ...key("a"),
      type: "keydown",
      currentTarget: dropdown,
      composedPath: () => options.path ?? [],
      preventDefault: () => prevented++,
      stopImmediatePropagation: () => stopped++,
    } as unknown as KeyboardEvent),
    result: (rows: ReturnType<typeof row>[]) => ({ clicks: rows.flatMap((held) => held.clicks), prevented, stopped }),
  };
}

test("the capture handler activates the item once and prevents typeahead, below the floor", () => {
  const archive = row("wa-dropdown-item");
  const opened = menu({ rows: [archive] });
  assert.equal(sessionMenuShortcuts.capture, true);
  opened.send("wa-after-show");
  opened.press();
  assert.deepEqual(opened.result([archive]), { clicks: ["wa-dropdown-item"], prevented: 1, stopped: 1 });
});

test("the same key runs the library's row above the floor, through the one selector both paths answer", () => {
  const archive = row("ui-menu-item");
  const opened = menu({ rows: [archive] });
  opened.send("wa-after-show");
  opened.press();
  assert.deepEqual(opened.result([archive]), { clicks: ["ui-menu-item"], prevented: 1, stopped: 1 });
  assert.deepEqual(opened.asked, [rowSelector("archive")], "one query names both paths' items");
  assert.match(rowSelector("archive"), /wa-dropdown-item\[value="archive"\]/u);
  assert.match(rowSelector("archive"), /ui-menu-item\[value="archive"\]/u);
});

test("a row of a submenu is that panel's own, so the mnemonic runs the menu's row instead", () => {
  for (const nested of [row("wa-dropdown-item", { slot: "submenu" }), row("ui-menu-item", { submenu: true })]) {
    const root = row(nested.item.localName as "wa-dropdown-item" | "ui-menu-item");
    const opened = menu({ rows: [nested, root] });
    opened.send("wa-after-show");
    opened.press();
    assert.deepEqual(opened.result([nested, root]), { clicks: [root.item.localName], prevented: 1, stopped: 1 });
  }
});

test("a key pressed while the menu opens runs its item once the menu is open, and not after it closed", () => {
  const opening = row("wa-dropdown-item");
  const menuOpening = menu({ rows: [opening] });
  menuOpening.press();
  assert.deepEqual(menuOpening.result([opening]), { clicks: [], prevented: 1, stopped: 1 });
  menuOpening.send("wa-after-show");
  assert.deepEqual(menuOpening.result([opening]), { clicks: ["wa-dropdown-item"], prevented: 1, stopped: 1 });

  const reopened = row("wa-dropdown-item");
  const reopenedWhileClosing = menu({ rows: [reopened] });
  reopenedWhileClosing.send("wa-hide");
  reopenedWhileClosing.press();
  reopenedWhileClosing.send("wa-after-hide");
  assert.equal(reopenedWhileClosing.result([reopened]).clicks.length, 1);

  const closed = row("wa-dropdown-item");
  const closedFirst = menu({ rows: [closed] });
  closedFirst.press();
  closedFirst.send("wa-hide");
  closedFirst.send("wa-after-show");
  assert.equal(closedFirst.result([closed]).clicks.length, 0);

  for (const type of ["wa-after-show", "wa-after-hide"]) {
    const after = row("wa-dropdown-item");
    const shownAfterClosing = menu({ open: false, rows: [after] });
    shownAfterClosing.send(type);
    shownAfterClosing.dropdown.open = true;
    shownAfterClosing.press();
    assert.equal(shownAfterClosing.result([after]).clicks.length, 0, type);
  }
});

test("closed menus, disabled actions, text entry and submenus keep their native keys", () => {
  const archive = row("wa-dropdown-item");
  const disabled = row("wa-dropdown-item", { disabled: true });
  for (const options of [
    { open: false, rows: [archive] },
    { rows: [disabled] },
    { rows: [archive], path: [{ localName: "input" }] },
    { rows: [archive], path: [{ isContentEditable: true }] },
    { rows: [archive], path: [{ getAttribute: (name: string) => name === "slot" ? "submenu" : null }] },
    { rows: [archive], path: [{ localName: "ui-menu-sub-trigger" }, { localName: "ui-menu-sub" }] },
    { rows: [archive], path: [{ localName: "ui-menu-sub-content" }] },
  ]) {
    const fixture = menu(options);
    fixture.send("wa-after-show");
    fixture.press();
    assert.deepEqual(fixture.result([archive, disabled]), { clicks: [], prevented: 0, stopped: 0 });
  }
});

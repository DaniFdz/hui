import assert from "node:assert/strict";
import { test } from "vitest";
import { closeDropdownOnEscape, hasOpenWebAwesomePopup, keepReopenedSubmenuVisible, returnFocusFromClosedMenu } from "./web-awesome.ts";

test("an open shadow popup owns dismissal before the enclosing view", () => {
  // The select and the dropdown HUI draws itself, the two menus the overlay seam draws (components/ui-sdk/menu.ts), and
  // the two popovers the Run status seam draws (views/chat/run-status.ts).
  for (const localName of ["wa-select", "wa-dropdown", "hui-menu", "ui-menu", "wa-popover", "ui-popover"]) {
    const event = { composedPath: () => [{ localName: "input" }, { localName, open: true }, {}] } as unknown as Event;
    assert.equal(hasOpenWebAwesomePopup(event), true);
  }
});

test("a closed overlay menu leaves the press to the page, like a closed dropdown", () => {
  for (const localName of ["hui-menu", "ui-menu"]) {
    const event = { composedPath: () => [{ localName, open: false }, {}] } as unknown as Event;
    assert.equal(hasOpenWebAwesomePopup(event), false, localName);
  }
});

test("closed controls and unrelated open elements do not claim Escape", () => {
  const event = { composedPath: () => [{ localName: "wa-select", open: false }, { localName: "details", open: true }, {}] } as unknown as Event;
  assert.equal(hasOpenWebAwesomePopup(event), false);
});

/** The page the popover check reads: whether a native dialog is open, and the popovers it can see. */
function fakeScope(scope: { dialog?: boolean; popovers?: readonly { open?: boolean }[] }): Document {
  return {
    querySelector: (selector: string) => (selector === "dialog[open]" && scope.dialog ? {} : null),
    querySelectorAll: (selector: string) => (selector === "wa-popover,ui-popover" ? scope.popovers ?? [] : []),
  } as unknown as Document;
}

/** A press from the composer, so no Web Awesome control is in its path. */
function composerPress(): Event {
  return { composedPath: () => [{ localName: "textarea" }, {}] } as unknown as Event;
}

test("an open popover owns the press its dialog gave back to the composer", () => {
  const scope = fakeScope({ popovers: [{ open: true }] });
  assert.equal(hasOpenWebAwesomePopup(composerPress(), scope), true);
});

test("a closed popover leaves the press to the page", () => {
  const scope = fakeScope({ popovers: [{ open: false }] });
  assert.equal(hasOpenWebAwesomePopup(composerPress(), scope), false);
});

test("a native dialog above the popover closes first and keeps the press", () => {
  const scope = fakeScope({ dialog: true, popovers: [{ open: true }] });
  assert.equal(hasOpenWebAwesomePopup(composerPress(), scope), false);
});

function escapeEvent(key: string, open: boolean) {
  const calls: string[] = [];
  const popup = {
    open,
    querySelector: () => ({ focus: () => calls.push("focus trigger") }),
  };
  const event = {
    key, currentTarget: popup,
    preventDefault: () => calls.push("prevent default"),
    stopPropagation: () => calls.push("stop propagation"),
  } as unknown as KeyboardEvent;
  return { event, popup, calls };
}

test("Escape closes only the inner popup and returns focus before an enclosing Settings/drawer handler", () => {
  const { event, popup, calls } = escapeEvent("Escape", true);
  closeDropdownOnEscape(event);
  assert.equal(popup.open, false);
  assert.deepEqual(calls, ["prevent default", "stop propagation", "focus trigger"]);
});

test("Escape closes an overlay menu through the same open property, and returns focus to the trigger the view drew", () => {
  const { event, calls } = escapeEvent("Escape", true);
  closeDropdownOnEscape(event);
  assert.deepEqual(calls, ["prevent default", "stop propagation", "focus trigger"], "the seam's host takes the write and holds the trigger");
});

test("Escape from an already-closed popup can reach the enclosing surface", () => {
  const { event, popup, calls } = escapeEvent("Escape", false);
  closeDropdownOnEscape(event);
  assert.equal(popup.open, false);
  assert.deepEqual(calls, []);
});

test("a dropdown that finishes opening after it closed hands focus back to its trigger, and open menus and other popups are left alone", () => {
  for (const [localName, open, expected] of [["wa-dropdown", false, ["focus trigger"]], ["wa-dropdown", true, []], ["wa-select", false, []], ["hui-menu", false, ["focus trigger"]], ["hui-menu", true, []]] as const) {
    const calls: string[] = [];
    const shown = { localName, open, querySelector: () => ({ focus: () => calls.push("focus trigger") }) };
    returnFocusFromClosedMenu({ composedPath: () => [shown, {}] } as unknown as Event);
    assert.deepEqual(calls, expected, `${localName}, open: ${open}`);
  }
});

test("Tab and arrow keys stay owned by Web Awesome", () => {
  for (const key of ["Tab", "ArrowUp", "ArrowDown", "Home", "End", "Enter"]) {
    const { event, popup, calls } = escapeEvent(key, true);
    closeDropdownOnEscape(event);
    assert.equal(popup.open, true);
    assert.deepEqual(calls, []);
  }
});

function submenuItem(options: { open: boolean; menu?: boolean; attached?: boolean }) {
  const calls: string[] = [];
  const submenu = {
    hidden: false,
    isConnected: options.attached ?? true,
    showPopover: () => calls.push("show popover"),
    setAttribute: (name: string, value: string) => calls.push(`${name}=${value}`),
  };
  const item = {
    submenuOpen: options.open,
    submenuElement: submenu,
    closest: () => ({ open: options.menu ?? true }),
    // Web Awesome marks the submenu closed at the call, then hides it once its close animation ends.
    closeSubmenu: async () => {
      calls.push("close");
      item.submenuOpen = false;
      await Promise.resolve();
      submenu.hidden = true;
      calls.push("hide");
    },
  };
  keepReopenedSubmenuVisible(item);
  return { item, submenu, calls };
}

test("a submenu that reopened during its close animation is shown again instead of staying hidden", async () => {
  const { item, submenu, calls } = submenuItem({ open: true });
  const closing = item.closeSubmenu();
  item.submenuOpen = true;
  await closing;
  assert.equal(submenu.hidden, false);
  assert.deepEqual(calls, ["close", "hide", "show popover", "data-visible="]);
});

test("a submenu that stayed closed, whose menu closed, or that left the page stays hidden", async () => {
  for (const [label, options] of [["still closed", { open: false }], ["menu closed", { open: true, menu: false }], ["detached", { open: true, attached: false }]] as const) {
    const { item, submenu, calls } = submenuItem(options);
    const closing = item.closeSubmenu();
    item.submenuOpen = options.open;
    await closing;
    assert.equal(submenu.hidden, true, label);
    assert.deepEqual(calls, ["close", "hide"], label);
  }
});

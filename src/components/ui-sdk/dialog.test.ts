/**
 * `<hui-dialog>` in Node: the box each path draws, and what one gesture is worth.
 *
 * The library never loads here — Node is below the Popover API floor, and a test that stands the SDK path up replaces the
 * two things this module asks the library for: the floor check and the entry's download. Everything else is the module's
 * own code, driven through the transport and the two DOM helpers the element hands its boxes to, so no test imports the
 * library.
 *
 * The boxes are the least the module reads: an `open` state that counts its writes, a content element that keeps the
 * `finalFocus` it was handed, and a native `<dialog>` that counts `showModal()` and `close()`. That is enough to prove what
 * HUI decides rather than what the library draws: nothing is downloaded before a dialog opens, focus returns to the
 * element that held it when the dialog opened, an outside press never closes one, Escape closes once and reaches the
 * component's own `cancel`, and a second close — a component's `#close()` after Escape, or a press after the library
 * closed — closes nothing.
 */
import assert from "node:assert/strict";
import { nothing } from "lit";
import { test } from "vitest";

import {
  adoptChildren,
  DialogTransport,
  dialogBox,
  releaseChildren,
  type DialogBoxOptions,
  type DialogTransportOptions,
  type UiSdkDialogBox,
} from "./dialog.ts";

/**
 * A rendered template as a page reads it. Values print the way an attribute or a text node would hold them, a handler
 * prints as `fn`, and `nothing` prints as its own name: Lit removes the attribute it is bound to, which is a statement a
 * test can make and an empty string cannot.
 */
function view(value: unknown): string {
  if (value === nothing) return "nothing";
  if (typeof value === "function") return "fn";
  if (typeof value === "string") return JSON.stringify(value);
  if (Array.isArray(value)) return value.map(view).join("");
  if (value && typeof value === "object" && "strings" in value && "values" in value) {
    const template = value as { strings: readonly string[]; values: unknown[] };
    return template.strings.map((part, index) => part + view(template.values[index])).join("");
  }
  return value === undefined || value === null ? "" : String(value);
}

const BOX: DialogBoxOptions = {
  className: "hui-modal-dialog jira-create-dialog",
  labelledBy: "jira-create-title",
  dismissible: true,
  onCancel: () => {},
  onClose: () => {},
  onOpenChange: () => {},
};

/** One box's markup with the template's own line breaks collapsed, so an assertion reads like the tag it draws. */
function markup(mode: "native" | "sdk", overrides: Partial<DialogBoxOptions> = {}): string {
  return view(dialogBox(mode, { ...BOX, ...overrides })).replace(/\s+/gu, " ");
}

/** A node as the two helpers read one: its type, its children, and whether it holds another node. */
class FakeNode {
  readonly nodeType: number;
  readonly childNodes: FakeNode[] = [];
  parent?: FakeNode;

  constructor(nodeType = 1) {
    this.nodeType = nodeType;
  }

  appendChild(node: FakeNode): FakeNode {
    const siblings = node.parent?.childNodes;
    if (siblings) siblings.splice(siblings.indexOf(node), 1);
    node.parent = this;
    this.childNodes.push(node);
    return node;
  }

  contains(node: FakeNode): boolean {
    return node === this || this.childNodes.some((child) => child.contains(node));
  }
}

/** These stand-ins carry exactly the parts the two helpers read, and nothing else of a DOM node. */
const node = (fake: FakeNode): Node => fake as unknown as Node;

/** `<hui-dialog>` as the transport drives it: where `cancel` is dispatched, and what held focus before opening. */
function fakeHost(active?: FakeNode) {
  const cancels: Event[] = [];
  const document = { activeElement: active as unknown };
  const target = Object.assign(new EventTarget(), { ownerDocument: document });
  target.addEventListener("cancel", (event) => cancels.push(event as Event));
  return { target: target as unknown as DialogTransportOptions["host"], document, cancels };
}

/** A native `<dialog>`: the two calls the transport makes, and the state they leave. */
function fakeNative(onClose?: () => void) {
  const calls = { showModal: 0, close: 0 };
  const box = {
    open: false,
    showModal() {
      calls.showModal += 1;
      box.open = true;
    },
    close() {
      calls.close += 1;
      box.open = false;
      onClose?.();
    },
  };
  return { box, calls };
}

/**
 * The library's root: the `open` state the transport writes, and how many times it wrote it. A write is one open or one
 * close the library was asked for, which is what "one close path per gesture" is counted in.
 */
function fakeSdk() {
  let open = false;
  let writes = 0;
  const root = {
    get open() {
      return open;
    },
    set open(next: boolean | undefined) {
      writes += 1;
      open = next === true;
    },
  };
  const content: { finalFocus?: unknown } = {};
  return { box: { root, content } as unknown as UiSdkDialogBox, writes: () => writes, content };
}

/** A close the library reports, in the shape of the `openchange` detail it carries. */
function sdkClose(reason: string): Event {
  return new CustomEvent("openchange", { detail: { value: false, reason, source: "keyboard" } });
}

/**
 * An SDK dialog that has opened: the entry landed, the element rendered again, and the box is open. `refresh` is a no-op
 * here, so the test makes the render the element would, exactly where the element would.
 */
async function openedSdk(active?: FakeNode, download: () => Promise<unknown> = () => Promise.resolve({})) {
  const host = fakeHost(active);
  const transport = new DialogTransport({ host: host.target, refresh: () => {}, aboveFloor: () => true, download });
  const sdk = fakeSdk();
  transport.rendered({ sdk: sdk.box });
  transport.showModal();
  await Promise.resolve();
  transport.rendered({ sdk: sdk.box });
  return { transport, sdk, host };
}

test("both boxes carry the caller's class and accessible name, so the same box is drawn either way", () => {
  assert.equal(
    markup("native"),
    `<dialog class="hui-modal-dialog jira-create-dialog" aria-labelledby="jira-create-title" @cancel=fn @close=fn ></dialog>`,
  );
  assert.equal(
    markup("sdk"),
    `<ui-dialog close-on-outside-press="false" dismissible=nothing @openchange=fn > `
      + `<ui-dialog-content class="hui-modal-dialog jira-create-dialog" aria-labelledby="jira-create-title">`
      + `</ui-dialog-content> </ui-dialog>`,
  );
  // A host without a title id draws the box it always did: the attribute goes, rather than naming nothing.
  assert.match(markup("native", { labelledBy: null }), /aria-labelledby=nothing/u);
});

test("an outside press does not close the SDK box, and Escape is refused while the host says it is not dismissible", () => {
  // A native `<dialog>` has no outside press to refuse: a press on its backdrop is a press on the dialog, and today's
  // components do nothing with it.
  assert.doesNotMatch(markup("native"), /close-on-outside-press|dismissible/u);
  assert.match(markup("sdk"), /<ui-dialog close-on-outside-press="false" dismissible=nothing @openchange=fn >/u);
  assert.match(markup("sdk", { dismissible: false }), /dismissible="false"/u);
});

test("the box wraps the form the caller drew, and the root that holds it stays where it is", () => {
  const host = new FakeNode();
  const root = host.appendChild(new FakeNode());
  const box = root.appendChild(new FakeNode());
  const marker = host.appendChild(new FakeNode(8));
  const form = host.appendChild(new FakeNode());
  adoptChildren(node(host), node(box));
  assert.deepEqual(host.childNodes, [root, marker], "the caller's form leaves the host; the box and Lit's marker stay");
  assert.deepEqual(box.childNodes, [form]);
  // Adopting again is a no-op: every update adopts, and a form already in the box is already there.
  adoptChildren(node(host), node(box));
  assert.deepEqual(box.childNodes, [form]);
});

test("a box replaced by the other path hands the caller's form back first", () => {
  const host = new FakeNode();
  const root = host.appendChild(new FakeNode());
  const box = root.appendChild(new FakeNode());
  const form = host.appendChild(new FakeNode());
  adoptChildren(node(host), node(box));
  releaseChildren(node(host), node(box));
  assert.deepEqual(box.childNodes, []);
  assert.deepEqual(host.childNodes, [root, form], "the form is the host's again while Lit replaces the box");
});

test("the fallback promotes and closes its dialog once, however often the component asks", () => {
  const { target } = fakeHost();
  const transport = new DialogTransport({ host: target, refresh: () => {}, aboveFloor: () => false });
  assert.equal(transport.mode, "native", "Node is below the overlay floor by itself");

  const { box, calls } = fakeNative(transport.nativeClosed);
  // The component asks before its box is on the page: the wrapper's first render is what puts it there.
  transport.showModal();
  assert.equal(transport.open, true);
  transport.rendered({ native: box });
  transport.showModal();
  assert.deepEqual(calls, { showModal: 1, close: 0 });
  assert.equal(box.open, true);

  transport.close();
  transport.close();
  assert.deepEqual(calls, { showModal: 1, close: 1 }, "one close per open, whatever a component asks twice");
  assert.equal(transport.open, false);
});

test("a native dialog opened elsewhere clears HUI's own open state", () => {
  const { target } = fakeHost();
  const transport = new DialogTransport({ host: target, refresh: () => {}, aboveFloor: () => false });
  const { box } = fakeNative(transport.nativeClosed);
  transport.rendered({ native: box });
  transport.showModal();
  // The browser closed it — a form with `method="dialog"` — and the dialog reports it.
  box.open = false;
  transport.nativeClosed();
  assert.equal(transport.open, false);
  transport.close();
  assert.equal(box.open, false, "a component's close after that closes nothing");
});

test("the native dialog forwards the component's cancel, and a refusal keeps it open", () => {
  const { target, cancels } = fakeHost();
  const transport = new DialogTransport({ host: target, refresh: () => {}, aboveFloor: () => false });
  const { box } = fakeNative(transport.nativeClosed);
  transport.rendered({ native: box });
  transport.showModal();

  // The component's `@cancel` handler answers every dialog with preventDefault: the box stays, and closes through the
  // component's own `close()` instead.
  const refused = new Event("cancel", { cancelable: true });
  target.addEventListener("cancel", (event) => event.preventDefault(), { once: true });
  transport.nativeCancel(refused);
  assert.equal(cancels.length, 1);
  assert.equal(refused.defaultPrevented, true);

  // A component that lets the cancel through leaves the browser to close the dialog itself.
  const allowed = new Event("cancel", { cancelable: true });
  transport.nativeCancel(allowed);
  assert.equal(cancels.length, 2);
  assert.equal(allowed.defaultPrevented, false);
});

test("an SDK dialog downloads its entry when it opens, never before, and opens the box once it lands", async () => {
  const { target } = fakeHost();
  let downloads = 0;
  let land: (() => void) | undefined;
  const transport = new DialogTransport({
    host: target,
    refresh: () => {},
    aboveFloor: () => true,
    download: () => {
      downloads += 1;
      return new Promise<unknown>((resolve) => { land = () => resolve({}); });
    },
  });
  const sdk = fakeSdk();
  transport.rendered({ sdk: sdk.box });
  assert.equal(downloads, 0, "a dialog nobody opened downloads nothing");
  assert.equal(sdk.writes(), 0);

  transport.showModal();
  assert.equal(downloads, 1, "one entry, asked for the moment a dialog opens");
  transport.showModal();
  transport.rendered({ sdk: sdk.box });
  assert.equal(downloads, 1, "and only one, however often the dialog is promoted or rendered");
  assert.equal(sdk.writes(), 0, "the box waits for the elements its entry defines");

  land?.();
  await Promise.resolve();
  transport.rendered({ sdk: sdk.box });
  assert.equal(sdk.box.root.open, true);
  assert.equal(sdk.writes(), 1);
});

test("the element that held focus when the dialog opened gets it back, however late the box arrives", async () => {
  const button = new FakeNode();
  const host = fakeHost(button);
  const transport = new DialogTransport({
    host: host.target,
    refresh: () => {},
    aboveFloor: () => true,
    download: () => Promise.resolve({}),
  });
  const sdk = fakeSdk();
  transport.rendered({ sdk: sdk.box });
  transport.showModal();
  // Focus moves on while the entry downloads: the dialog was still opened from the button, and that is where it returns.
  host.document.activeElement = new FakeNode();
  await Promise.resolve();
  transport.rendered({ sdk: sdk.box });
  assert.equal(sdk.content.finalFocus, button);
});

test("Escape closes the SDK dialog once and reaches the component's own cancel", async () => {
  const { transport, sdk, host } = await openedSdk();
  const opened = sdk.writes();
  assert.equal(sdk.box.root.open, true);

  transport.sdkChanged(sdkClose("escape-key"));
  assert.equal(transport.open, false, "the library closed it, so the component's view closes too");
  assert.equal(host.cancels.length, 1, "and the component's own `@cancel` handler runs, as it does below the floor");

  // The component's `#close()` follows that handler: the box is already closed, so nothing closes twice.
  transport.close();
  assert.equal(sdk.writes(), opened, "one close path, not two");
  transport.sdkChanged(sdkClose("escape-key"));
  assert.equal(host.cancels.length, 1, "a second report of the same close is not another cancel");
});

test("a press closes the SDK box without a cancel, and a close HUI starts hears none", async () => {
  const { transport, sdk, host } = await openedSdk();
  const opened = sdk.writes();

  transport.close();
  assert.equal(sdk.box.root.open, false);
  assert.equal(sdk.writes(), opened + 1, "a press closes the box it was given");
  assert.equal(host.cancels.length, 0, "and a close HUI started is not a dismissal");
  // The library reports the close HUI started, and opening again is not a close at all.
  transport.sdkChanged(sdkClose("imperative"));
  transport.sdkChanged(new CustomEvent("openchange", { detail: { value: true, reason: "imperative" } }));
  assert.equal(host.cancels.length, 0);
  assert.equal(transport.open, false);
});

test("an entry that never arrives leaves the dialog on the native box", async () => {
  const { target } = fakeHost();
  let refreshes = 0;
  const transport = new DialogTransport({
    host: target,
    refresh: () => { refreshes += 1; },
    aboveFloor: () => true,
    download: () => Promise.reject(new Error("the entry did not load")),
  });
  const sdk = fakeSdk();
  transport.rendered({ sdk: sdk.box });
  transport.showModal();
  assert.equal(transport.mode, "sdk", "the SDK box is asked for first");
  await Promise.resolve();
  assert.equal(transport.mode, "native", "an entry that never arrived hands the dialog back to the native box");
  assert.equal(refreshes, 1, "the element renders again, so the native box is on the page");

  // The dialog is still wanted: the native box opens, and the form the element hands it is the dialog.
  const { box, calls } = fakeNative(transport.nativeClosed);
  transport.rendered({ native: box });
  assert.equal(calls.showModal, 1);
  assert.equal(box.open, true);
  assert.equal(transport.open, true);
});

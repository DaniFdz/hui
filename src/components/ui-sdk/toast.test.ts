/**
 * The shell's notice seam in Node: the one visible slot, its countdown, the notice waiting behind it and the ids the
 * controllers keep, read on a clock this file owns instead of waiting out 6 or 15 real seconds. The markup is read as
 * the template it is — there is no page and no library here — so what is proven is the announcement a level draws, the
 * box class a kind wears, and the handler each button carries.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { ReactiveController, ReactiveControllerHost } from "lit";
import { test } from "vitest";

import { renderToast, ToastSurface, toastIcon, toastRole, type ToastClock, type ToastHandlers, type ToastLevel } from "./toast.ts";

/** A clock no timer runs on by itself: `advance()` is the only thing that passes time. */
class ManualClock implements ToastClock {
  #next = 0;
  readonly timers = new Map<number, { run: () => void; at: number }>();
  now = 0;

  setTimeout(run: () => void, ms: number): number {
    const id = ++this.#next;
    this.timers.set(id, { run, at: this.now + ms });
    return id;
  }

  clearTimeout(id: number): void {
    this.timers.delete(id);
  }

  /** Runs every timer due inside this span, in the order it was due, and leaves `now` at its end. */
  advance(ms: number): void {
    const until = this.now + ms;
    for (;;) {
      const due = [...this.timers.entries()]
        .filter(([, timer]) => timer.at <= until)
        .sort((left, right) => left[1].at - right[1].at)[0];
      if (!due) break;
      const [id, timer] = due;
      this.timers.delete(id);
      this.now = timer.at;
      timer.run();
    }
    this.now = until;
  }

  /** How long the one live timer still waits, or undefined when nothing is scheduled. */
  pendingDelay(): number | undefined {
    const first = [...this.timers.values()].sort((left, right) => left.at - right.at)[0];
    return first ? first.at - this.now : undefined;
  }
}

/** The host a reactive controller asks to redraw; a disconnect is the page going away. */
class TestHost {
  readonly controllers: ReactiveController[] = [];
  updates = 0;
  readonly updateComplete = Promise.resolve(true);

  addController(controller: ReactiveController): void {
    this.controllers.push(controller);
  }

  removeController(): void {}

  requestUpdate(): void {
    this.updates += 1;
  }

  disconnect(): void {
    for (const controller of this.controllers) controller.hostDisconnected?.();
  }
}

function setup(): { host: TestHost; clock: ManualClock; surface: ToastSurface } {
  const host = new TestHost();
  const clock = new ManualClock();
  const surface = new ToastSurface(host as unknown as ReactiveControllerHost, clock);
  return { host, clock, surface };
}

/** The markup a Lit template draws, without a DOM: its parts and the values bound to them, in order. */
function markup(value: unknown): string {
  if (Array.isArray(value)) return value.map(markup).join("");
  // Lit's own "draw nothing": a symbol, which an empty attribute or a removed part is bound to.
  if (typeof value === "symbol") return "";
  if (typeof value !== "object" || value === null) return value === null || value === undefined || value === false ? "" : String(value);
  const template = value as { strings?: readonly string[]; values?: readonly unknown[] };
  if (template.strings && template.values) return template.strings.map((part, index) => part + markup(template.values?.[index])).join("");
  return template.values ? markup(template.values) : "";
}

const flat = (value: unknown): string => markup(value).replace(/\s+/gu, " ");

/** Every value bound to a static part ending with `part`, such as `@click=`, in drawing order. */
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

const handlers: ToastHandlers = { onDismiss: () => {}, onPointerEnter: () => {}, onPointerLeave: () => {}, onFocusIn: () => {}, onFocusOut: () => {} };

test("a level decides the message's role, and only a warning or an error marks it", () => {
  const roles: Record<ToastLevel, string> = { info: "status", success: "status", warning: "status", error: "alert" };
  for (const [level, role] of Object.entries(roles) as [ToastLevel, string][]) {
    assert.equal(toastRole(level), role, `${level} is announced as ${role}`);
    const message = flat(renderToast({ id: 1, level, message: "Something happened." }, handlers));
    assert.match(message, new RegExp(`role=${role} aria-atomic="true"`, "u"), `${level} carries the role and is announced whole`);
  }
  assert.deepEqual((Object.keys(roles) as ToastLevel[]).filter(toastIcon), ["warning", "error"], "only the levels that warn carry a mark");
  for (const level of ["warning", "error"] as const) {
    assert.match(flat(renderToast({ id: 1, level, message: "Careful." }, handlers)), /<span class="app-toast__icon" aria-hidden="true">/u, `${level} carries the triangle`);
  }
  for (const level of ["info", "success"] as const) {
    assert.doesNotMatch(flat(renderToast({ id: 1, level, message: "All good." }, handlers)), /app-toast__icon/u, `${level} is words alone`);
  }
});

test("a notice wears its kind's box class, and an archive wears the one its own glyph belongs to", () => {
  const box = (kind: "chat" | "action" | "archive" | undefined) => flat(renderToast({ id: 1, level: "info", message: "Notice.", ...(kind ? { kind } : {}) }, handlers));
  assert.match(box("chat"), /class="app-toast chat-operation-toast"/u);
  assert.match(box("action"), /class="app-toast action-toast"/u);
  assert.match(box("archive"), /class="app-toast session-archive-toast"/u);
  assert.doesNotMatch(box("archive"), /chat-operation-toast|action-toast/u, "an archive is neither a chat note nor an action outcome");
  assert.match(box("archive"), /data-level=info/u, "the box still says its level");
});

test("the dismiss button is named for what it dismisses, and an action is drawn and disabled by its caller", () => {
  const plain = renderToast({ id: 1, level: "info", message: "Notice." }, handlers);
  assert.match(flat(plain), /class="app-toast__dismiss" aria-label=Dismiss notification/u);
  const archive = renderToast({ id: 2, kind: "archive", level: "info", message: "Archived “Plan”." , dismissLabel: "Dismiss archive notification" }, handlers);
  assert.match(flat(archive), /aria-label=Dismiss archive notification/u);
  // The archive dismisses with the flat × its box always drew; a chat or action notice keeps the drawn glyph.
  const dismissOn = (drawn: unknown) => flat(drawn).slice(flat(drawn).indexOf('class="app-toast__dismiss"'));
  assert.match(dismissOn(archive), /<span aria-hidden="true">×<\/span><\/button>/u, "the archive's dismiss is the × glyph, not an SVG");
  assert.doesNotMatch(dismissOn(archive), /<svg/u);
  assert.match(dismissOn(plain), /<svg/u, "a chat notice's dismiss is the drawn close glyph");
  assert.doesNotMatch(flat(plain), /app-toast__action/u, "no action, no button");

  const chosen: string[] = [];
  const action = { label: "Restore", onSelect: () => chosen.push("restore") };
  const disabled = renderToast({ id: 3, level: "info", message: "Archived “Plan”.", action: { label: "Restoring…", disabled: true, onSelect: action.onSelect } }, handlers);
  assert.match(flat(disabled), /class="app-toast__action" \?disabled=true/u, "a request in flight disables its own undo");
  assert.match(flat(disabled), />Restoring…<\/button>/u);
  const enabled = renderToast({ id: 4, level: "info", message: "Archived “Plan”.", action }, handlers);
  // Lit's boolean attribute binding draws nothing for false, which is the enabled button.
  assert.match(flat(enabled), /class="app-toast__action" \?disabled= @click=/u, "an action that can run carries no disabled state");
  assert.match(flat(enabled), />Restore<\/button>/u);
  const onSelect = (bound(enabled, "@click=") as (() => void)[]).find((click) => click === action.onSelect);
  assert.ok(onSelect, "the action button draws the caller's own handler");
  onSelect();
  assert.deepEqual(chosen, ["restore"]);
});

test("a success clears itself after 6 seconds and not a millisecond before", () => {
  const { clock, surface } = setup();
  const id = surface.show({ level: "success", message: "Session ID copied." });
  assert.equal(surface.notice?.id, id);
  clock.advance(5_999);
  assert.equal(surface.notice?.message, "Session ID copied.", "still there a millisecond before its 6 seconds");
  clock.advance(1);
  assert.equal(surface.notice, undefined);
});

test("an info, a warning and an error stay until something replaces them", () => {
  for (const level of ["info", "warning", "error"] as const) {
    const { clock, surface } = setup();
    surface.show({ level, message: "Could not do that." });
    assert.equal(clock.pendingDelay(), undefined, `${level} never schedules a dismissal`);
    clock.advance(10 * 60_000);
    assert.equal(surface.notice?.message, "Could not do that.");
  }
});

test("an explicit timeout replaces the level's own, in both directions", () => {
  const { clock, surface } = setup();
  surface.show({ level: "info", message: "Waiting for the worker…", timeoutMs: 2_000 });
  clock.advance(1_999);
  assert.ok(surface.notice, "an explicit timeout keeps an info notice this long");
  clock.advance(1);
  assert.equal(surface.notice, undefined);

  surface.show({ level: "success", message: "Copied.", timeoutMs: 60_000 });
  clock.advance(6_000);
  assert.ok(surface.notice, "a success with its own timeout outlives the default");
  clock.advance(54_000);
  assert.equal(surface.notice, undefined);
});

test("a pointer inside the notice pauses it, and leaving starts its whole timeout again", () => {
  const { clock, surface } = setup();
  surface.show({ level: "success", message: "Session ID copied." });
  // The handlers the box itself draws, so the test drives what a pointer or the keyboard reaches and nothing else.
  const drawn = surface.render();
  const pointerIn = bound(drawn, "@pointerenter=")[0] as () => void;
  const pointerOut = bound(drawn, "@pointerleave=")[0] as () => void;
  const focusIn = bound(drawn, "@focusin=")[0] as () => void;
  const focusOut = bound(drawn, "@focusout=")[0] as () => void;
  assert.notEqual(focusIn, pointerIn, "a pointer and a focus are held apart");
  assert.notEqual(focusOut, pointerOut, "and each has its own leave");

  clock.advance(4_000);
  pointerIn();
  assert.equal(clock.pendingDelay(), undefined, "held, nothing is scheduled");
  clock.advance(120_000);
  assert.ok(surface.notice, "however long it is read, it stays");
  pointerOut();
  assert.equal(clock.pendingDelay(), 6_000, "the whole 6 seconds again, not the 2 that were left");
  clock.advance(5_999);
  assert.ok(surface.notice);
  clock.advance(1);
  assert.equal(surface.notice, undefined);
});

test("a pointer and a focus inside the notice hold it together: it waits until both have left", () => {
  const { clock, surface } = setup();
  surface.show({ level: "success", message: "Session ID copied." });
  const drawn = surface.render();
  const pointerIn = bound(drawn, "@pointerenter=")[0] as () => void;
  const pointerOut = bound(drawn, "@pointerleave=")[0] as () => void;
  const focusIn = bound(drawn, "@focusin=")[0] as () => void;
  const focusOut = bound(drawn, "@focusout=")[0] as () => void;

  pointerIn();
  focusIn();
  clock.advance(30_000);
  pointerOut();
  assert.equal(clock.pendingDelay(), undefined, "the focus is still inside, so nothing is scheduled");
  clock.advance(30_000);
  assert.ok(surface.notice, "and the notice stays while the keyboard is on it");
  focusOut();
  assert.equal(clock.pendingDelay(), 6_000, "both gone: the whole 6 seconds again");
  clock.advance(6_000);
  assert.equal(surface.notice, undefined);
});

test("a notice presented while a pointer or a focus already holds the box does not start its countdown", () => {
  const { clock, surface } = setup();
  const id = surface.show({ level: "success", message: "Session ID copied." });
  const drawn = surface.render();
  const pointerIn = bound(drawn, "@pointerenter=")[0] as () => void;
  const pointerOut = bound(drawn, "@pointerleave=")[0] as () => void;

  pointerIn();
  // The box stays under the pointer, so neither an update nor a replacement may start a countdown behind it.
  surface.update(id, { message: "Copied the session ID." });
  assert.equal(clock.pendingDelay(), undefined, "an update that keeps the notice schedules nothing while it is held");
  surface.show({ level: "success", message: "Copied the session link." });
  assert.equal(clock.pendingDelay(), undefined, "a notice shown under the pointer waits too");
  clock.advance(60_000);
  assert.ok(surface.notice, "and it never times out while the pointer is inside");
  pointerOut();
  assert.equal(clock.pendingDelay(), 6_000, "the pointer leaving gives the notice its whole timeout");
});

test("an archive notice keeps its undo for its 15 seconds, and a new notice replaces the one before it", () => {
  const { clock, surface } = setup();
  const first = surface.show({ kind: "archive", level: "info", message: "Archived “Plan”.", timeoutMs: 15_000 });
  clock.advance(14_999);
  assert.equal(surface.notice?.id, first);
  clock.advance(1);
  const cleared = surface.notice;
  assert.equal(cleared, undefined);

  const notice = surface.show({ kind: "action", level: "success", message: "Moved repo." });
  const replacement = surface.show({ kind: "action", level: "error", message: "Could not move it." });
  assert.notEqual(replacement, notice);
  assert.equal(surface.notice?.message, "Could not move it.", "the newest notice is the one drawn");
  assert.equal(clock.pendingDelay(), undefined, "the replaced success left its timer behind");
});

test("an action arrives while an archive with an undo holds the corner: it waits, and shows once the archive closes", () => {
  const { clock, surface } = setup();
  const archive = surface.show({ kind: "archive", level: "info", message: "Archived “Plan”.", action: { label: "Restore", onSelect: () => {} }, timeoutMs: 15_000 });
  const action = surface.show({ kind: "action", level: "success", message: "Session ID copied." });
  assert.equal(surface.notice?.id, archive, "the undo keeps the corner");
  assert.equal(clock.pendingDelay(), 15_000, "and its own countdown goes on");

  surface.dismiss(archive);
  assert.equal(surface.notice?.id, action, "the notice that waited is drawn once the archive closes");
  assert.equal(surface.notice?.message, "Session ID copied.");
  assert.equal(clock.pendingDelay(), 6_000, "a promoted notice starts its own timeout then");
});

test("an archive arrives while an action notice is up: the archive wins and the action comes back after it", () => {
  const { clock, surface } = setup();
  const action = surface.show({ kind: "action", level: "success", message: "Moved repo." });
  const archive = surface.show({ kind: "archive", level: "info", message: "Archived “Plan”.", action: { label: "Restore", onSelect: () => {} }, timeoutMs: 15_000 });
  assert.equal(surface.notice?.id, archive, "the undo is the newest one");
  assert.equal(clock.pendingDelay(), 15_000);

  surface.dismiss();
  assert.equal(surface.notice?.id, action, "the action was displaced, not dropped");
  assert.equal(clock.pendingDelay(), 6_000, "and it starts its whole timeout on the way back");
});

test("a chat note that arrives behind an archive waits, and a newer one replaces it instead of queueing a third", () => {
  const { surface } = setup();
  surface.show({ kind: "archive", level: "info", message: "Archived “One”.", action: { label: "Restore", onSelect: () => {} }, timeoutMs: 15_000 });
  const older = surface.show({ kind: "chat", level: "info", message: "First note." });
  const newer = surface.show({ kind: "chat", level: "warning", message: "Second note." });
  assert.equal(surface.notice?.message, "Archived “One”.", "the undo is still drawn");
  surface.dismiss();
  assert.equal(surface.notice?.id, newer, "a newer pending notice replaces the older");
  assert.notEqual(surface.notice?.id, older);
});

test("an archive takes the corner from a chat note and drops it: a note has nothing to come back for", () => {
  const { surface } = setup();
  const closed: number[] = [];
  const note = surface.show({ kind: "chat", level: "info", message: "Session ID copied.", onClose: (id) => closed.push(id) });
  const archive = surface.show({ kind: "archive", level: "info", message: "Archived “Plan”.", action: { label: "Restore", onSelect: () => {} }, timeoutMs: 15_000 });
  assert.equal(surface.notice?.id, archive, "the archive with its undo takes the corner");
  assert.deepEqual(closed, [note], "the chat note it displaced is closed, not queued");
  surface.dismiss(archive);
  assert.equal(surface.notice, undefined, "and it never comes back once the archive closes");
});

test("an archive that replaces another keeps the notice waiting behind it, and shows it once it closes", () => {
  const { clock, surface } = setup();
  const closed: number[] = [];
  surface.show({ kind: "archive", level: "info", message: "Archived “One”.", action: { label: "Restore", onSelect: () => {} }, timeoutMs: 15_000 });
  const note = surface.show({ kind: "chat", level: "info", message: "A note behind the first.", onClose: (id) => closed.push(id) });
  assert.equal(surface.has(note), true, "the note waits behind the archive");

  const second = surface.show({ kind: "archive", level: "info", message: "Archived “Two”.", action: { label: "Restore", onSelect: () => {} }, timeoutMs: 15_000 });
  assert.equal(surface.notice?.id, second, "the newest archive takes the corner");
  assert.equal(surface.has(note), true, "the note that waited is still there, behind the newer archive");
  assert.deepEqual(closed, [], "and its caller has not been told it is gone");
  assert.equal(clock.pendingDelay(), 15_000, "the newest archive starts its own countdown");
  surface.dismiss(second);
  assert.equal(surface.notice?.id, note, "the note that waited behind the first archive follows the second");
});

test("an action notice an archive displaced is not closed: it is still there to come back", () => {
  const { surface } = setup();
  const closed: number[] = [];
  const action = surface.show({ kind: "action", level: "success", message: "Moved repo.", onClose: (id) => closed.push(id) });
  const archive = surface.show({ kind: "archive", level: "info", message: "Archived “Plan”.", action: { label: "Restore", onSelect: () => {} }, timeoutMs: 15_000 });
  assert.deepEqual(closed, [], "the action notice was displaced into the waiting slot, not closed");
  assert.equal(surface.has(action), true);
  surface.dismiss(archive);
  assert.equal(surface.notice?.id, action);
  assert.deepEqual(closed, [], "and it is the same notice it always was");
});

test("has names the notice on screen and the one waiting behind it, and no other id", () => {
  const { surface } = setup();
  const archive = surface.show({ kind: "archive", level: "info", message: "Archived “Plan”.", action: { label: "Restore", onSelect: () => {} }, timeoutMs: 15_000 });
  const waiting = surface.show({ kind: "action", level: "info", message: "Removing 1 worktree…" });
  assert.deepEqual([surface.has(archive), surface.has(waiting), surface.has(waiting + 1)], [true, true, false]);
  surface.dismiss(archive);
  assert.deepEqual([surface.has(archive), surface.has(waiting)], [false, true], "a notice that was closed is no longer the surface's");
});

test("update rewrites only the notice its id names, and answers whether it found it", () => {
  const { clock, surface } = setup();
  const first = surface.show({ level: "info", message: "Waiting for the worker…", timeoutMs: 60_000 });
  assert.equal(surface.update(first, { message: "Still waiting for the worker…" }), true, "an update of the notice on screen lands");
  assert.equal(surface.notice?.message, "Still waiting for the worker…");
  assert.equal(clock.pendingDelay(), 60_000, "and its countdown is the updated one");
  assert.equal(surface.update(first + 1, { message: "Never seen." }), false, "an id no notice has changes nothing");
  assert.equal(surface.notice?.message, "Still waiting for the worker…");

  const archive = surface.show({ kind: "archive", level: "info", message: "Archived “Plan”.", action: { label: "Restore", onSelect: () => {} }, timeoutMs: 15_000 });
  const waiting = surface.show({ kind: "chat", level: "info", message: "A note behind the archive." });
  assert.equal(surface.update(waiting, { message: "The note, rewritten." }), true, "a notice that waits can be rewritten too");
  assert.equal(surface.notice?.id, archive, "without taking the corner from the archive");
  surface.dismiss(archive);
  assert.equal(surface.notice?.message, "The note, rewritten.", "and it shows the words it was given while it waited");
});

test("a notice tells its caller it is gone once, whether it was dismissed or timed out", () => {
  const { clock, surface } = setup();
  const closed: number[] = [];
  const dismissed = surface.show({ level: "info", message: "Copied.", onClose: (id) => closed.push(id) });
  surface.dismiss(dismissed);
  surface.dismiss(dismissed);
  assert.deepEqual(closed, [dismissed], "a dismissal tells the caller, and a repeated one has nothing left to close");

  const timedOut = surface.show({ level: "success", message: "Copied.", onClose: (id) => closed.push(id) });
  clock.advance(6_000);
  assert.deepEqual(closed, [dismissed, timedOut], "its own timeout closes it once");
  clock.advance(60_000);
  assert.deepEqual(closed, [dismissed, timedOut], "and never twice");

  const waiting = surface.show({ kind: "archive", level: "info", message: "Archived “Plan”.", action: { label: "Restore", onSelect: () => {} }, timeoutMs: 15_000 });
  const queued = surface.show({ kind: "chat", level: "info", message: "A note behind the archive.", onClose: (id) => closed.push(id) });
  surface.dismiss(queued);
  assert.deepEqual(closed, [dismissed, timedOut, queued], "a notice closed while it waited tells its caller too");
  surface.dismiss(waiting);
});

test("an update that keeps the same notice tells its caller nothing: the notice never left", () => {
  const { surface } = setup();
  const closed: number[] = [];
  const id = surface.show({ level: "info", message: "Removing 2 worktrees…", onClose: (closedId) => closed.push(closedId) });
  surface.update(id, { message: "Removing the last worktree…" });
  surface.update(id, { level: "error", message: "Could not remove /wt/one." });
  assert.deepEqual(closed, [], "the same notice is still on screen");
  assert.equal(surface.notice?.message, "Could not remove /wt/one.");
});

test("a dismiss names the notice it closes, so a newer one is never closed by an old id", () => {
  const { surface } = setup();
  const older = surface.show({ level: "success", message: "Session ID copied." });
  const newer = surface.show({ level: "error", message: "Could not copy to the clipboard." });
  surface.dismiss(older);
  assert.equal(surface.notice?.id, newer, "the newer notice is the one on screen");
  surface.dismiss(newer);
  assert.equal(surface.notice, undefined);
});

test("a dismissal that keeps the pending notice waits for the next notice to close", () => {
  const { surface } = setup();
  const archive = surface.show({ kind: "archive", level: "info", message: "Archived “Plan”.", action: { label: "Restore", onSelect: () => {} }, timeoutMs: 15_000 });
  const waited = surface.show({ kind: "chat", level: "info", message: "A note behind the archive." });
  surface.dismiss(archive, { keepPending: true });
  const cleared = surface.notice;
  assert.equal(cleared, undefined, "the archive closed and the notice that waited stays behind it");

  const report = surface.show({ kind: "action", level: "success", message: "Session restored." });
  assert.equal(surface.notice?.id, report, "the restored report goes in front of the notice that waited");
  surface.dismiss(report);
  assert.equal(surface.notice?.id, waited, "then the notice that waited shows");
});

test("a notice waiting behind an archive closes by its own id and never appears", () => {
  for (const kind of ["chat", "action"] as const) {
    const { host, surface } = setup();
    const archive = surface.show({ kind: "archive", level: "info", message: "Archived “Plan”.", action: { label: "Restore", onSelect: () => {} }, timeoutMs: 15_000 });
    const queued = surface.show({ kind, level: "info", message: "A note behind the archive." });
    assert.equal(surface.notice?.id, archive, "the undo holds the corner while the newer notice waits");
    const updates = host.updates;
    surface.dismiss(queued);
    assert.equal(surface.notice?.id, archive, `the archive is left alone when the waiting ${kind} notice closes`);
    assert.ok(host.updates > updates, "the surface redraws for the notice it dropped");
    surface.dismiss(archive);
    assert.equal(surface.notice, undefined, `the ${kind} notice dismissed by its id never appears`);
  }
});

test("a dismissal that names no waiting notice leaves the one that waits to appear", () => {
  const { surface } = setup();
  const archive = surface.show({ kind: "archive", level: "info", message: "Archived “Plan”.", action: { label: "Restore", onSelect: () => {} }, timeoutMs: 15_000 });
  const queued = surface.show({ kind: "action", level: "success", message: "Session ID copied." });
  surface.dismiss(queued + 1);
  assert.equal(surface.notice?.id, archive, "an id no notice has closes nothing");
  surface.dismiss(archive);
  assert.equal(surface.notice?.id, queued, "the notice that waited still shows after the archive closes");
});

test("the page going away clears the notice on screen and the one behind it", () => {
  const { clock, host, surface } = setup();
  surface.show({ kind: "archive", level: "info", message: "Archived “Plan”.", action: { label: "Restore", onSelect: () => {} }, timeoutMs: 15_000 });
  surface.show({ kind: "chat", level: "info", message: "Waiting behind it." });
  host.disconnect();
  assert.equal(surface.notice, undefined);
  assert.equal(clock.pendingDelay(), undefined, "no timer outlives the page that scheduled it");
  assert.equal(markup(surface.render()), "", "a disconnected surface draws nothing");
});

test("the surface draws one notice through renderToast and dismisses exactly it", () => {
  const { surface } = setup();
  assert.equal(markup(surface.render()), "", "nothing shown, nothing drawn");
  surface.show({ kind: "chat", level: "warning", message: "Retrying after a provider error." });
  const drawn = surface.render();
  assert.match(flat(drawn), /class="app-toast chat-operation-toast"/u);
  assert.match(flat(drawn), /role=status aria-atomic="true">Retrying after a provider error\./u);
  const dismiss = bound(drawn, "@click=")[0] as () => void;
  dismiss();
  assert.equal(surface.notice, undefined);
  assert.equal(markup(surface.render()), "");
});

test("the box's stylesheet colours each kind's icon and sizes each kind's dismiss glyph where it draws it", () => {
  const styles = readFileSync(new URL("../../styles/openclaw-chat.css", import.meta.url), "utf8");
  const colours: [string, string][] = [
    [".chat-operation-toast[data-level=\"warning\"] .app-toast__icon", "var(--warn)"],
    [".chat-operation-toast[data-level=\"error\"] .app-toast__icon", "var(--danger)"],
    [".action-toast[data-level=\"error\"] .app-toast__icon", "var(--danger)"],
    [".session-archive-toast[data-level=\"warning\"] .app-toast__icon", "var(--warn)"],
    [".session-archive-toast[data-level=\"error\"] .app-toast__icon", "var(--danger)"],
  ];
  for (const [selector, colour] of colours) assert.ok(styles.includes(`${selector} { color: ${colour}; }`), `${selector} wears its level's colour`);
  for (const selector of [".chat-operation-toast .app-toast__dismiss svg", ".action-toast .app-toast__dismiss svg"]) {
    assert.ok(styles.includes(`${selector} { width: 16px; height: 16px; }`), `${selector} is the shared 16px glyph`);
  }
  assert.doesNotMatch(styles, /\.app-toast\[data-level=/u, "no kindless level rule paints another notice's icon");
  assert.doesNotMatch(styles, /\.app-toast \.app-toast__dismiss svg/u, "the archive's × is not sized as an SVG");
});

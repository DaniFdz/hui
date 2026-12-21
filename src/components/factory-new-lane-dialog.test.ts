/**
 * `<hui-factory-new-lane-dialog>` in Node, which has no DOM, so its markup is read through the templates it draws: the
 * Worker picker's rows — Auto for the pool's own pick, this machine pinned as `local`, then the registry's remote
 * workers — the Folder trigger's completion, the lane request the chosen worker travels in, the Folder that follows
 * the chosen group and the gateway refusal a group change or a fresh open clears.
 */
import assert from "node:assert/strict";
import { test, vi } from "vitest";
import { FactoryNewLaneDialogElement, laneWorkerOptions } from "./factory-new-lane-dialog.ts";
import type { PickerParams } from "../views/settings-picker.ts";
import type { PickerOption } from "../lib/picker-options.ts";

/** The markup a Lit template draws, without a DOM. */
function markup(value: unknown): string {
  if (Array.isArray(value)) return value.map(markup).join("");
  if (typeof value === "symbol" || value === null || value === undefined || value === false) return "";
  if (typeof value !== "object") return String(value);
  const template = value as { strings?: readonly string[]; values?: readonly unknown[] };
  if (template.strings && template.values) return template.strings.map((part, index) => part + markup(template.values?.[index])).join("");
  return template.values ? markup(template.values) : "";
}

/** Every value bound to a static part ending with `part`, such as `.params=` or `@submit=`, in drawing order. */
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

/** The nested templates whose own markup holds `text`, in drawing order. */
function templates(value: unknown, text: string, found: { strings: readonly string[]; values: readonly unknown[] }[] = []) {
  if (Array.isArray(value)) {
    for (const child of value) templates(child, text, found);
    return found;
  }
  if (typeof value !== "object" || value === null) return found;
  const template = value as { strings?: readonly string[]; values?: readonly unknown[] };
  if (template.strings && template.values) {
    if (template.strings.join("").includes(text)) found.push({ strings: template.strings, values: template.values });
    for (const child of template.values) templates(child, text, found);
  }
  return found;
}

const REMOTE: PickerOption[] = [
  { value: "pc-dani", label: "pc-dani (disconnected)" },
  { value: "pc-dani-debian", label: "pc-dani-debian (disconnected)" },
];

/** The dialog drawn open, as the Control Room opens it. */
function drawn(overrides: Partial<FactoryNewLaneDialogElement> = {}): FactoryNewLaneDialogElement {
  const element = new FactoryNewLaneDialogElement();
  element.open = true;
  element.groups = [{ name: "HUI", cwd: "/home/dani/Projects/HUI" }];
  element.workers = REMOTE;
  Object.assign(element, overrides);
  return element;
}

/** The pickers the dialog draws, by their accessible label. */
function pickers(element: FactoryNewLaneDialogElement): Map<string, PickerParams> {
  const drawn = bound(element.render(), ".params=").filter((entry): entry is PickerParams => typeof entry === "object" && entry !== null);
  return new Map(drawn.map((params) => [params.label, params]));
}

/** The Folder input's value as drawn: the directory picker's own `.value=`, on the field named `cwd`. */
function folderValue(element: FactoryNewLaneDialogElement): unknown {
  let value: unknown;
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const child of node) walk(child);
      return;
    }
    if (typeof node !== "object" || node === null) return;
    const template = node as { strings?: readonly string[]; values?: readonly unknown[] };
    if (!template.strings || !template.values) return;
    if (template.strings.some((part) => part.includes('name="cwd"'))) {
      template.strings.forEach((part, index) => {
        if (part.endsWith(".value=")) value = template.values?.[index];
      });
    }
    for (const child of template.values) walk(child);
  };
  walk(element.render());
  return value;
}

/** The dialog opened on two groups, one with a folder of its own and one without. */
function drawnOnTwoGroups(): FactoryNewLaneDialogElement {
  const element = drawn({ groups: [{ name: "Sandbox", cwd: "/sandbox-repo" }, { name: "NoRepo" }] });
  (element as unknown as { willUpdate(changed: Map<string, unknown>): void }).willUpdate(new Map([["open", false]]));
  return element;
}

/** Submit the drawn form, as the send button would. */
function submitForm(element: FactoryNewLaneDialogElement): void {
  const submit = bound(element.render(), "@submit=").find((entry): entry is (event: unknown) => void => typeof entry === "function");
  submit?.({ preventDefault: () => undefined });
}

test("the Worker rows are Auto for the pool's pick, this machine, then the registry's workers", () => {
  assert.deepEqual(laneWorkerOptions(REMOTE).map((option) => option.value), ["", "local", "pc-dani", "pc-dani-debian"]);
  assert.equal(laneWorkerOptions(REMOTE)[0]?.label, "Auto (pool picks)", "Auto is the pool's pick, not a group default");
  assert.equal(laneWorkerOptions(REMOTE)[1]?.label, "This machine (local)");
  assert.doesNotMatch(markup(laneWorkerOptions(REMOTE)), /group default/u, "nothing here reads a group's default worker");
  assert.deepEqual(
    laneWorkerOptions([{ value: "local", label: "local (connected)" }, ...REMOTE]).map((option) => option.value),
    ["", "local", "pc-dani", "pc-dani-debian"],
    "a registry entry named local never draws this machine twice",
  );
});

test("the dialog offers Auto and this machine in its Worker picker, and submits the pinned worker", () => {
  const element = drawn();
  const worker = pickers(element).get("Worker");
  assert.deepEqual(worker?.options.map((option) => option.value), ["", "local", "pc-dani", "pc-dani-debian"]);
  assert.equal(worker?.value, "", "a lane the operator did not pin starts on the pool's pick");

  const requests: unknown[] = [];
  element.onSubmitLane = (request) => void requests.push(request);
  // The prompt the composer holds: a `@state` field a DOM `input` event would have set.
  (element as unknown as { prompt: string }).prompt = "Split the picker rows.";
  worker?.onChange?.("local");
  submitForm(element);

  assert.equal(requests.length, 1);
  assert.equal((requests[0] as { worker?: string }).worker, "local", "the pin the operator picked is the worker the lane starts on");

  worker?.onChange?.("");
  submitForm(element);
  assert.equal(requests.length, 2);
  assert.equal((requests[1] as { worker?: string }).worker, undefined, "Auto names no worker, so the pool picks one");
});

test("the triggers run Group, Worker, Folder, and the folder asks that machine for its folders", () => {
  const element = drawn();
  const html = markup(element.render());
  const at = (label: string) => html.indexOf(`>${label}</span>`);
  assert.ok(at("Group") > -1 && at("Worker") > -1 && at("Folder") > -1, "all three triggers are drawn");
  assert.ok(at("Group") < at("Worker"), "the group comes first: it lends the pipeline and pool the lane starts on");
  assert.ok(at("Worker") < at("Folder"), "the machine comes before the folder, whose path is a path on that machine");

  const asked: [string, string | undefined][] = [];
  element.onDirectoryInput = (value, worker) => void asked.push([value, worker]);
  // Opening the dialog: the group the modal starts on lends its own folder.
  (element as unknown as { willUpdate(changed: Map<string, unknown>): void }).willUpdate(new Map([["open", false]]));
  assert.equal(pickers(element).get("Group")?.value, "HUI");
  const worker = pickers(element).get("Worker");
  worker?.onChange?.("pc-dani");
  assert.deepEqual(asked, [["/home/dani/Projects/HUI", "pc-dani"]], "picking a worker asks it for the folder's completion, not this machine");

  worker?.onChange?.("");
  assert.deepEqual(asked.at(-1), ["/home/dani/Projects/HUI", undefined], "while Auto leaves the folder completion to this machine");
});

test("picking a group with no folder empties the Folder, so Start sends no folder", () => {
  const element = drawnOnTwoGroups();
  assert.equal(pickers(element).get("Group")?.value, "Sandbox", "the modal starts on the first group");
  assert.equal(folderValue(element), "/sandbox-repo", "and on that group's own folder");

  const requests: { group?: string; cwd?: string }[] = [];
  element.onSubmitLane = (request) => void requests.push(request as { group?: string; cwd?: string });
  (element as unknown as { prompt: string }).prompt = "Ship the folder fix.";

  pickers(element).get("Group")?.onChange?.("NoRepo");
  assert.equal(folderValue(element), "", "the previous group's folder does not travel with the new group");
  submitForm(element);
  assert.equal(requests.length, 1);
  assert.equal(requests[0]?.group, "NoRepo");
  assert.equal("cwd" in (requests[0] ?? {}), false, "no folder is posted, so the gateway's own refusal names the group");
});

test("switching back refills the group's folder, and a folder the operator typed stays", () => {
  const element = drawnOnTwoGroups();
  pickers(element).get("Group")?.onChange?.("NoRepo");
  assert.equal(folderValue(element), "");

  pickers(element).get("Group")?.onChange?.("Sandbox");
  assert.equal(folderValue(element), "/sandbox-repo", "the folder follows the group again");

  // The Folder input's `@input` handler cannot be driven in Node (no DOM), so set what `#onDirectoryChange` sets: a
  // folder typed by the operator is theirs.
  const typed = element as unknown as { cwd: string; cwdEdited: boolean };
  typed.cwd = "/typed/by/hand";
  typed.cwdEdited = true;
  pickers(element).get("Group")?.onChange?.("NoRepo");
  assert.equal(folderValue(element), "/typed/by/hand", "a Group change never wipes the operator's own folder");
});

test("changing the group clears the gateway's refusal, and a later refusal still draws", () => {
  const element = drawnOnTwoGroups();
  element.error = "This group has no project directory. Set it in the group's New session defaults.";
  assert.match(markup(element.render()), /factory-new-lane-error/u, "the gateway's refusal is drawn in the modal");

  pickers(element).get("Group")?.onChange?.("NoRepo");
  assert.doesNotMatch(markup(element.render()), /has no project directory/u, "a refusal about the group just left is cleared");
  assert.doesNotMatch(markup(element.render()), /factory-new-lane-error/u);

  element.error = "This group has no project directory. Set it in the group's New session defaults.";
  assert.match(markup(element.render()), /has no project directory/u, "a second refusal is a fresh assignment and draws again");

  // A dialog element remounted while the modal is open is committed with the controller's stale refusal, which the
  // operator already dismissed: opening a modal has no refusal of its own.
  const remounted = drawn({ groups: [{ name: "Sandbox", cwd: "/sandbox-repo" }, { name: "NoRepo" }] });
  remounted.error = "This group has no project directory. Set it in the group's New session defaults.";
  assert.match(markup(remounted.render()), /factory-new-lane-error/u, "the fresh element arrives carrying that refusal");
  (remounted as unknown as { willUpdate(changed: Map<string, unknown>): void }).willUpdate(new Map([["open", false]]));
  assert.doesNotMatch(markup(remounted.render()), /factory-new-lane-error/u, "and opening the modal drops it");
  remounted.error = "This group has no project directory. Set it in the group's New session defaults.";
  assert.match(markup(remounted.render()), /factory-new-lane-error/u, "a refusal set after the open still draws");
});

test("clicking the Folder trigger opens its list, asks that machine for folders, and does not pin the folder", () => {
  const asked: [string, string | undefined][] = [];
  const element = drawn({
    groups: [
      { name: "HUI", cwd: "/home/dani/Projects/HUI" },
      { name: "Other", cwd: "/home/dani/Projects/Other" },
    ],
    onDirectoryInput: (value, worker) => void asked.push([value, worker]),
  });
  (element as unknown as { willUpdate(changed: Map<string, unknown>): void }).willUpdate(new Map([["open", false]]));
  const picker = templates(element.render(), "new-session-page__directory-picker")
    .find((template) => template.strings.some((part) => part.endsWith("@focus=")));
  assert.ok(picker, "the Folder trigger draws the shared directory picker");
  const focus = picker.values[picker.strings.findIndex((part) => part.endsWith("@focus="))] as (event: unknown) => void;

  class FakeNode {}
  class FakeInput extends FakeNode {
    value = "/home/dani/Projects/HUI";
    attrs = new Map<string, string>();
    setAttribute(name: string, value: string) { this.attrs.set(name, value); }
    getAttribute(name: string) { return this.attrs.get(name) ?? null; }
    closest() { return { querySelector: () => null }; }
  }
  const input = new FakeInput();
  vi.stubGlobal("Node", FakeNode);
  vi.stubGlobal("HTMLInputElement", FakeInput);
  try {
    focus({ currentTarget: input });
  } finally {
    vi.unstubAllGlobals();
  }

  assert.equal(input.getAttribute("aria-expanded"), "true", "focusing the Folder trigger opens its completion list, as New Session's field does");
  assert.deepEqual(asked, [["/home/dani/Projects/HUI", undefined]], "and asks this machine for the folder's completion");
  // Focusing the field is not choosing a folder: another group still lends its own folder.
  pickers(element).get("Group")?.onChange?.("Other");
  assert.equal((element as unknown as { cwd: string }).cwd, "/home/dani/Projects/Other");
});

test("a modal opened from a pending suggestion sends it, so the card leaves the conversation once the lane runs", () => {
  const requests: unknown[] = [];
  const element = drawn({
    prefill: {
      title: "From a suggestion",
      spec: "# From a suggestion\n\n## Problem\n\nThe card stays.",
      suggestion: { sessionId: "session-1", id: "suggestion-1" },
    },
  });
  element.onSubmitLane = (request) => void requests.push(request);
  (element as unknown as { prompt: string }).prompt = "# From a suggestion\n\n## Problem\n\nThe card stays.";
  submitForm(element);

  assert.equal(requests.length, 1);
  assert.deepEqual((requests[0] as { suggestion?: unknown }).suggestion, { sessionId: "session-1", id: "suggestion-1" });

  // A lane started from anywhere else — the modal's own New Agent Lane button, or a Factory follow-up — names no card.
  const plain = drawn();
  plain.onSubmitLane = (request) => void requests.push(request);
  (plain as unknown as { prompt: string }).prompt = "Start something.";
  submitForm(plain);
  assert.equal(requests.length, 2);
  assert.equal((requests[1] as { suggestion?: unknown }).suggestion, undefined);
});

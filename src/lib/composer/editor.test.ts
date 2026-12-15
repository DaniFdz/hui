/**
 * What the composer's two surfaces owe each other across the swap, proved without a browser: everything else holds one
 * `SwappableComposerEditor` — the view, the composer controller, dictation, the app — so every call, `control` included,
 * has to reach whichever surface draws, and the draft, the caret and the options have to survive the change.
 */
import assert from "node:assert/strict";
import { test, vi } from "vitest";
import {
  SwappableComposerEditor,
  type ComposerCarry,
  type ComposerControl,
  type ComposerEditor,
  type ComposerEditorOptions,
} from "./editor.ts";

/** The host the facade registers itself under; only its identity matters to a facade that draws nothing itself. */
const HOST = {} as unknown as HTMLElement;

function options(overrides: Partial<ComposerEditorOptions> = {}): ComposerEditorOptions {
  return {
    name: "text",
    label: "Message",
    placeholder: "Message",
    markdown: "",
    locked: false,
    streaming: false,
    onChange: () => {},
    onSelection: () => {},
    onBeforeKeyDown: () => {},
    onSubmit: () => {},
    onPaste: () => false,
    ...overrides,
  };
}

/** One drawing surface, recording every call the facade makes and every draft it reports. */
function fakeSurface(initial: string, surfaceOptions: ComposerEditorOptions) {
  const state = {
    value: initial,
    start: initial.length,
    end: initial.length,
    calls: [] as string[],
    updates: [] as ComposerEditorOptions[],
    markdowns: [] as string[],
    destroyed: false,
  };
  const control: ComposerControl = {
    markdown: () => {
      state.calls.push("markdown");
      return state.value;
    },
    text: () => {
      state.calls.push("text");
      return state.value;
    },
    selection: () => {
      state.calls.push("selection");
      return { start: state.start, end: state.end };
    },
    replaceRange: (from, to, insert, caret) => {
      state.calls.push("replaceRange");
      state.value = `${state.value.slice(0, from)}${insert}${state.value.slice(to)}`;
      state.start = caret;
      state.end = caret;
    },
    focus: () => {
      state.calls.push("focus");
    },
    caretAtEnd: () => {
      state.calls.push("caretAtEnd");
      state.start = state.value.length;
      state.end = state.value.length;
    },
    editable: () => {
      state.calls.push("editable");
      return !surfaceOptions.locked;
    },
    isTarget: () => {
      state.calls.push("isTarget");
      return true;
    },
  };
  const surface: ComposerEditor = {
    control,
    update: (next) => state.updates.push(next),
    setMarkdown: (source) => {
      state.markdowns.push(source);
      state.value = source;
      state.start = source.length;
      state.end = source.length;
    },
    focus: () => control.focus(),
    caretAtEnd: () => control.caretAtEnd(),
    destroy: () => {
      state.destroyed = true;
    },
  };
  return {
    surface,
    state,
    /** The operator typing: the value moves and the surface reports it, as the textarea's `input` listener does. */
    type: (text: string) => {
      state.value = text;
      state.start = text.length;
      state.end = text.length;
      surfaceOptions.onChange(text);
    },
  };
}

function mount(editorOptions: ComposerEditorOptions) {
  const surfaces: ReturnType<typeof fakeSurface>[] = [];
  const carried: ComposerCarry[] = [];
  const built: ComposerEditorOptions[] = [];
  const facade = new SwappableComposerEditor(HOST, editorOptions, (surfaceOptions) => {
    const cold = fakeSurface(surfaceOptions.markdown, surfaceOptions);
    surfaces.push(cold);
    return cold.surface;
  });
  return {
    facade,
    surfaces,
    carried,
    built,
    cold: surfaces[0]!,
    /** What `import("./editor-cm.ts")` resolving does: build the warm surface with the carry the facade hands it. */
    warmUp: (focused = false) => {
      facade.swap(focused, (surfaceOptions, carry) => {
        built.push(surfaceOptions);
        carried.push(carry);
        const warm = fakeSurface(carry.markdown, surfaceOptions);
        surfaces.push(warm);
        return warm.surface;
      });
      return surfaces[surfaces.length - 1]!;
    },
  };
}

test("every call reaches the surface drawing at that moment, before and after the swap", () => {
  const { facade, cold, warmUp } = mount(options({ markdown: "hello" }));

  assert.equal(facade.control.markdown(), "hello");
  assert.equal(facade.control.text(), "hello");
  assert.deepEqual(facade.control.selection(), { start: 5, end: 5 });
  assert.equal(facade.control.editable(), true);
  assert.equal(facade.control.isTarget(null), true);
  facade.control.focus();
  facade.control.caretAtEnd();
  facade.control.replaceRange(0, 0, "> ", 2);
  facade.focus();
  facade.caretAtEnd();
  assert.deepEqual(cold.state.calls, [
    "markdown", "text", "selection", "editable", "isTarget",
    "focus", "caretAtEnd", "replaceRange",
    "focus", "caretAtEnd",
  ]);
  assert.equal(cold.state.destroyed, false);

  const warm = warmUp();
  // The surface that drew until now is gone, and nothing reaches it again.
  assert.equal(cold.state.destroyed, true);
  const before = cold.state.calls.length;
  assert.equal(facade.control.markdown(), "> hello");
  facade.control.selection();
  facade.control.editable();
  facade.focus();
  facade.caretAtEnd();
  facade.setMarkdown("a new draft");
  facade.update(options({ markdown: "a new draft", locked: true }));
  assert.equal(cold.state.calls.length, before, "no call lands on the destroyed surface");
  assert.deepEqual(warm.state.calls, ["markdown", "selection", "editable", "focus", "caretAtEnd"]);
  assert.deepEqual(warm.state.markdowns, ["a new draft"]);
  assert.equal(warm.state.updates.length, 1);
  assert.equal(warm.state.updates[0]!.locked, true, "the latest options reach the surface that draws");

  facade.destroy();
  assert.equal(warm.state.destroyed, true);
});

test("the swap carries the draft and caret the textarea had, not the render's stale markdown", () => {
  const reported: string[] = [];
  const { facade, cold, warmUp, carried, built } = mount(options({
    markdown: "from the render",
    onChange: (markdown) => reported.push(markdown),
  }));
  cold.type("typed while the chunk downloaded");
  cold.state.start = 7;
  cold.state.end = 7;
  facade.update(options({ markdown: "from the render", locked: true, placeholder: "Waiting" }));

  const warm = warmUp(true);
  const draft = "typed while the chunk downloaded";
  assert.deepEqual(carried, [{ markdown: draft, selection: { start: 7, end: 7 }, focused: true }]);
  assert.equal(warm.state.value, draft);
  assert.equal(built[0]!.locked, true, "an update during the load is the one the new surface starts with");
  assert.equal(built[0]!.placeholder, "Waiting");
  assert.deepEqual(reported, [draft], "the textarea already reported the draft, so the swap repeats nothing");
});

test("a draft the consumer has not been told about is reported once, and only then", () => {
  const reported: string[] = [];
  const { facade, cold, warmUp } = mount(options({ onChange: (markdown) => reported.push(markdown) }));
  // The browser moved the text without the surface reporting it — the one case a swap has to close.
  cold.state.value = "unreported";
  warmUp();
  assert.deepEqual(reported, ["unreported"]);

  // Now the consumer knows it: a second swap reports nothing more.
  const second = mount(options({ onChange: (markdown) => reported.push(markdown) }));
  second.cold.type("reported");
  second.warmUp();
  assert.deepEqual(reported, ["unreported", "reported"], "a draft every surface already reported is not reported again");
  facade.destroy();
  second.facade.destroy();
});

test("a warm editor that cannot mount leaves a textarea holding the carried draft", () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const { facade, cold, surfaces } = mount(options({ markdown: "start" }));
  cold.type("kept");
  facade.swap(false, () => {
    throw new Error("no CodeMirror today");
  });
  const restored = surfaces[surfaces.length - 1]!;
  assert.notEqual(restored, cold);
  assert.equal(restored.state.value, "kept", "the fallback textarea keeps what the operator typed");
  assert.equal(restored.state.destroyed, false);
  assert.equal(warn.mock.calls.length, 1);
  assert.match(String(warn.mock.calls[0]![0]), /rich editor could not mount/u);
  assert.equal(facade.control.markdown(), "kept");
});

test("a swap after destroy draws nothing and touches no surface", () => {
  const { facade, cold } = mount(options({ markdown: "gone" }));
  facade.destroy();
  assert.equal(cold.state.destroyed, true);
  const carried: ComposerCarry[] = [];
  facade.swap(false, (_options, carry) => {
    carried.push(carry);
    throw new Error("never built");
  });
  facade.update(options({ markdown: "later" }));
  facade.setMarkdown("later");
  facade.focus();
  facade.caretAtEnd();
  assert.deepEqual(carried, []);
  assert.deepEqual(cold.state.updates, []);
  assert.deepEqual(cold.state.markdowns, []);
});

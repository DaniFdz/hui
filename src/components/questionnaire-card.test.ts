import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "vitest";
import { answeredCount, optionPreview } from "./questionnaire-card.ts";

const source = readFileSync(new URL("./questionnaire-card.ts", import.meta.url), "utf8");
const styles = readFileSync(new URL("../styles/openclaw-chat.css", import.meta.url), "utf8");

test("the card's own top line folds it to one row, and the row opens it again", () => {
  // The open header is a button: its name is the title and the progress the operator already reads.
  assert.match(source, /class="chat-question-panel__topline questionnaire-card__fold" aria-expanded="true" data-testid="question-fold"/u);
  assert.doesNotMatch(source, /class="chat-question-panel__collapse"/u);
  // Folded, the same row keeps where the operator is and how much they answered.
  assert.match(source, /class="session-question-card chat-question-panel questionnaire-card questionnaire-card--collapsed chat-question-panel--collapsed"/u);
  assert.match(source, /class="chat-question-panel__collapsed-button" aria-expanded="false" data-testid="question-unfold"/u);
  assert.match(source, /class="chat-question-panel__progress" aria-label=\$\{`Question \$\{this\.step \+ 1\} of \$\{questions\.length\}`\}>\$\{this\.step \+ 1\}\/\$\{questions\.length\}/u);
  assert.match(source, /`\$\{done\} answered`/u);
  // Opening it puts focus back on the question's options, as opening the card does.
  const fold = source.slice(source.indexOf("#fold(folded: boolean)"), source.indexOf("#advance(): void"));
  assert.match(fold, /this\.collapsed = folded;/u);
  assert.match(fold, /if \(folded\) this\.querySelector<HTMLElement>\("\.chat-question-panel__collapsed-button"\)\?\.focus\(\);\s*else this\.focusCurrent\(\);/u);
  // Picks live in `drafts`, which folding never touches; only a new call's card starts over unfolded.
  assert.doesNotMatch(fold, /this\.drafts|this\.step/u);
  assert.match(source, /A new call's questions open in full[\s\S]{0,80}this\.collapsed = false;/u);
});

test("a folded card takes Escape as opening it, never as cancelling the questions", () => {
  const keydown = source.slice(source.indexOf("#keydown(event: KeyboardEvent): void"), source.indexOf("#focusRow("));
  const folded = keydown.slice(keydown.indexOf("if (this.collapsed)"), keydown.indexOf("const target = event.target"));
  assert.match(folded, /if \(event\.key !== "Escape"\) return;/u);
  assert.match(folded, /event\.preventDefault\(\);\s*this\.#fold\(false\);/u);
  assert.doesNotMatch(folded, /cancelled/u);
});

test("a folded card counts the questions that already have an answer", () => {
  const options = { header: "Pick", question: "Which?", multiSelect: false, options: [], input: "options" as const };
  const text = { header: "Notes", question: "Anything?", multiSelect: false, options: [], input: "text" as const };
  const slider = { header: "Hours", question: "How many?", multiSelect: false, options: [], input: "slider" as const, min: 0, max: 10, step: 1 };
  const draft = (selected: string[], custom = "", customChosen = false, extra = {}) => ({ selected, custom, customChosen, slider: 5, text: "", ...extra });
  assert.equal(answeredCount([], []), 0);
  assert.equal(answeredCount([options, options, options, options], [
    draft(["Postgres"]),
    draft([], "   ", true),
    draft([], "DynamoDB", true),
    draft(["Lint", "Unit tests"]),
  ]), 3);
  assert.equal(answeredCount([slider, text], [draft([]), draft([], "", false)]), 1, "a slider always has an answer");
});

test("an option previews its Markdown, or else its HTML mockup, never the two", () => {
  const option = { label: "Sidebar", description: "Sections in a left column." };
  assert.equal(optionPreview(undefined), undefined);
  assert.equal(optionPreview(option), undefined);
  assert.deepEqual(optionPreview({ ...option, preview: "**Sidebar**" }), { kind: "markdown", value: "**Sidebar**" });
  assert.deepEqual(optionPreview({ ...option, previewHtml: "<p>Sidebar</p>" }), { kind: "html", value: "<p>Sidebar</p>" });
  // The gateway refuses both; a card from a future gateway still picks the mockup.
  assert.deepEqual(optionPreview({ ...option, preview: "**Sidebar**", previewHtml: "<p>Sidebar</p>" }), { kind: "html", value: "<p>Sidebar</p>" });
});

test("a slider answer is HUI's slider, with the card's own value reading beside it", () => {
  // The operator's number is the card's: one slider, the live reading, and the bounds row beneath it.
  assert.match(source, /<hui-slider id=\$\{`\$\{this\.idPrefix\}-slider`\} class="questionnaire-card__slider" \.value=\$\{draft\.slider\} min=\$\{min\} max=\$\{max\} step=\$\{step\}/u);
  assert.match(source, /<output class="questionnaire-card__value" for=\$\{`\$\{this\.idPrefix\}-slider`\} aria-live="polite">/u);
  assert.match(source, /<div class="questionnaire-card__range">/u);
  // A question's own title names the thumb, and the thumb announces the answer the operator reads.
  assert.match(source, /labelledby=\$\{`\$\{this\.idPrefix\}-title`\} \.valueText=\$\{sliderFormat\(question\)\}/u);
  assert.match(source, /@hui-input=\$\{\(event: CustomEvent<SliderChange>\) => \{\s*this\.#update\(this\.step, \(each\) => \(\{ \.\.\.each, slider: event\.detail\.value \}\)\);\s*\}\}/u);
  assert.match(source, /if \(question\.input === "slider"\) return \{ selected: \[\], custom: String\(draft\.slider\) \};/u, "the answer the agent reads is the number");
  // focusCurrent() still reaches the slider on a question that has one.
  assert.match(source, /\.questionnaire-card__slider, \.questionnaire-card__text"\)/u);
  // The ring the native range drew around its box now sits on the thumb that holds the focus.
  assert.match(styles, /\.questionnaire-card__slider ui-slider-thumb:has\(:focus-visible\) \{[^}]*outline: 2px solid var\(--ring\);[^}]*outline-offset: 3px;/su);
});

test("a press never resizes the card under the finger that presses it", () => {
  // The pick shows its own preview: the swap waits for the click, so the row cannot move before the press is released.
  assert.match(source, /@click=\$\{\(\) => \{ this\.#pick\(option\.label\); this\.#preview\(index\); \}\}/u);
  assert.doesNotMatch(source, /showPreview/u);
  // A pointer previews where the device has a hover; a phone has none, and its tap begins with a hover of its own.
  assert.match(source, /@mouseenter=\$\{\(\) => \{ if \(this\.#hasHover\(\)\) this\.#preview\(index\); \}\}/u);
  assert.match(source, /#hasHover\(\): boolean \{\s*return this\.#hover\?\.matches \?\? true;/u);
  assert.match(source, /typeof matchMedia === "function" \? matchMedia\("\(hover: hover\)"\) : undefined/u);
  // Focus previews for the keyboard's ring, never for the focus a press gives the row it presses.
  assert.match(source, /@focus=\$\{\(event: FocusEvent\) => \{ if \(\(event\.currentTarget as HTMLElement\)\.matches\(":focus-visible"\)\) this\.#preview\(index\); \}\}/u);
  // An option without a preview, or the one already shown, leaves the pane alone.
  const preview = source.slice(source.indexOf("#preview(index: number): void"), source.indexOf("#hasHover(): boolean"));
  assert.match(preview, /if \(!optionPreview\(option\) \|\| this\.previewed\[this\.step\] === index\) return;/u);
});

test("an HTML preview is a compact widget-sandbox frame, never raw page HTML", () => {
  assert.match(source, /hui-widget-card compact \.widgetTitle=/u);
  assert.match(source, /\.code=\$\{preview\.value\}/u);
  assert.match(source, /questionnaire-card__preview questionnaire-card__preview--widget/u);
  assert.match(source, /renderMarkdown\(preview\.value\)/u);
});

test("both fold controls are buttons, and the folded bar stays inside the panel's corners", () => {
  assert.match(styles, /\.questionnaire-card__fold \{[^}]*width: 100%;[^}]*border: 0;[^}]*cursor: var\(--cursor-action\);/su);
  assert.match(styles, /\.questionnaire-card__fold:focus-visible \{[^}]*outline: 2px solid var\(--ring\);/su);
  assert.match(styles, /\.questionnaire-card\.chat-question-panel--collapsed \{[^}]*grid-template-columns: minmax\(0, 1fr\);[^}]*gap: 0;/su);
  assert.match(styles, /\.questionnaire-card--collapsed \.chat-question-panel__collapsed-button \{\s*border-radius: inherit;/u);
  assert.match(styles, /\.questionnaire-card--collapsed \.chat-question-panel__collapsed-button:focus-visible \{\s*outline-offset: -2px;/u);
  assert.match(styles, /\.questionnaire-card__collapsed-copy > \* \{[^}]*text-overflow: ellipsis;[^}]*white-space: nowrap;/su);
});

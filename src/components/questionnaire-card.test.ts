import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "vitest";
import { answeredCount, optionPreview, recordedAnswer } from "./questionnaire-card.ts";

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

test("an answered card says what it recorded: the pick, the words, the number, or that it was cancelled", () => {
  const options = { header: "Storage", question: "Which store?", multiSelect: false, options: [], input: "options" as const };
  const naming = { header: "Naming", question: "What should it be called?", multiSelect: false, options: [], input: "text" as const };
  const hours = { header: "Hours", question: "How many?", multiSelect: false, options: [], input: "slider" as const, min: 0, max: 10, step: 1, unit: "h" };
  const draft = (selected: string[], custom = "", customChosen = false, extra = {}) => ({ selected, custom, customChosen, slider: 6, text: "", ...extra });
  assert.equal(recordedAnswer(options, draft(["Postgres"])), "Postgres", "one question reads back the option it picked");
  assert.equal(recordedAnswer(options, draft([], "DynamoDB", true)), "DynamoDB", "and the operator's own words where they typed them");
  assert.equal(recordedAnswer(naming, draft([], "", false, { text: "  aurora " })), "aurora", "a long text reads back as it was written");
  assert.equal(recordedAnswer(hours, draft([])), "6 h", "a slider reads back the answer with its unit");
});

test("the resolved card draws one confirmed row and keeps it, with nothing left to press", () => {
  const resolved = source.slice(source.indexOf("#renderResolved() {"), source.indexOf("protected override render()"));
  assert.match(resolved, /<p class="questionnaire-card__resolved" data-testid="question-resolved">/u, "the row carries what was recorded and nothing else");
  assert.doesNotMatch(resolved, /role="status"/u, "the chat dock around the card is the live region that announces it, once");
  assert.match(resolved, /this\.#cancelled \? "Cancelled" : several \? "Answers sent" : "Answer sent"/u,
    "a cancel says so, a card of several questions says so, and one answer says it was sent");
  assert.match(resolved, /several \? \(answered < this\.questions\.length \? `\$\{answered\} of \$\{this\.questions\.length\}` : ""\)/u,
    "a card of several questions adds how many it answered only when one was left blank, never repeating its own label");
  assert.match(resolved, /questionnaire-card__resolved-detail">\$\{recorded\}/u, "what was recorded rides beside it");
  assert.doesNotMatch(resolved, /<(button|input|textarea|select|hui-slider)/u, "nothing on it can be pressed or typed into");
  // The row is what the card keeps: no timer, no removal and no height trap is left on the way to it.
  assert.match(source, /if \(this\.resolved\) return this\.#renderResolved\(\);/u, "a resolved card draws the row from there on");
  assert.doesNotMatch(source, /setTimeout|setInterval|requestAnimationFrame|\.remove\(\)/u, "and nothing later takes the card away");
  assert.doesNotMatch(source, /questionnaire-card-height|data-resolved/u, "no stylesheet state or trapped height folds it any more");
  const focused = source.slice(source.indexOf("protected override willUpdate"), source.indexOf("A snapshot re-sends the same card"));
  assert.match(focused, /this\.#readHeight = this\.querySelector\("form"\)\?\.getBoundingClientRect\(\)\.height;/u,
    "the height the card was read at is measured once, while the question is still on screen");
  assert.match(focused, /if \(focused instanceof HTMLElement && this\.contains\(focused\)\) focused\.blur\(\);/u,
    "focus leaves before the card has nothing left to hold it");
  assert.match(focused, /else if \(changed\.get\("resolved"\) === true\)/u, "a card whose answer was refused knows it is back");
  assert.match(focused, /void this\.updateComplete\.then\(\(\) => this\.focusCurrent\(\)\);/u,
    "and the control the operator was on takes the focus the confirmation took away");
});

test("the card collapses once, to the row it keeps, and never when the window asked for less motion", () => {
  const collapse = source.slice(source.indexOf("protected override updated()"), source.indexOf("/** The control the card focuses"));
  assert.equal(source.match(/\.animate\(/gu)?.length, 1, "one animation, and it is the collapse");
  assert.match(collapse, /const form = read === undefined \? null : this\.querySelector\("form"\);/u,
    "a card that never resolved, or already collapsed, animates nothing");
  assert.match(collapse, /this\.#readHeight = undefined;\s*const row = form\.getBoundingClientRect\(\)\.height;/u,
    "so the height it started from is spent before it runs, and a render that hands the card `resolved` again never restarts it");
  assert.match(collapse, /form\.animate\(\[\{ height: `\$\{read\}px` \}, \{ height: `\$\{row\}px` \}\],\s*\{ duration: 300, easing: "cubic-bezier\(0\.16, 1, 0\.3, 1\)" \}\);/u,
    "from the height it was read at to the row's own height, over the shared curve");
  assert.match(collapse, /if \(prefersReducedMotion\(\)\) return;/u, "a window that asked for less motion is handed the row at once");
  assert.match(collapse, /form\.style\.overflow = "hidden";/u, "the card is clipped while it collapses, and only then");
  assert.match(collapse, /void collapse\.finished\.catch\(\(\) => \{\}\)\.then\(\(\) => \{ form\.style\.overflow = ""; \}\);/u,
    "and comes to rest at its row height once the collapse ends");
  assert.doesNotMatch(collapse, /fill: "/u, "with no fill, so the row is the card's own height after it");
});

test("a resolved card takes no second answer, no key and no fold", () => {
  assert.match(source, /#submit\(\): void \{\s*if \(this\.resolved\) return;/u, "a second submit sends nothing");
  assert.match(source, /#keydown\(event: KeyboardEvent\): void \{\s*\/\/ A sent answer leaves nothing to answer: no key reaches the card again\.\s*if \(this\.resolved\) return;/u,
    "Escape cannot cancel an answer already sent");
  assert.match(source, /#fold\(folded: boolean\): void \{\s*if \(this\.resolved \|\| this\.collapsed === folded\) return;/u);
  assert.match(source, /if \(this\.resolved\) return this\.#renderResolved\(\);/u);
  // The cancel paths remember that nothing was answered, which is what the confirmed row says. Only a cancel marks it:
  // an answer the card sends is never one, however it got there.
  const cancel = source.slice(source.indexOf("#cancel(): void {"), source.indexOf("#keydown("));
  assert.match(cancel, /this\.#cancelled = true;\s*this\.onAnswer\(\{ cancelled: true \}\);/u);
  assert.equal(source.match(/this\.#cancel\(\)/gu)?.length, 2, "the Cancel button and Escape both go through it");
  const submit = source.slice(source.indexOf("#submit(): void {"), source.indexOf("#cancel(): void {"));
  assert.match(submit, /this\.#cancelled = false;\s*this\.onAnswer\(/u,
    "a submit clears a mark a cancel that never left HUI, or a refused answer, left behind");
});

test("the stylesheet keeps the row's styling and no fold of its own", () => {
  const cardStyles = readFileSync(new URL("../styles/questionnaire-card.css", import.meta.url), "utf8");
  assert.doesNotMatch(cardStyles, /@keyframes|animation|max-height|questionnaire-card-height|data-resolved/u,
    "the collapse is one measured animation in the component, so no fold, height trap or motion override is left");
  assert.match(cardStyles, /\.questionnaire-card__resolved \{[^}]*display: flex;[^}]*gap: 8px;[^}]*margin: 0;/su,
    "the confirmed row keeps the styling it had");
  assert.match(cardStyles, /\.questionnaire-card__resolved-detail \{[^}]*text-overflow: ellipsis;[^}]*white-space: nowrap;/su,
    "and what it recorded stays on one line");
});

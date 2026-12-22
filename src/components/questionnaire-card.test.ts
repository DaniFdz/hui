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

test("an option previews its richest proof: image, video, Mermaid, HTML or Markdown", () => {
  const option = { label: "Sidebar", description: "Sections in a left column." };
  assert.equal(optionPreview(undefined), undefined);
  assert.equal(optionPreview(option), undefined);
  assert.deepEqual(optionPreview({ ...option, preview: "**Sidebar**" }), { kind: "markdown", value: "**Sidebar**" });
  assert.deepEqual(optionPreview({ ...option, previewHtml: "<p>Sidebar</p>" }), { kind: "html", value: "<p>Sidebar</p>" });
  assert.deepEqual(optionPreview({ ...option, previewMermaid: "flowchart LR\n A-->B" }), { kind: "mermaid", value: "flowchart LR\n A-->B" });
  assert.deepEqual(optionPreview({ ...option, previewVideo: "data:video/mp4;base64,AAAA" }), { kind: "video", value: "data:video/mp4;base64,AAAA" });
  assert.deepEqual(optionPreview({ ...option, previewImage: "data:image/png;base64,AAAA" }), { kind: "image", value: "data:image/png;base64,AAAA" });
  assert.deepEqual(optionPreview({ ...option, previewVideo: "/__hui/media/m1/clip.mp4" }), { kind: "video", value: "/__hui/media/m1/clip.mp4" });
  // A remote image or video is never drawn: the next proof kind wins instead, as the artifacts rule requires.
  assert.deepEqual(
    optionPreview({ ...option, preview: "**Sidebar**", previewImage: "https://tracker.example/open.png", previewVideo: "https://tracker.example/clip.mp4" }),
    { kind: "markdown", value: "**Sidebar**" },
  );
  // The gateway refuses more than one; a card from a future gateway still picks the richest proof it can draw.
  assert.deepEqual(
    optionPreview({ ...option, preview: "**Sidebar**", previewHtml: "<p>Sidebar</p>", previewMermaid: "graph TD", previewVideo: "data:video/mp4;base64,AAAA", previewImage: "data:image/png;base64,AAAA" }),
    { kind: "image", value: "data:image/png;base64,AAAA" },
  );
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
  // An option without its own preview falls back to the shared preview beside the question, instead of keeping the
  // last hovered option's proof on screen.
  const preview = source.slice(source.indexOf("#preview(index: number): void"), source.indexOf("#hasHover(): boolean"));
  assert.match(preview, /const target = optionPreview\(option\) \? index : -1;/u);
  assert.match(preview, /if \(this\.previewed\[this\.step\] === target\) return;/u);
  assert.match(preview, /this\.previewed = this\.previewed\.map\(\(each, step\) => step === this\.step \? target : each\);/u);
});

test("the preview pane refuses remote media and names the video for assistive tech", () => {
  const preview = source.slice(source.indexOf("#renderPreview(preview: QuestionnairePreview"), source.indexOf("#renderSlider(question: QuestionnaireQuestion"));
  assert.match(preview, /if \(preview\.kind === "image"\) \{\s*if \(!isPreviewImageUrl\(preview\.value\)\) return nothing;/u);
  assert.match(preview, /if \(preview\.kind === "video"\) \{\s*if \(!isPreviewVideoUrl\(preview\.value\)\) return nothing;/u);
  assert.match(preview, /<video[^>]*src=\$\{preview\.value\} aria-label=\$\{`\$\{title\} video`\}>/u);
  assert.match(preview, /<img[^>]*src=\$\{preview\.value\} alt=\$\{title\}/u);
});

test("a card whose caller hides Cancel offers no Cancel button and sends no cancelled answer", () => {
  assert.match(source, /allowCancel: \{ attribute: false \}/u);
  const footer = source.slice(source.indexOf('<footer class="chat-question-panel__footer">'), source.indexOf("/** One proof pane preview"));
  assert.match(footer, /this\.allowCancel\s*\?\s*html`<button type="button" class="btn btn--sm chat-question-panel__skip" @click=\$\{\(\) => this\.#cancel\(\)\}>Cancel<\/button>`\s*:\s*nothing/u);
  const cancel = source.slice(source.indexOf("#cancel(): void {"), source.indexOf("#keydown("));
  assert.match(cancel, /if \(!this\.allowCancel\) return;/u);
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

test("the resolved card draws one confirmed row, with no control left on it", () => {
  const resolved = source.slice(source.indexOf("#renderResolved() {"), source.indexOf("protected override render()"));
  assert.match(resolved, /data-resolved="true"/u, "the stylesheet folds the card on this attribute");
  assert.match(resolved, /<p class="questionnaire-card__resolved" data-testid="question-resolved">/u, "the row carries what was recorded and nothing else");
  assert.doesNotMatch(resolved, /role="status"/u, "the chat dock around the card is the live region that announces it, once");
  assert.match(resolved, /this\.#cancelled \? "Cancelled" : several \? "Answers sent" : "Answer sent"/u,
    "a cancel says so, a card of several questions says so, and one answer says it was sent");
  assert.match(resolved, /several \? \(answered < this\.questions\.length \? `\$\{answered\} of \$\{this\.questions\.length\}` : ""\)/u,
    "a card of several questions adds how many it answered only when one was left blank, never repeating its own label");
  assert.match(resolved, /questionnaire-card__resolved-detail">\$\{recorded\}/u, "what was recorded rides beside it");
  assert.match(resolved, /style=\$\{this\.#resolvedHeight === undefined \? nothing : `--questionnaire-card-height: \$\{this\.#resolvedHeight\}px`\}/u,
    "the fold starts at the height the card was read at");
  assert.doesNotMatch(resolved, /<(button|input|textarea|select|hui-slider)/u, "nothing on it can be pressed or typed into");
  assert.match(source, /this\.#resolvedHeight = this\.querySelector\("form"\)\?\.getBoundingClientRect\(\)\.height;/u,
    "that height is measured once, while the question is still on screen");
  const focused = source.slice(source.indexOf("protected override willUpdate"), source.indexOf("A snapshot re-sends the same card"));
  assert.match(focused, /if \(focused instanceof HTMLElement && this\.contains\(focused\)\) focused\.blur\(\);/u,
    "focus leaves before the card has nothing left to hold it");
  assert.match(focused, /if \(!this\.resolved && this\.#resolvedHeight !== undefined\)/u, "a card whose answer was refused knows it is back");
  assert.match(focused, /this\.#resolvedHeight = undefined;\s*void this\.updateComplete\.then\(\(\) => this\.focusCurrent\(\)\);/u,
    "and the control the operator was on takes the focus the confirmation took away");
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

test("the stylesheet folds a resolved card away, and nothing at all when motion is reduced", () => {
  const cardStyles = readFileSync(new URL("../styles/questionnaire-card.css", import.meta.url), "utf8");
  assert.match(cardStyles, /\.questionnaire-card\[data-resolved\] \{[^}]*max-height: var\(--questionnaire-card-height, 36rem\);[^}]*overflow: hidden;[^}]*animation: questionnaire-card-fold var\(--duration-slow, 300ms\) var\(--ease-out, cubic-bezier\(0\.16, 1, 0\.3, 1\)\) both;/su,
    "the fold runs from the height it was read at, over the shared tokens");
  const keyframes = cardStyles.slice(cardStyles.indexOf("@keyframes questionnaire-card-fold"), cardStyles.indexOf(".questionnaire-card__resolved {"));
  assert.match(keyframes, /100% \{\s*height: 0;\s*max-height: 0;\s*padding-block: 0;\s*border-width: 0;\s*opacity: 0;\s*transform: translateY\(-6px\);/u,
    "it closes to nothing, its padding and border with it, fading as it lifts");
  assert.match(keyframes, /55% \{\s*opacity: 1;\s*\}/u, "the confirmation holds still and readable for most of the fold");
  assert.match(cardStyles, /@media \(prefers-reduced-motion: reduce\) \{\s*\.questionnaire-card\[data-resolved\] \{\s*height: auto;\s*max-height: none;\s*animation: none;/u);
});

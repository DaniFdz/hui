import assert from "node:assert/strict";
import { test } from "vitest";
import { html } from "lit";
import {
  renderBrowserCursor, renderComputerUseCard, renderComputerUseFoot, renderComputerUseNote,
} from "./computer-use.ts";

/** A Lit template's markup, with bound values written out (the same walker `views/home.test.ts` uses). */
function markup(value: unknown): string {
  if (Array.isArray(value)) return value.map(markup).join("");
  if (value && typeof value === "object" && "strings" in value && "values" in value) {
    const template = value as { strings: readonly string[]; values: unknown[] };
    return template.strings.map((part, i) => part + markup(template.values[i])).join("");
  }
  // A directive's arguments, such as `keyed`'s template.
  if (value && typeof value === "object" && "_$litDirective$" in value && "values" in value) {
    return markup((value as { values: unknown[] }).values);
  }
  return ["string", "number", "boolean"].includes(typeof value) ? String(value) : "";
}

const pointer = { left: 42, top: 30, key: 1 };

function chatCard(overrides: Record<string, unknown> = {}): string {
  const page = html`<img src="blob:frame" width="1280" height="800" alt="What the agent's browser shows: Fixture" />
    ${renderBrowserCursor(pointer)}`;
  return markup(
    renderComputerUseCard({
      model: { provider: "anthropic", name: "Opus 4.5" },
      badge: { word: "Working", tone: "info", icon: "spinner" },
      badgeTooltip: "Fixture",
      address: "http://127.0.0.1:5173/",
      addressTooltip: "Fixture",
      ratio: 1.6,
      page,
      onPageClick: () => {},
      pageLabel: "Open Fixture in the browser view",
      foot: renderComputerUseFoot({
        step: { icon: "click", label: "Clicked e12 (button \"Greet\")", busy: true, time: { at: "2026-09-28T09:00:00.000Z", now: Date.parse("2026-09-28T09:00:20.000Z") } },
        controls: html`<button type="button" class="hui-cu__btn">Open browser view</button>`,
      }),
      className: "hui-browser-preview",
      ...overrides,
    }),
  );
}

test("the shared card names the agent, its model, the page and the live status", () => {
  const card = chatCard();
  assert.match(card, /class=hui-cu hui-browser-preview/u);
  assert.match(card, />Browser agent</u, "the agent's name heads the card");
  assert.match(card, /class="hui-cu__model-name">Opus 4\.5</u, "the conversation's model sits beside it");
  assert.match(card, /provider-brand-icon hui-cu__brand data-provider-icon=claude/u, "with its provider's brand mark (anthropic brands as claude)");
  assert.match(card, /role="status"[^>]*>.*hui-cu__spin.*<span class="hui-cu__state-word">Working</u, "the badge names the turn's status");
  assert.match(card, /role="status"[^>]*aria-label=Fixture/u, "the longer status is also the badge's spoken name");
  assert.match(card, /data-hui-tooltip=Fixture/u, "the address bar explains itself with a HUI tooltip");
  assert.doesNotMatch(card, /title=/u, "never a native title attribute");
  assert.match(card, /class="hui-cu__address">http:\/\/127\.0\.0\.1:5173\/</u, "the address bar shows the live URL");
  assert.match(card, /class="hui-cu__mark" aria-hidden="true"><svg/u, "the browser's globe heads the card");
  assert.doesNotMatch(card, /hui-cu__cell|hui-cu__mark--busy/u, "a static globe, never an animated loader");
});

test("a click's pointer draws the arrow with the flag that names the agent", () => {
  const card = chatCard();
  assert.match(card, /<span class="hui-cu__cursor" aria-hidden="true" style=left:42%;top:30%;--hui-cu-x:42/u, "at the pointer's place, as a span: it sits inside the page's button");
  assert.doesNotMatch(card, /<div class="hui-cu__cursor"/u, "never a div inside a button");
  assert.match(card, /class="hui-cu__flag">Browser agent</u, "the flag names the agent below the tip");
  assert.match(card, /class="hui-cu__arrow"/u);
  assert.match(card, /hui-cu__page hui-cu__page--open/u, "the page opens the Work pane view when the host offers it");
  assert.match(card, /aria-label=Open Fixture in the browser view/u);
});

test("the address bar claims a padlock only for an https address", () => {
  assert.match(
    chatCard({ address: "https://example.com/docs" }),
    /hui-cu__glyph" aria-hidden="true"><svg[^>]*><rect x="3\.6" y="7"/u,
    "an https page gets the padlock",
  );
  for (const address of ["http://127.0.0.1:5173/", "about:blank", "file:///tmp/page.html", "No page"]) {
    const card = chatCard({ address });
    assert.doesNotMatch(card, /<rect x="3\.6" y="7"/u, `${address} never shows a padlock`);
    assert.match(card, /hui-cu__glyph" aria-hidden="true"><svg[^>]*><circle cx="8" cy="8" r="5\.8"/u, `${address} shows the neutral page glyph`);
  }
});

test("the footer carries the step, its time and the host's quiet button, and is no live region", () => {
  const card = chatCard();
  assert.match(card, /hui-cu__step hui-cu__step--busy" data-hui-tooltip=Clicked e12/u, "the step shimmers while it runs");
  assert.match(card, /<time datetime=2026-09-28T09:00:00\.000Z>20s ago<\/time>/u);
  assert.match(card, /class="hui-cu__btn">Open browser view<\/button>/u, "the call to action replaces the old icon button");
  assert.doesNotMatch(card, /aria-live/u, "the ticking relative time is not announced; the badge's role=status is");
});

test("a page with nothing to open stays a plain page, not a button", () => {
  const card = chatCard({ onPageClick: undefined, pageLabel: undefined });
  assert.match(card, /<div class="hui-cu__viewport" style=--hui-cu-ratio:1\.6><div class="hui-cu__page" style=aspect-ratio:1\.6>/u,
    "the viewport carries the page's ratio for a host that fits the page to the room left");
  assert.doesNotMatch(card, /hui-cu__page--open/u);
});

test("a handoff badge names whose turn it is, with the hand the card draws for both hosts", () => {
  const yourTurn = chatCard({ badge: { word: "Your turn", tone: "info", icon: "hand" }, badgeTooltip: "Your turn" });
  assert.match(yourTurn, /hui-cu__state hui-cu__state--info" role="status"/u);
  assert.match(yourTurn, /aria-label=Your turn/u);
  assert.match(yourTurn, /hui-cu__state-word">Your turn</u);
  // The hand is a glyph of its own, not the pause or the spinner the other badges draw.
  assert.match(yourTurn, /hui-cu__state[^>]*><svg[^>]*><path d="M5\.4 9\.4V4\.8a1 1 0 0 1 2 0v3\.6"/u, "the badge draws the raised hand");
  assert.match(yourTurn, /<span class="hui-cu__state-word">/u);
  const taken = chatCard({ badge: { word: "You have control", tone: "neutral", icon: "hand" }, badgeTooltip: "You have control" });
  assert.match(taken, /hui-cu__state hui-cu__state--neutral" role="status"/u);
  assert.match(taken, /hui-cu__state-word">You have control</u);
});

test("the operator's own driving step draws the same hand in the footer", () => {
  const card = chatCard({
    foot: renderComputerUseFoot({
      step: { icon: "hand", label: "You have control; the agent waits.", time: { at: "2026-09-28T09:00:00.000Z", now: Date.parse("2026-09-28T09:00:00.000Z") } },
      controls: html`<button type="button" class="hui-cu__btn">I'm done — continue</button>`,
    }),
  });
  assert.match(card, /hui-cu__kind" aria-hidden="true"><svg[^>]*><path d="M5\.4 9\.4V4\.8a1 1 0 0 1 2 0v3\.6"/u);
  assert.match(card, /class="hui-cu__step" data-hui-tooltip=You have control; the agent waits\.>You have control; the agent waits\.</u);
  assert.match(card, /class="hui-cu__btn">I'm done — continue<\/button>/u);
  assert.doesNotMatch(card, /hui-cu__step--busy/u, "the pane cannot know the agent is still working, so the step holds still");
});

test("the hosts slot their own rows in: notices above the window, an extra row under the page", () => {
  const card = chatCard({
    notices: html`<div class="hui-cu__notice" role="status">No new browser frame</div>`,
    extra: html`<div class="hui-cu__notice hui-cu__notice--handoff"><p class="hui-cu__notice-text"><strong>Your turn.</strong> Sign in.</p><button type="button" class="hui-cu__btn">Take over</button></div>`,
  });
  const notice = card.indexOf("No new browser frame");
  const window = card.indexOf("hui-cu__window");
  const page = card.indexOf("hui-cu__page");
  const extra = card.indexOf("Take over");
  const foot = card.indexOf("hui-cu__foot");
  assert.ok(notice >= 0 && notice < window, "the host's notice sits above the browser window");
  assert.ok(extra > page && extra < foot, "the chat's handoff strip sits under the page and above the footer");
  assert.match(card, /<strong>Your turn\.<\/strong> Sign in\./u);
  assert.match(card, /class="hui-cu__btn">Take over<\/button>/u);
});

test("the page the operator drives is a page, not a button, and carries the pane's own input handlers", () => {
  const handler = () => {};
  const card = markup(
    renderComputerUseCard({
      badge: { word: "You have control", tone: "neutral", icon: "hand" },
      address: "https://example.com/docs",
      ratio: 1.6,
      page: html`<img src="blob:frame" width="1280" height="800" alt="Live view of Example" />`,
      interaction: { label: "You have control of the page", down: handler, move: handler, up: handler, cancel: handler, wheel: handler, key: handler, paste: handler, contextMenu: handler },
      foot: renderComputerUseFoot({ note: "View only · the agent controls this browser" }),
      className: "hui-browser-pane__card",
    }),
  );
  assert.match(card, /<div class="hui-cu__page hui-cu__page--driving" style=aspect-ratio:1\.6\s+tabindex="0"\s+aria-label=You have control of the page/u);
  assert.doesNotMatch(card, /hui-cu__page--open/u, "driving a page is never opening it");
  assert.doesNotMatch(card, /<button[^>]*hui-cu__page/u);
  for (const event of ["@pointerdown=", "@pointermove=", "@pointerup=", "@pointercancel=", "@wheel=", "@keydown=", "@paste=", "@contextmenu="]) {
    assert.ok(card.includes(event), `the pane's ${event.slice(1, -1)} handler reaches the page`);
  }
});

test("a card with no step yet shows the pane's muted note instead", () => {
  const card = markup(
    renderComputerUseCard({
      badge: { word: "Paused", tone: "neutral", icon: "pause" },
      address: "No page",
      ratio: 1.6,
      page: html`<span class="hui-cu__empty">The live view is paused.</span>`,
      foot: renderComputerUseFoot({ note: "View only · the agent controls this browser", controls: html`<button type="button" class="hui-cu__btn">Follow agent</button>` }),
    }),
  );
  assert.match(card, /hui-cu__state-word">Paused</u);
  assert.match(card, /class="hui-cu__mark" aria-hidden="true"><svg/u, "even a paused card carries the globe mark");
  assert.doesNotMatch(card, /hui-cu__model/u, "no model, no model row");
  assert.match(card, /hui-cu__address">No page</u, "the address bar says when there is nothing to show");
  assert.match(card, /hui-cu__step--note" data-hui-tooltip=View only · the agent controls this browser/u);
  assert.match(card, /class="hui-cu__btn">Follow agent</u);
  assert.match(card, /The live view is paused\./u, "the page keeps the shared empty message");
  assert.doesNotMatch(card, /aria-label=[^\s>]/u, "a badge with no longer status is named by its own word");
  assert.doesNotMatch(card, /hui-cu__notice/u, "a host with nothing to say slots nothing in");
});

test("the muted note renders as the step it stands in for", () => {
  assert.match(markup(renderComputerUseNote("Waiting")), /hui-cu__step--note" data-hui-tooltip=Waiting>Waiting</u);
});

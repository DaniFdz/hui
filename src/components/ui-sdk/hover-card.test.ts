/**
 * The hover card seam in Node: which card a preview gets, the markup each one draws, and what a close is worth.
 *
 * The library never loads here. Node is below the Popover API floor by itself, and a test that stands the library's card
 * up replaces the one thing this module asks it for — the entry's download — and the floor it reads, both of which
 * `HoverCardEntry` takes from its caller. The card's own DOM is a browser's, so what is proven here is what HUI decides:
 * nothing downloads below the floor, the first open above it draws HUI's own card and starts one download, a failed
 * download leaves that card in place, the two card surfaces draw the same box with the placement HUI's own geometry gives,
 * and the library's card tells a close it started from one HUI started. The templates are read the way `dialog.test.ts`
 * reads its boxes, and the placement and `aria-describedby` maps are driven with plain objects, so nothing in this file
 * needs a DOM library or the library itself.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { nothing } from "lit";
import { test } from "vitest";

import { hovercardPlacement } from "../../lib/hovercard-placement.ts";
import {
  clearDescribed,
  describeAnchor,
  hoverCardId,
  hoverCardMarkup,
  hoverCardPlan,
  HoverCardDismissal,
  HoverCardEntry,
  placeFallback,
  type DescribedAnchor,
  type HoverCardSurfaceOptions,
  type PlacedCard,
} from "./hover-card.ts";

/**
 * A rendered template as a page reads it. Values print the way an attribute or a text node would hold them — a number as
 * quoted as a string, a handler as `fn` — and `nothing` prints as its own name: Lit removes the attribute it is bound to,
 * which is a statement a test can make and an empty string cannot.
 */
function view(value: unknown): string {
  if (value === nothing) return "nothing";
  if (typeof value === "function") return "fn";
  if (typeof value === "string" || typeof value === "number") return JSON.stringify(String(value));
  if (Array.isArray(value)) return value.map(view).join("");
  if (value && typeof value === "object" && "strings" in value && "values" in value) {
    const template = value as { strings: readonly string[]; values: unknown[] };
    return template.strings.map((part, index) => part + view(template.values[index])).join("");
  }
  return value === undefined || value === null ? "" : String(value);
}

/** One card's markup with the template's own line breaks collapsed, so an assertion reads like the tag it draws. */
function markup(mode: "sdk" | "fallback", options: Partial<HoverCardSurfaceOptions> = {}): string {
  return view(hoverCardMarkup(mode, {
    className: "pr-hovercard jira-hovercard",
    id: "pr-hovercard-k3",
    role: "tooltip",
    dataState: "merged",
    ...options,
  })).replace(/\s+/gu, " ");
}

/** The library's content opening tag, on its own: the placement is what the five attributes are read from. */
function contentTag(sdk: string): string {
  const tag = /^<ui-hover-card> <ui-hover-card-content([^>]*)>/u.exec(sdk);
  assert.ok(tag, "the root holds the library's content");
  return tag[1] ?? "";
}

/** An element the two aria helpers can write to, and nothing else of a DOM node. */
function anchor(): DescribedAnchor & { attributes: Map<string, string> } {
  const attributes = new Map<string, string>();
  return {
    attributes,
    setAttribute: (name, value) => void attributes.set(name, value),
    getAttribute: (name) => attributes.get(name) ?? null,
    removeAttribute: (name) => void attributes.delete(name),
  };
}

test("below the overlay floor nothing downloads, and HUI's own card is the card", () => {
  let downloads = 0;
  const entry = new HoverCardEntry({
    aboveFloor: () => false,
    download: () => {
      downloads += 1;
      return Promise.resolve({});
    },
  });
  assert.deepEqual(hoverCardPlan({ aboveFloor: false, loaded: false, loading: false }), { surface: "fallback", download: false });
  assert.deepEqual(entry.plan(), { surface: "fallback", download: false });
  assert.equal(downloads, 0, "a browser below the floor downloads no entry at all");
  // An entry that somehow landed is no surface either: the floor is what decides, not the cache.
  assert.deepEqual(hoverCardPlan({ aboveFloor: false, loaded: true, loading: false }), { surface: "fallback", download: false });
});

test("the first open above the floor draws HUI's card and starts one download, and a landed entry is every later open's", async () => {
  let downloads = 0;
  let land: (() => void) | undefined;
  const entry = new HoverCardEntry({
    aboveFloor: () => true,
    download: () => {
      downloads += 1;
      return new Promise<unknown>((resolve) => { land = () => resolve({}); });
    },
  });
  assert.deepEqual(hoverCardPlan({ aboveFloor: true, loaded: false, loading: false }), { surface: "fallback", download: true });
  assert.deepEqual(entry.plan(), { surface: "fallback", download: true }, "the card an operator opens first is HUI's own");
  assert.equal(downloads, 1, "one entry, asked for the moment a card first opens");

  assert.deepEqual(entry.plan(), { surface: "fallback", download: false }, "a card that opens while it runs waits on the same download");
  assert.equal(downloads, 1, "and never starts a second one");

  land?.();
  await Promise.resolve();
  assert.deepEqual(entry.plan(), { surface: "sdk", download: false }, "once the entry lands, the library draws the card");
  assert.equal(downloads, 1, "and nothing downloads again");
});

test("a download that fails keeps HUI's own card and does not throw, and the next open asks again", async () => {
  let attempts = 0;
  const entry = new HoverCardEntry({
    aboveFloor: () => true,
    download: () => {
      attempts += 1;
      return Promise.reject(new Error("the entry did not load"));
    },
  });
  assert.deepEqual(entry.plan(), { surface: "fallback", download: true });
  // The rejection is the entry's own to swallow: nothing a card does may throw for a chunk a deploy renamed.
  await Promise.resolve();
  assert.deepEqual(entry.plan(), { surface: "fallback", download: true }, "a failed download is not remembered as done");
  assert.equal(attempts, 2, "the next card asks again");
});

test("the library's card carries HUI's placement, and the same card box HUI's own surface draws", () => {
  const sdk = markup("sdk");
  assert.match(sdk, /^<ui-hover-card> <ui-hover-card-content /u, "the content is the root's own part");
  const placement = contentTag(sdk);
  // The five the content is placed by: under the badge, its leading edge pulled in by the inset, the gap clear, and the
  // viewport's padding kept — the numbers `hovercard-placement.ts` places HUI's own card with.
  for (const attribute of ['side="bottom"', 'align="start"', 'side-offset="6"', 'align-offset="-12"', 'collision-padding="12"']) {
    assert.ok(placement.includes(attribute), `<ui-hover-card-content ${attribute}>`);
  }
  // The card is the one box on either surface: its class, id, role and state are written once, inside the content.
  const card = `<div class="pr-hovercard jira-hovercard" id="pr-hovercard-k3" role="tooltip" data-state="merged" ></div>`;
  assert.ok(sdk.endsWith(`${card}</ui-hover-card-content> </ui-hover-card>`), sdk);
  assert.equal(markup("fallback"), card, "HUI's own surface is that same card, portaled by the caller");

  // A card is one box on either surface: a state it has is written onto it, on both.
  assert.ok(sdk.includes('data-state="merged"'), "the library's card with a state carries it");
  assert.ok(markup("fallback").includes('data-state="merged"'), "and so does HUI's own");
  // A card with no state of its own carries none: the binding is `nothing`, which Lit removes, so the rendered template
  // holds no `data-state="…"` on either surface.
  const stateless = markup("sdk", { dataState: undefined });
  assert.equal(stateless.includes('data-state="'), false, "a stateless card draws no data-state");
  assert.equal(markup("fallback", { dataState: undefined }).includes('data-state="'), false);
});

test("HUI's own card is placed by the geometry it has always had", () => {
  const card: PlacedCard = { style: { left: "", top: "", maxHeight: "" }, dataset: {} };
  // The badge `hovercard-placement.test.ts` places from: directly under it, its icon under the badge's icon.
  placeFallback(card, hovercardPlacement(
    { left: 220, top: 100, right: 240, bottom: 120 },
    { width: 340, height: 300 },
    { width: 1440, height: 900 },
  ));
  assert.deepEqual(card.style, { left: "208px", top: "126px", maxHeight: "" });
  assert.deepEqual(card.dataset, { side: "bottom" }, "the gap bridge is drawn from the side the card landed on");

  // A card too tall for the room it has: the side it landed on, and the room it may take instead.
  placeFallback(card, { left: 12, top: 400, side: "top", maxHeight: 280 });
  assert.deepEqual(card.style, { left: "12px", top: "400px", maxHeight: "280px" });
  assert.deepEqual(card.dataset, { side: "top" });

  // A placement with no cap clears the one the last placement left: the card measures itself as it wants to be.
  placeFallback(card, { left: 12, top: 400, side: "top" });
  assert.equal(card.style.maxHeight, "");
});

test("the anchor describes itself by the card while it is open, and not after", () => {
  const badge = anchor();
  describeAnchor(badge, "pr-hovercard-k3");
  assert.equal(badge.attributes.get("aria-describedby"), "pr-hovercard-k3");
  clearDescribed(badge, "pr-hovercard-k3");
  assert.equal(badge.attributes.has("aria-describedby"), false, "a closed card leaves nothing describing the badge");
  // Another card's id is not this card's to take off.
  describeAnchor(badge, "hui-tooltip-other");
  clearDescribed(badge, "pr-hovercard-k3");
  assert.equal(badge.attributes.get("aria-describedby"), "hui-tooltip-other");
});

test("a card's id is its first class and a suffix, as every HUI card has had", () => {
  assert.match(hoverCardId("pr-hovercard jira-hovercard"), /^pr-hovercard-[a-z0-9]+$/u);
  assert.match(hoverCardId("hui-tooltip"), /^hui-tooltip-[a-z0-9]+$/u);
});

/**
 * A dismissal and its two effects, counted: the teardown it runs, and the caller it tells. The library's card is the only
 * thing that knows a close the library started from one HUI started, and it needs no DOM to say so.
 */
function countDismissal(onDismiss?: () => void) {
  const calls = { removed: 0, dismissed: 0 };
  const dismissal = new HoverCardDismissal({
    remove: () => {
      calls.removed += 1;
    },
    onDismiss: () => {
      calls.dismissed += 1;
      onDismiss?.();
    },
  });
  return { dismissal, calls };
}

test("a close the library starts tells the caller once and takes the surface off the page once", () => {
  const { dismissal, calls } = countDismissal();
  assert.equal(dismissal.open, true, "HUI holds the card open");
  assert.equal(dismissal.closed, false);
  // `openchange` with `detail.value === false`: what `openSdkCard` hands the helper.
  dismissal.dismissed();
  assert.deepEqual(calls, { removed: 1, dismissed: 1 });
  assert.equal(dismissal.open, false);
  assert.equal(dismissal.closed, true);
  // The library can fire its close more than once as the root lets go; only the first one is a dismissal.
  dismissal.dismissed();
  assert.deepEqual(calls, { removed: 1, dismissed: 1 });
});

test("a close HUI starts removes without dismissing, and the close the library hears after it is not one either", () => {
  const { dismissal, calls } = countDismissal();
  dismissal.close();
  assert.deepEqual(calls, { removed: 1, dismissed: 0 }, "HUI is the one closing the card, so nothing is handed back");
  assert.equal(dismissal.open, false);
  assert.equal(dismissal.closed, true);
  // Writing the root's own `open = false` makes the library fire the close it would have fired itself.
  dismissal.dismissed();
  assert.deepEqual(calls, { removed: 1, dismissed: 0 });
});

test("a second close of either kind is a no-op", () => {
  const { dismissal, calls } = countDismissal();
  dismissal.close();
  dismissal.close();
  dismissal.dismissed();
  assert.deepEqual(calls, { removed: 1, dismissed: 0 }, "one surface, removed once, and no callback for a close HUI made");
});

test("a dismissal cannot re-enter through an onDismiss that closes the card again", () => {
  let closeAgain: (() => void) | undefined;
  const { dismissal, calls } = countDismissal(() => closeAgain?.());
  closeAgain = () => dismissal.close();
  dismissal.dismissed();
  assert.deepEqual(calls, { removed: 1, dismissed: 1 }, "the callback's own close is a no-op, not a second teardown");
  assert.equal(dismissal.closed, true);
});

/** The two sheets that draw the cards: HUI's own boxes, and the rules the library's surface is mapped back with. They are
 * named from `src/`, which is where this test's own directory sits two levels above. */
const CARD_SHEETS = ["styles/openclaw-shell.css", "styles/ui-sdk-controls.css"];
/** A selector that draws a hover card: HUI's boxes, and the library's parts they are drawn in. */
const CARD_SELECTOR = /(?:\bpr-hovercard\b|\bjira-hovercard\b|\bhui-tooltip\b|\bgithub-embed-hovercard\b|\bui-hover-card\b)/u;
const withoutComments = (source: string) => source.replace(/\/\*[\s\S]*?\*\//gu, "");

test("no hover card rule blurs what is behind it", () => {
  for (const file of CARD_SHEETS) {
    const rules = [...withoutComments(readFileSync(new URL(`../../${file}`, import.meta.url), "utf8")).matchAll(/([^{}]+)\{([^{}]*)\}/gu)]
      .map((match) => ({ selector: (match[1] ?? "").trim(), body: match[2] ?? "" }));
    const card = rules.filter((rule) => CARD_SELECTOR.test(rule.selector));
    assert.ok(card.length > 0, `${file} draws the cards this asserts on`);
    // Each blurred card added composited layers, and in a long chat whole rows stayed blank while scrolling.
    assert.deepEqual(card.filter((rule) => rule.body.includes("backdrop-filter")).map((rule) => rule.selector), []);
  }
});

/** The declarations a rule in `src/styles/ui-sdk-controls.css` sets, by its own selector. */
const sdkRuleBody = (selector: string) => {
  const sheet = withoutComments(readFileSync(new URL("../../styles/ui-sdk-controls.css", import.meta.url), "utf8"));
  const rule = [...sheet.matchAll(/([^{}]+)\{([^{}]*)\}/gu)]
    .find((match) => (match[1] ?? "").trim() === selector);
  assert.ok(rule, `ui-sdk-controls.css draws ${selector}`);
  return (rule[2] ?? "").replace(/\s+/gu, " ");
};

test("a tooltip on the library's surface caps at the measured room and scrolls inside the card", () => {
  const body = sdkRuleBody("ui-hover-card-content > .hui-tooltip");
  // Without the overflow a 1,736-char path painted 106.6px past the card, and the `480px` floor made the same tip 88px
  // shorter than the fallback's own box, so the card jumped between the two surfaces.
  assert.match(body, /(?<![-\w])overflow: auto;/u);
  assert.match(body, /(?<![-\w])max-height: var\(--hui-hovercard-available-height,/u);
  assert.doesNotMatch(body, /480px/u);
});

/**
 * The release tour clip: a team of agents and bots working together. One ask to the Storefront chief becomes two
 * sessions; a Payments session splits a code review across three parallel subagents; the agent hands its PR to Piper,
 * a bot, and answers the reviewer's question Piper brings back; an on-call trigger wakes Owl, who hands a revert to
 * Piper and closes the page; and Scout schedules its own weekday routine and runs it on cue.
 *
 * Every flow is scripted in `provider.ts` already (the bots, teamwork and subagents scenes), so this module
 * holds the scene, its own selectors and pacing, and the fixtures its setup writes into the fresh demo world.
 */
import type { Director, Target } from "./record.ts";
import type { Scene } from "./scenes.ts";

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
/** `Director.pause` scales its input by record.ts's PACE: 5,000 ms of pause is 3.5 s on screen. */
const PACE = 0.7;

/** The two bots the clip follows, named where the scenes' prompts and selectors already do. */
const OFFICER = "Owl";
const SHEPHERD = "Piper";

/** The listener trigger's webhook path, filled by the scene's setup. */
let pagesHook = "";
/** The Storefront group chief's name on the roster, filled by the scene's setup. */
let storefrontChief = "";
/** The Payments review session the clip opens, filled by the scene's setup. */
let reviewSessionId = "";

/** Waits until a caption has been on screen for at least `seconds` of recorded time: `pause` scales by PACE. */
async function captionHeld(d: Director, since: number, seconds: number) {
  const left = seconds - (d.clock() - since);
  if (left > 0) await d.pause((left / PACE) * 1_000);
}

/** Sets a caption and answers the recorded time it landed, so `captionHeld` can pace its hold. */
async function showCaption(d: Director, text: string): Promise<number> {
  await d.caption(text);
  return d.clock();
}

/** Moves the cursor onto a click target and answers once the glide is done: no press, for a field the scene types
 * into, or a spot to rest the cursor. */
async function pointAt(d: Director, target: Target | { x: number; y: number }) {
  await d.move(target);
}

/** Moves the cursor onto a field and types into it a few characters at a time, a readable pace that still keeps the
 * clip moving; the field is focused directly and checked for the whole text before the scene goes on. */
async function typeIn(d: Director, target: Target, text: string) {
  await pointAt(d, target);
  await d.stage(`window.found?.focus()`);
  const read = () => d.stage<{ value: string; focused: boolean }>(`(() => {
    const element = window.found;
    const active = element?.ownerDocument?.activeElement;
    return {
      value: element?.isContentEditable ? element.innerText ?? element.textContent ?? "" : String(element?.value ?? ""),
      focused: Boolean(element) && (element === active || element.contains?.(active)),
    };
  })()`);
  const before = await read();
  for (let index = 0; index < text.length; index += 3) {
    await d.send("Input.insertText", { text: text.slice(index, index + 3) });
    await d.pause(60);
  }
  const after = await read();
  const normalize = (value: string) => value.replace(/\s+/gu, " ").trim();
  if (!after.focused || after.value === before.value || !normalize(after.value).includes(normalize(text))) {
    throw new Error(`Typing "${text}" did not reach the field: ${JSON.stringify({ before, after })}`);
  }
}

/** How many nodes a selector matches in HUI's own document. */
async function countIn(d: Director, selector: string): Promise<number> {
  return d.stage<number>(`document.getElementById("app").contentDocument?.querySelectorAll(${JSON.stringify(selector)}).length ?? 0`);
}

/** Parks the cursor over the window's chrome, off the page: a hover there leaves the content, so no tooltip is left over
 * the beat being filmed. */
async function park(d: Director) {
  await d.move({ x: -40, y: -20 });
  await d.pause(400);
}

/** Waits for the screen to catch up with the DOM: a capture makes the renderer draw the settled state. */
async function caughtUp(d: Director) {
  await d.send("Page.captureScreenshot", { format: "jpeg", quality: 20 });
}

/** Waits until the camera has finished moving, so the frame held next shows the move's settled picture. */
async function cameraRested(d: Director) {
  await d.stage(`(() => {
    const camera = document.getElementById("camera");
    void getComputedStyle(camera).transform;
    return Promise.all(camera.getAnimations().map((animation) => animation.finished.catch(() => undefined)));
  })()`);
  await d.stage(`new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 80))))`);
}

/** Waits until a target has left the screen: the view removes the working row when a run settles. */
async function gone(d: Director, target: Target, timeout = 60_000) {
  const deadline = Date.now() + timeout;
  while (await d.find(target)) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${JSON.stringify(target)} to go`);
    await sleep(100);
  }
}

/** Opens the chat's Run status panel when the run left it shut. */
async function openRunStatus(d: Director) {
  await d.waitFor({ css: ".chat-run-status__trigger" }, 30_000);
  if (!(await d.find({ css: ".chat-run-status__panel" }))) {
    await d.click({ css: ".chat-run-status__trigger" });
    // Web Awesome closes a popover whose open it did not see a press inside, and this stage's synthesized press is not
    // that; its own open state is the shipped panel's, so the demo sets it when the pointer path left it shut.
    if (!(await d.find({ css: ".chat-run-status__panel" }))) {
      const opened = await d.stage<boolean>(`(() => {
        const trigger = document.getElementById("app").contentDocument.querySelector(".chat-run-status__trigger");
        const popover = trigger?.ownerDocument.getElementById(trigger.id.replace(/-trigger$/, "-panel-surface"));
        if (popover) popover.open = true;
        return Boolean(popover);
      })()`);
      if (!opened) throw new Error("The Run status trigger owns no popover to open.");
    }
  }
  await d.waitFor({ css: ".chat-run-status__panel" }, 10_000);
}

/** Closes the Run status panel: a card in the transcript behind it would lose its right side. Escape leaves the panel
 * the way its close control does; when the popover keeps it, the control is clicked. */
async function closeRunStatus(d: Director) {
  if (!(await d.find({ css: "[data-testid='run-status-head-close']" }))) return;
  await d.press("Escape");
  await d.pause(220);
  if (!(await d.find({ css: ".chat-run-status__trigger[aria-expanded='false']" }))) {
    if (await d.find({ css: "[data-testid='run-status-head-close']" })) await d.click({ css: "[data-testid='run-status-head-close']" });
  }
  await d.waitFor({ css: ".chat-run-status__trigger[aria-expanded='false']" }, 10_000);
  await d.pause(400);
}

/** Holds a caption for its full time and then leaves the camera's zoom: the move out plays under the caption, so its
 * 700 ms still count as reading time. */
async function holdThenZoomOut(d: Director, since: number, seconds: number) {
  await captionHeld(d, since, Math.max(0, seconds - 0.75));
  await d.zoom();
  await d.caption();
}

/** Opens a finished batch's folded helper rows, so their bars are on screen. */
async function unfoldHelpers(d: Director) {
  if (await d.find({ css: ".chat-run-status__success:not([open]) > summary" })) {
    await d.click({ css: ".chat-run-status__success:not([open]) > summary" });
    await d.pause(300);
  }
}

/** Waits until Run status draws one folded Agent Monitor bar for each reviewer the run spawned, and they are visible. */
async function helperBars(d: Director, expected: number, timeout = 60_000) {
  const deadline = Date.now() + timeout;
  for (;;) {
    await unfoldHelpers(d);
    const bars = await countIn(d, "hui-subagent-monitor .hui-subagent-monitor__bar");
    const visible = await d.find({ css: "hui-subagent-monitor .hui-subagent-monitor__bar" });
    if (bars === expected && visible) return;
    if (Date.now() > deadline) throw new Error(`Run status drew ${bars} helper bars, not the ${expected} reviewers.`);
    await sleep(120);
  }
}

export const tourScene: Scene = {
  name: "tour",
  chapter: "Agents working together",
  viewport: [1280, 720],
  path: "/bots",
  // The fresh demo world seeds its own ungrouped Captain before the scene's setup archives it: its row on the roster is
  // what proves the Bots route and its list are loaded before recording starts.
  ready: { css: ".bot-row__name", text: "Captain" },
  /** The team the clip walks is alive before recording starts: Scout, Piper, Pixel and Owl, the Storefront group's Captain,
   * Owl's pages listener and the note Scout remembers. The seeded ungrouped Captain is archived (never deleted), the way
   * the bots clip leaves the roster its own. */
  async setup({ api, director }) {
    try {
      const { bots } = await api("GET", "/__hui/bots");
      const seeded = (bots as { id: string; title?: string; group?: string }[]).find((entry) => entry.title === "Captain" && !entry.group);
      if (seeded) await api("DELETE", `/__hui/bots/${seeded.id}`);
    } catch (error) {
      process.stderr.write(`The seeded Captain stayed on the roster: ${error instanceof Error ? error.message : String(error)}\n`);
    }
    const soul = (who: string) => `# Who I am\n${who} Short answers, always with the next step.\n`;
    const { bot: scout } = await api("POST", "/__hui/bots", { name: "Scout", title: "Release captain", avatar: { shape: "blob", color: "#5b8cff" }, soul: soul("Scout, the team's release captain.") });
    await api("POST", "/__hui/bots", { name: SHEPHERD, title: "PR shepherd", avatar: { shape: "blob", color: "#34c38f" }, soul: soul("Piper, who watches pull requests until they merge.") });
    await api("POST", "/__hui/bots", { name: "Pixel", title: "Design reviewer", avatar: { shape: "heart", color: "#ff7a6b", ears: "cat" }, soul: soul("Pixel, who reviews UI changes.") });
    const { bot: owl } = await api("POST", "/__hui/bots", { name: OFFICER, title: "On-call SRE", avatar: { emoji: "🦉" }, soul: soul("Owl, the on-call SRE for payments.") });
    // The Storefront group's Captain, which the gateway seeded with the group before the clip.
    const { bots: roster } = await api("GET", "/__hui/bots");
    const chief = (roster as { id: string; name: string; group?: string }[]).find((entry) => entry.group === "Storefront");
    if (!chief) throw new Error("The Storefront group has no Captain");
    storefrontChief = chief.name;
    const { hook } = await api("POST", `/__hui/bots/${owl.id}/triggers`, {
      name: "Pages", source: "listener", filter: { match: { field: "fields.channel", op: "equals", value: "payments-oncall" } },
      prompt: "Investigate this page. Hand any code fix to @piper.", cooldownSeconds: 0,
    });
    pagesHook = hook.path;
    await api("POST", pagesHook, { events: [] });
    // Scout's own chat holds a note and its answer, so the release captain has context before the routine beat.
    await api("POST", `/__hui/bots/${scout.id}/messages`, { text: "Heads-up: refunds roll out to 10% of stores on Monday, and Priya owns the rollback.", wait: true });
    const snapshot = await api("GET", "/__hui/sessions") as { groups: { sessions: { id: string; title: string }[] }[] };
    const review = snapshot.groups.flatMap((group) => group.sessions).find((session) => session.title === "Retry-safe webhooks");
    if (!review) throw new Error("The demo world has no Payments review session to film.");
    reviewSessionId = review.id;
    // The clip opens on the Storefront chief's chat, never on the empty Bots overview: the roster rows arrive first,
    // then the chief's row opens its chat, and the cursor leaves the page before recording starts.
    await director.waitFor({ css: ".bot-row__name", text: OFFICER }, 30_000);
    await director.waitFor({ css: ".bot-row__name", text: storefrontChief }, 30_000);
    await director.click({ css: ".bot-row__name", text: storefrontChief });
    await director.waitFor({ css: ".cm-content[aria-label='Message']" }, 60_000);
    await director.move({ x: -40, y: -20 });
  },
  async run({ director: d, api }) {
    const startedAt = d.clock();
    const stamp = (label: string) => { if (process.env["HUI_DEMO_TOUR_TIMING"]) process.stderr.write(`tour ${label} @${(d.clock() - startedAt).toFixed(2)}s\n`); };

    // ── Opening: the chief's chat is already open with the team's roster beside it, so the opening frame is the
    // workspace the team runs in, never the empty Bots overview. Setup clicked the row before recording started.
    await d.waitFor({ css: ".bot-row__name", text: OFFICER }, 30_000);
    await showCaption(d, "Meet your agent team");
    await d.pause(5_800);
    await d.caption();

    // ── Beat 1: the Storefront chief takes one ask and starts two sessions, one brief each.
    const composer: Target = { css: ".cm-content[aria-label='Message']" };
    await d.waitFor(composer, 60_000);
    await typeIn(d, composer, "Start the orders CSV export and the flaky checkout test fix");
    const capAsk = await showCaption(d, "One ask becomes two sessions");
    await d.press("Enter");
    await d.waitFor({ css: ".bot-work__link", contains: "Orders CSV export" }, 120_000);
    await d.waitFor({ css: ".bot-work__link", contains: "Flaky checkout test" }, 60_000);
    await d.waitFor({ contains: "Two sessions are up" }, 60_000);
    await gone(d, { css: ".chat-group--working" }, 30_000);
    stamp("chief");
    // The caption stays a moment over the finished reply and the two work rows it names.
    await captionHeld(d, capAsk, 4.3);

    // ── Beat 2: three reviewers run in parallel from the Payments webhook session; Run status shows all three, one
    // opened to its lane and steps, then the parent's verdict table once they finish.
    await d.caption();
    await d.click({ label: "Agents" });
    await typeIn(d, { placeholder: "Search sessions" }, "Retry-safe");
    await d.click({ css: "a", contains: "Retry-safe webhooks" });
    await d.waitFor({ contains: "Tests cover duplicates" }, 60_000);
    // The seeded session's record still names the seeded model the demo has no provider for, and a subagent inherits
    // its parent's model: point the session at the demo's own model before asking for the parallel review.
    const settings = await api("GET", "/__hui/settings");
    const primary = String(settings["models"]?.primary ?? "");
    const cut = primary.indexOf("/");
    if (cut > 0) await api("POST", `/__hui/sessions/${reviewSessionId}/model`, { provider: primary.slice(0, cut), modelId: primary.slice(cut + 1) });
    stamp("review-open");
    await typeIn(d, composer, "Review PR #142 before we merge: security, performance and test coverage, in parallel");
    const capParallel = await showCaption(d, "Three subagents, working in parallel");
    await d.press("Enter");
    await openRunStatus(d);
    await helperBars(d, 3);
    await d.click({ css: "hui-subagent-monitor .hui-subagent-monitor__bar" });
    await d.waitFor({ css: "hui-subagent-monitor .hui-subagent-monitor" }, 10_000);
    const opened = await countIn(d, "hui-subagent-monitor .hui-subagent-monitor");
    if (opened !== 1) throw new Error(`Run status opened ${opened} Agent Monitor cards, not the one it clicked.`);
    stamp("monitors");
    await d.zoom({ css: ".chat-run-status__panel" }, 1.32);
    await cameraRested(d);
    await caughtUp(d);
    await d.pause(2_000);
    await captionHeld(d, capParallel, 3.6);
    await d.zoom();
    await closeRunStatus(d);
    await d.caption();
    stamp("verdict-wait");
    await d.cut(async () => {
      await d.waitFor({ contains: "I'd fix the ownership check before merging." }, 120_000);
      await gone(d, { css: ".chat-group--working" }, 60_000);
      await caughtUp(d);
    });
    stamp("verdict");
    const verdict: Target = { css: "[data-testid='message-row']", contains: "All three reviews are in" };
    await d.waitFor(verdict, 15_000);
    const capVerdict = await showCaption(d, "Three reviews, one verdict");
    await d.zoom(verdict, 1.3);
    await cameraRested(d);
    await caughtUp(d);
    await holdThenZoomOut(d, capVerdict, 3.9);

    // ── Beat 3: the agent opens the PR and asks @piper to watch it; Piper brings back Lee's question and the agent
    // answers through Piper.
    await typeIn(d, composer, "Open the PR, and ask @piper to watch it until it merges");
    const capHandoff = await showCaption(d, "Agents hand work to bots");
    await d.press("Enter");
    await d.waitFor({ css: ".chat-handoff" }, 30_000);
    stamp("handoff");
    await d.zoom({ css: ".chat-handoff" }, 1.3);
    await cameraRested(d);
    await caughtUp(d);
    await holdThenZoomOut(d, capHandoff, 3.6);
    await d.cut(async () => {
      await d.waitFor({ css: ".chat-group--peer", contains: "Lee asks" }, 30_000);
      await caughtUp(d);
    });
    stamp("question");
    const capQuestion = await showCaption(d, `${SHEPHERD} brings the question back`);
    await d.zoom({ css: ".chat-group--peer", contains: "Lee asks" }, 1.3);
    await cameraRested(d);
    await caughtUp(d);
    await d.waitFor({ contains: "Answered Lee through Piper" }, 30_000);
    stamp("answered");
    await holdThenZoomOut(d, capQuestion, 3.7);

    // ── Beat 4: Owl's Pages trigger wakes it on a page; Owl tags Piper to revert the bad deploy, Piper reports back
    // and Owl closes the page.
    await d.click({ css: "a[aria-label^='Bots']" });
    await d.click({ css: ".bot-row__name", text: OFFICER });
    await d.waitFor({ css: "section[aria-labelledby$='overview-triggers']", contains: "Pages" }, 30_000);
    stamp("owl");
    const capTrigger = await showCaption(d, "Triggers wake a bot on events");
    await d.zoom({ css: "section[aria-labelledby$='overview-triggers']" }, 1.3);
    await cameraRested(d);
    await caughtUp(d);
    await holdThenZoomOut(d, capTrigger, 3.6);
    await api("POST", pagesHook, { events: [{
      id: "page-4821", summary: "High error rate on POST /refunds", fields: { channel: "payments-oncall" },
      details: "payments-api: 12% of POST /refunds requests failed in the last 5 minutes (normally 0.1%). Started 14:02.",
    }] });
    await d.waitFor({ contains: "Investigate this page" }, 15_000);
    stamp("page");
    const capPage = await showCaption(d, "A page wakes Owl, who tags Piper");
    await d.waitFor({ css: ".chat-handoff" }, 30_000);
    stamp("owl-handoff");
    await captionHeld(d, capPage, 3.7);
    await d.caption();
    await d.cut(async () => {
      await d.waitFor({ css: ".chat-group--peer", contains: "Reverted" }, 30_000);
      await d.waitFor({ contains: "Closing the page" }, 30_000);
      await caughtUp(d);
    });
    stamp("reverted");
    const capFixed = await showCaption(d, "Bots fix it together");
    // Frame Piper's revert and Owl's closing line together: the pair sits above the caption pill at one gentle zoom.
    const peer = await d.find({ css: ".chat-group--peer", contains: "Reverted" });
    const closing = await d.find({ contains: "Closing the page" });
    if (!peer || !closing) throw new Error("The revert's report or Owl's closing line is not on screen.");
    const top = Math.min(peer.y, closing.y);
    const bottom = Math.max(peer.y + peer.height, closing.y + closing.height);
    const factor = Math.min(1.34, Math.max(1.2, 480 / Math.max(1, bottom - top)));
    await d.zoom({ x: peer.x + Math.min(peer.width / 2, 420), y: (top + bottom) / 2 }, factor);
    await cameraRested(d);
    await caughtUp(d);
    await holdThenZoomOut(d, capFixed, 3.7);

    // ── Beat 5: Scout sets up its own weekday routine, and runs it on cue; the digest knows what it was told earlier.
    await d.click({ css: "a[aria-label^='Bots']" });
    await d.click({ css: ".bot-row__name", text: "Scout" });
    await d.waitFor(composer, 60_000);
    const capRoutine = await showCaption(d, "Bots schedule their own routines");
    await typeIn(d, composer, "Every weekday at 9, post a digest of open PRs and today's rollouts");
    await d.press("Enter");
    await d.waitFor({ css: ".bot-overview__name", text: "Morning digest" }, 30_000);
    stamp("routine");
    await captionHeld(d, capRoutine, 3.6);
    const capRun = await showCaption(d, "Weekdays at 9:00, on cue");
    await d.click({ css: ".bot-overview__name", text: "Morning digest" });
    await d.waitFor({ label: "Run now: Morning digest" }, 15_000);
    await d.waitFor({ contains: "0 9 * * 1-5" }, 15_000);
    await d.click({ label: "Run now: Morning digest" });
    await d.waitFor({ contains: "Nothing is blocked" }, 60_000);
    stamp("digest");
    await captionHeld(d, capRun, 3.6);
    await d.pause(2_000);
    await d.caption();

    // ── Outro: back on the chief's chat, its two work rows beside the roster, never the empty Bots overview.
    await d.click({ css: ".bot-row__name", text: storefrontChief });
    await d.waitFor(composer, 60_000);
    await d.waitFor({ css: ".bot-work__link", contains: "Orders CSV export" }, 30_000);
    await d.waitFor({ css: ".bot-work__link", contains: "Flaky checkout test" }, 30_000);
    await d.waitFor({ contains: "Two sessions are up" }, 30_000);
    const capOut = await showCaption(d, "A team that works together");
    // The cursor leaves the rail under the closing line, so no tooltip hangs over the last frames.
    await park(d);
    await captionHeld(d, capOut, 4.06);
    await d.caption();
    // The recorder holds the closing picture a beat on its own past the last pause: with it, the wide frame stays
    // caption-free for about two seconds.
    await d.pause(2_200);
  },
};

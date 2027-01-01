import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "vitest";
import { botCallsLabel, botModelLabel, botTaggingLabel } from "./bot-settings.ts";
import { renderBotPanel, renderBotRoster, renderBotsBoard, type BotPanelProps, type BotRosterProps } from "./bots.ts";
import { buildBotsBoard } from "../lib/bots/board.ts";
import type { RunStatusProps } from "./chat/run-status.ts";
import type { WatcherActivityProps } from "./chat/watcher-activity.ts";
import type { BotView } from "../lib/bots/bots.ts";
import type { AgentTreeNode } from "../lib/agent-tree.ts";
import { botWorkQueue, botWorkQueues, EMPTY_WORK_QUEUE } from "../lib/bots/work-queue.ts";
import type { SessionGoal, SessionGroup, SessionView } from "../api/sessions.ts";
import type { AutomationRun } from "../api/schema/automation.ts";
import { formatTimestamp } from "./settings-automation.ts";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const between = (source: string, start: string, end: string) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));

/** Every `@media` block in a stylesheet, with its prelude and its own balanced body: one block may hold several rules. */
function mediaBlocks(css: string): Array<{ prelude: string; body: string }> {
  const blocks: Array<{ prelude: string; body: string }> = [];
  for (const match of css.matchAll(/@media([^{]+)\{/gu)) {
    const prelude = match[1];
    assert.ok(prelude, "a @media block names its media");
    let depth = 1;
    let end = match.index + match[0].length;
    while (end < css.length && depth > 0) {
      if (css[end] === "{") depth += 1;
      else if (css[end] === "}") depth -= 1;
      end += 1;
    }
    blocks.push({ prelude: prelude.trim(), body: css.slice(match.index + match[0].length, end - 1) });
  }
  return blocks;
}

function markup(value: unknown): string {
  if (Array.isArray(value)) return value.map(markup).join("");
  if (value && typeof value === "object" && "strings" in value && "values" in value) {
    const template = value as { strings: readonly string[]; values: unknown[] };
    return template.strings.map((part, i) => part + markup(template.values[i])).join("");
  }
  if (value && typeof value === "object" && "_$litDirective$" in value && "values" in value) {
    const [items, , template] = (value as { values: unknown[] }).values;
    // repeat(items, key, template) renders each item; other directives show their arguments.
    return typeof template === "function" ? [...items as Iterable<unknown>].map((item) => markup(template(item))).join("") : markup((value as { values: unknown[] }).values);
  }
  return typeof value === "string" || typeof value === "number" ? String(value) : "";
}

test("routines and overview Activity explain retries and intervention without hiding the error", () => {
  const run: AutomationRun = {
    id: "r1", taskId: "t1", taskName: "Digest", sessionId: "s1", status: "queued", source: "scheduled",
    createdAt: "2026-10-18T08:00:00.000Z", attempt: 1, retryAt: "2026-10-18T08:00:30.000Z", error: "Worker is offline",
  };
  // Only the two pages under test read these states; the other pages' actions are not invoked.
  const props = {
    id: "bot-panel", view: "routines", width: 400, timezone: "UTC",
    bot: { id: "b1", name: "Ada", handle: "ada", sessionId: "s1", cwd: "/bots/b1", status: "idle" },
    routines: { automation: { scheduler: { enabled: true, activeRuns: 0, nextWakeAt: run.retryAt }, tasks: [], runs: [run] } },
    triggers: { state: { list: { triggers: [], runs: [] } } },
    settings: { models: [], call: { defaultVoice: "supertonic-F2", defaultLanguage: "en" } },
    usage: { botId: "", error: "" },
    work: { queue: EMPTY_WORK_QUEUE, expanded: false, onToggle: () => {} },
    onOpenSession: () => {},
  } as unknown as BotPanelProps;
  for (const view of ["routines", "overview"] as const) {
    const retryPage = markup(renderBotPanel({ ...props, view }));
    assert.match(retryPage, /Retry scheduled/);
    assert.match(retryPage, /Attempt 1 · Next retry/);
    assert.ok(retryPage.includes(formatTimestamp(run.retryAt)));
    assert.match(retryPage, /Worker is offline/);
    assert.doesNotMatch(retryPage, /A run is in progress/);
  }
  Object.assign(run, { status: "failed", retryAt: undefined, error: "Interrupted while running", failure: { kind: "interrupted", needsAttention: true } });
  for (const view of ["routines", "overview"] as const) {
    const failedPage = markup(renderBotPanel({ ...props, view }));
    assert.match(failedPage, /Needs attention/);
    assert.match(failedPage, /Check the chat for actions already taken before running again/);
    assert.match(failedPage, /Interrupted while running/);
    assert.doesNotMatch(failedPage, /Next retry/);
  }
});

test("the overview totals a bot's cost, its memory summaries' included, and lists the cost per model under it", () => {
  const props = {
    id: "bot-panel", view: "overview", width: 400, timezone: "UTC",
    bot: { id: "b1", name: "Ada", handle: "ada", sessionId: "s1", cwd: "/bots/b1", status: "idle", memory: { usage: { cost: 0.5 } } },
    routines: { automation: { scheduler: { enabled: true, activeRuns: 0 }, tasks: [], runs: [] } },
    triggers: { state: { list: { triggers: [], runs: [] } } },
    settings: { models: [], call: { defaultVoice: "supertonic-F2", defaultLanguage: "en" } },
    usage: { botId: "b1", error: "", usage: { sessions: 3, costUsd: 1.254, unavailable: [], models: [{ model: "openai/mini", tokens: 90, costUsd: 0.004 }, { model: "anthropic/opus", tokens: 9, costUsd: 1.25 }] } },
    work: { queue: EMPTY_WORK_QUEUE, expanded: false, onToggle: () => {} },
    onOpenSession: () => {},
  } as unknown as BotPanelProps;
  const page = markup(renderBotPanel(props));
  assert.match(page, /<summary[^>]*>.*Total.*\$1\.75/su);
  assert.match(page, /anthropic\/opus.*\$1\.25.*openai\/mini.*<\$0\.01/su);
  assert.match(page, />Memory summaries<.*\$0\.50/su);
  assert.doesNotMatch(page, /Memory summaries, since HUI started/u);
  assert.match(page, /Includes 2 subagents/);
  const remote = markup(renderBotPanel({ ...props, bot: { ...props.bot, worker: { id: "w", name: "Box" } } }));
  assert.match(remote, /cost is kept on Box/);
  assert.doesNotMatch(remote, /Total/);
  const unreported = markup(renderBotPanel({ ...props, bot: { ...props.bot, memory: undefined }, usage: { ...props.usage, usage: { ...props.usage.usage!, costUsd: null, unavailable: ["s2: Durable store unavailable"] } } }));
  assert.match(unreported, /Not reported/);
  assert.match(unreported, /One session's cost could not be read/);
  assert.match(markup(renderBotPanel({ ...props, usage: { ...props.usage, botId: "other" } })), /Reading cost…/);
});

test("a bot shows its face, or its emoji while it has one, always decorative beside its name in text", () => {
  const source = read("./bots.ts");
  const avatar = between(source, "export function renderBotAvatar(", "function activityBadge(");
  assert.match(avatar, /const look = botLook\(bot\);/u);
  assert.match(avatar, /if \(look\.kind === "emoji"\)/u, "an emoji wins until someone switches the bot to its face");
  assert.match(avatar, /class="bot-avatar bot-avatar--\$\{size\} bot-avatar--emoji"[^>]*aria-hidden="true"/u);
  assert.match(avatar, /class="bot-avatar bot-avatar--\$\{size\} bot-avatar--face" aria-hidden="true"><hui-bot-face size=\$\{size\} shape=\$\{look\.shape\} ears=\$\{look\.ears \?\? ""\} \.color=\$\{look\.color\}/u);
  assert.match(avatar, /\.seed=\$\{look\.seed\} state=\$\{options\.state \?\? "idle"\} \.level=\$\{options\.level\}/u);
  assert.doesNotMatch(source, /botAvatar\(|initial/u, "the letter avatar is gone");
  // The letter avatar carried a `data-tone` of its own; `data-tone` now belongs to a session's status word, so the guard
  // checks the avatar it draws instead of the whole file.
  assert.doesNotMatch(avatar, /data-tone=/u, "the avatar draws no tone attribute");
});

test("roster rows: a finished turn unread is a green dot, a resting bot sleeps, a working one has no badge, the open one is awake", () => {
  const bot = (id: string, status: BotView["status"], unread: boolean, lastMessage = "2026-10-19T09:00:00.000Z") => ({
    id, name: id, handle: id, sessionId: `s-${id}`, cwd: `/bots/${id}`, createdAt: lastMessage, updatedAt: lastMessage, status, unread, soul: false, routines: 0,
  } as BotView);
  const bots = [
    bot("done", "idle", true, "2026-10-19T09:04:00.000Z"),
    bot("asleep", "idle", false, "2026-10-19T09:03:00.000Z"),
    bot("working", "running", true, "2026-10-19T09:02:00.000Z"),
    bot("open", "idle", false, "2026-10-19T09:01:00.000Z"),
  ];
  const page = markup(renderBotRoster({ bots, query: "", showHidden: false, showArchived: false, activeBotId: "open", menuFor: "", pendingId: "", now: Date.parse("2026-10-19T09:05:00.000Z") } as unknown as BotRosterProps, { navigate: () => {}, dialog: () => {} }));
  const row = (id: string) => page.slice(page.indexOf(`data-bot-id=${id}`), page.indexOf("</a>", page.indexOf(`data-bot-id=${id}`)));
  const badges = (id: string) => [...row(id).matchAll(/bot-avatar__badge--(\w+)/gu)].map((match) => match[1]);
  assert.deepEqual(badges("done"), ["done"]);
  assert.match(row("done"), /state=idle/u);
  assert.deepEqual(badges("asleep"), ["sleeping"]);
  assert.match(row("asleep"), /state=sleeping/u);
  assert.deepEqual(badges("working"), []);
  assert.match(row("working"), /state=thinking/u);
  assert.deepEqual(badges("open"), []);
  assert.match(row("open"), /state=idle/u);
  assert.doesNotMatch(page, /sidebar-session-unread-dot/u, "the green dot is the row's one unread mark");
  assert.match(read("./bots.ts"), /renderBotAvatar\(bot, "sm", \{ state: "offline" \}\)/u, "archived bots show offline");
});

test("the Settings page's Look is Face (shape and color) or Emoji, as native radio groups, each choice saved on its own", () => {
  const source = read("./bot-settings.ts");
  const look = between(source, "function renderLook(", "/** Name, title and look, edited in place");
  assert.match(look, /<details class="settings-row bot-setting bot-look" data-setting="look">/u, "a row that opens into the editor");
  assert.match(look, /\$\{props\.face\(avatar\)\}/u, "the face as it will look, a pending choice included");
  assert.match(look, /role="radiogroup" aria-label="Look"/u);
  assert.match(look, /\[\["face", "Face"\], \["emoji", "Emoji"\]\]/u);
  assert.match(look, /if \(value === "face" && botSettingOf\(bot, "emoji"\)\) props\.onChange\("emoji", ""\);/u, "Face clears the emoji");
  assert.match(look, /role="radiogroup" aria-label="Shape"/u);
  assert.match(look, /aria-label=\$\{BOT_FACE_SHAPE_LABELS\[option\]\}/u, "each shape is named");
  assert.match(look, /@change=\$\{\(\) => props\.onChange\("shape", option\)\}/u);
  assert.match(look, /role="radiogroup" aria-label="Color"/u);
  assert.match(look, /@change=\$\{\(\) => props\.onChange\("color", entry\.hex\)\}/u);
  assert.match(look, /Custom \$\{custom\}/u, "a color set through the API stays choosable");
  assert.match(look, /name="emoji" type="text" maxlength="16"/u);
  assert.match(look, /onTextKeydown\(event, "emoji", props\)/u, "an emoji saves on Enter or blur");
  const css = readFileSync(new URL("../styles/bots.css", import.meta.url), "utf8");
  assert.match(css, /\.bot-look:has\(\.bot-look__kind input\[value="emoji"\]:checked\) \.bot-look__face \{ display: none; \}/u, "Emoji shows its field before one is saved");
});

test("the chat's header and empty chat show the open chat's state; the large face follows the pointer there", () => {
  const source = read("./home.ts");
  assert.match(source, /class="agent-chat__empty bot-chat-empty" data-face-stage>\$\{renderBotAvatar\(props\.bot\.bot, "lg", \{ state: botFaceState\(props\) \}\)\}/u);
  assert.match(source, /renderBotAvatar\(bot\.bot, "md", \{ state: face \}\)/u);
  const state = between(source, "function botFaceState(", "/** A bot's chat names the bot");
  assert.match(state, /question: Boolean\(props\.question\)/u);
  assert.match(state, /memoryWaiting: Boolean\(props\.bot\?\.bot\.memory\?\.waiting\)/u);
  assert.match(state, /toolRunning: props\.streaming && hasRunningTool\(props\.transcript\)/u);
  assert.match(state, /failed: Boolean\(props\.runError\)/u);
});

test("faces are decorative, pause when unseen and keep still under reduced motion", () => {
  const component = read("../components/bot-face.ts");
  assert.match(component, /this\.setAttribute\("aria-hidden", "true"\);/u);
  assert.match(component, /<svg class="bot-face" viewBox=\$\{faceViewBox\(VIEW_BOX\[size\], ears\?\.top\)\} focusable="false" aria-hidden="true"/u);
  assert.match(component, /const active = this\.#connected && !prefersReducedMotion\(\) && \(typeof document === "undefined" \|\| !document\.hidden\) && onScreen\.get\(this\) !== false;/u);
  assert.match(component, /this\.toggleAttribute\("data-paused", this\.#connected && !active\);/u);
  assert.match(component, /document\.addEventListener\("visibilitychange", notifyAll\)/u);
  assert.match(component, /new IntersectionObserver\(/u, "one observer for every face");
  const styles = read("../styles/bot-face.css");
  assert.match(styles, /hui-bot-face\[data-paused\] :is\(\.fx, \.bot-face__shadow, \.bot-face__thoughts circle\) \{ animation-play-state: paused; \}/u);
  const reduced = styles.slice(styles.indexOf("@media (prefers-reduced-motion: reduce)"));
  assert.match(reduced, /:is\(\.fx, \.bot-face__shadow, \.bot-face__thoughts circle\) \{ animation: none !important; \}/u);
  assert.match(reduced, /:is\(\.bot-face__gaze, \.bot-face__eyes, \.e-open\) \{ transition: none; \}/u);
  assert.match(reduced, /svg\[data-state="waiting"\] \.bot-face__tilt \{ transform: rotate\(8deg\); \}/u, "waiting keeps its tilt, still");
  for (const state of ["idle", "sleeping", "thinking", "working", "waiting", "memory", "error", "done", "offline"]) assert.match(styles, new RegExp(`svg\\[data-state="${state}"\\]`, "u"), state);
});

test("emoji tiles take a face's width in rows, so names line up whichever look a bot has", () => {
  const css = readFileSync(new URL("../styles/bots.css", import.meta.url), "utf8");
  const faceCss = readFileSync(new URL("../styles/bot-face.css", import.meta.url), "utf8");
  const px = (pattern: RegExp, text: string) => Number(text.match(pattern)?.[1]);
  const tile = px(/\.bot-avatar \{[^}]*?\n  width: (\d+)px;/u, css);
  assert.equal(tile, 28);
  for (const size of ["sm", "md"]) {
    const face = px(new RegExp(String.raw`hui-bot-face\[size="${size}"\] \{ --bot-face-size: (\d+)px; \}`, "u"), faceCss);
    const margin = px(new RegExp(String.raw`\.bot-avatar--${size}\.bot-avatar--emoji \{ margin-inline: (\d+)px; \}`, "u"), css);
    assert.equal(tile + 2 * margin, face, size);
  }
});

test("+ creates a bot at once, without a name, and opens its chat, as in Grok Bot; no dialog is left", () => {
  const source = read("./bots.ts");
  const button = between(source, "export function renderNewBotButton(", "/** The menu item for this machine");
  assert.equal(button.match(/data-new-bot-trigger \?disabled=\$\{busy\} aria-busy=\$\{busy \? "true" : "false"\}/gu)?.length, 1, "+, the menu's trigger, waits for the bot it is creating");
  assert.match(read("./shell.ts"), /onCreate: props\.bots\.onCreate, onImport: props\.bots\.onImport, creating: props\.bots\.creating,/u);
  assert.match(source, /props\.creating \? "Creating…" : "New bot"/u, "and so does the empty roster's New bot");
  assert.doesNotMatch(source, /renderBotDialog\b|bot-dialog|botDialog|botDraft/u, "the New bot and Edit dialogs are gone");
});

test("a bot chat offers a call whenever GPT-Live can run, and nothing of VoiceStudio", () => {
  const home = read("./home.ts");
  assert.doesNotMatch(home, /renderCallButton|bot-call-toggle|renderBotHeaderMenu|bot-header-menu|Actions for/u, "the chat header draws no call control and no actions menu of its own");
  const voice = read("./bot-voice.ts");
  assert.match(voice, /export function renderCallButton\(options: \{ botName: string; inCall: boolean; onCall: \(\) => void \}\)/u, "the bot panel's own Call button stays, without a phone-only word beside its glyph");
  assert.doesNotMatch(voice, /labelled|bot-call-toggle__label/u, "nothing draws the labelled variant any more");
  const voiceStyles = read("../styles/voice.css");
  assert.doesNotMatch(voiceStyles, /bot-call-toggle--labelled|bot-call-toggle__label/u, "and its styles are gone with it");
  assert.match(voiceStyles, /:root \.chat-icon-btn\.bot-call-toggle--active \{ color: var\(--ok\); \}/u, "while a call under way still marks its button");
  assert.doesNotMatch(home, /renderVoiceNoteButton|renderVoiceNoteStatus|renderReadAloud|chat-read-aloud|chat-voice-btn/u, "voice-note buttons and Read aloud stay gone; a bot chat's one microphone is dictation, which none of these names match");
});

test("the Settings page: Profile, Tagging, Model, Calls, Workspace and Manage, each change saved on its own", () => {
  const source = read("./bot-settings.ts");
  const tab = between(source, "export function renderBotSettings(", "\n}\n");
  assert.ok(tab.indexOf("renderProfile(props)") < tab.indexOf("renderTagging(props)") && tab.indexOf("renderTagging(props)") < tab.indexOf("renderModels(props)")
    && tab.indexOf("renderModels(props)") < tab.indexOf("renderCalls(props)") && tab.indexOf("renderCalls(props)") < tab.indexOf("renderWorkspace(props)")
    && tab.indexOf("renderWorkspace(props)") < tab.indexOf("renderManage(props)"),
    "Profile on top, then Tagging, Model, Calls, Workspace and Manage");
  const tagging = between(source, "function renderTagging(", "function renderModels(");
  assert.match(tagging, /setting: "description", keys: \["description"\], stacked: true, title: "When to tag it"/u);
  assert.match(tagging, /<textarea class="settings-input bot-settings__description"[^>]*maxlength=\$\{BOT_LIMITS\.description\}/u);
  assert.match(tagging, /onTextKeydown\(event, "description", props\)\} @blur=\$\{\(event: FocusEvent\) => onTextBlur\(event, "description", props\)\}/u, "the description saves on Enter or blur");
  assert.match(tagging, /setting: "tagging", keys: \["tagging"\], title: "Who can tag it"/u);
  assert.match(tagging, /onChange: \(next\) => props\.onChange\("tagging", next\)/u, "who can tag it saves as it changes");
  assert.match(source, /\{ value: "anyone", label: "Anyone"[\s\S]*\{ value: "mention", label: "Only when @mentioned"[\s\S]*\{ value: "nobody", label: "Nobody"/u);
  assert.match(source, /if \(!value && key !== "title" && key !== "description"\)/u, "a description can be cleared, as a title can");
  const profile = between(source, "/** Name, title and look, edited in place", "function renderModels(");
  assert.match(profile, /setting: "name", keys: \["name"\]/u);
  assert.match(profile, /setting: "title", keys: \["title"\]/u);
  assert.match(profile, /onTextKeydown\(event, "name", props\)\} @blur=\$\{\(event: FocusEvent\) => onTextBlur\(event, "name", props\)\}/u, "the name saves on Enter or blur");
  assert.match(profile, /\$\{renderLook\(props\)\}/u, "then the look");
  const models = between(source, "function renderModels(", "/** The call voice:");
  for (const [setting, key] of [["model", "model"], ["thinking", "thinking"], ["utility", "memoryModel"]]) {
    assert.match(models, new RegExp(`setting: "${setting}", keys: \\["${key}"\\]`, "u"));
    assert.match(models, new RegExp(`props\\.onChange\\("${key}", next\\)`, "u"), `${key} saves as it changes`);
  }
  assert.match(models, /"Applies from its next turn"/u);
  assert.match(models, /modelOptions\(props\.models, "Gateway default", model\)/u, "Gateway default clears the model");
  const calls = between(source, "/** The call voice:", "/** The text controls");
  assert.doesNotMatch(between(source, "function renderCalls(", "/** The text controls"), /return nothing/u, "Calls always show: local live calls need no login");
  assert.match(calls, /sectionHead\(props, "calls", "Calls"\)/u, "Calls is always shown for local live mode");
  assert.match(calls, /renderCallVoiceRow\(props, props\.call\)\}[\s\S]*renderLanguageRow\(props, props\.call\)/u, "the call voice, then the language");
  assert.match(calls, /How it sounds on live calls\. Default follows Settings → Voice\./u);
  assert.doesNotMatch(source, /VoiceStudio|Read-aloud|Preview|voiceSpeed/u, "nothing of VoiceStudio");
  const workspace = between(source, "function renderWorkspace(", "export function renderBotSettings(");
  assert.match(workspace, /const busy = botIsBusy\(props\.bot\);/u);
  assert.match(workspace, /disabled: busy/u, "the directory can move only while the bot is idle");
  assert.match(source, /if \(event\.key === "Enter"\) \{\n\s+event\.preventDefault\(\);\n\s+commitText\(input, key, props, true\);/u, "Enter saves a text control, the directory too");
  assert.match(source, /@focusout=\$\{\(event: FocusEvent\) => onDirectoryFocusOut\(event, props\)\}/u, "and so does leaving it");
  assert.match(between(source, "function renderRow(", "function sectionHead("), /<span class="bot-setting__status" role="status">\$\{pending \? "Saving…" : ""\}<\/span>/u, "a pending save shows on its row");
  assert.match(between(source, "function renderRow(", "function sectionHead("), /<p class="bot-setting__error" role="alert">/u, "and so does a refusal");
  assert.doesNotMatch(source, /type="submit"|>Save</u, "no Save button");
});

test("the roster's Edit opens the bot's chat with its panel on Settings, docked or as the sheet", () => {
  const source = read("./bots.ts");
  assert.match(source, /<span class="session-menu__text">Edit bot…<\/span>/u, "the ellipsis of a place to make choices, as Settings… has, and as the header's ⋯ menu says");
});

test("the panel opens on the bot's overview, whose rows open its pages with a way back; Ctrl+Shift+, toggles Settings", () => {
  const source = read("./bots.ts");
  const overview = between(source, "function renderOverview(", "function renderPanelView(");
  const order = ["renderProfile(props)", "renderWorkSummary(props, now)", "renderRoutinesSummary(props)", "renderTriggersSummary(props, now)", "renderActivity(props, now)", "renderSetup(props)"].map((part) => overview.indexOf(part));
  assert.ok(order.every((found, index) => found > (order[index - 1] ?? -1)), "who it is, what it started, what it does on its own, then how it is set up");
  assert.match(between(source, "function renderPanelHeader(", "/** The panel beside the bot's chat"), /bot-panel__back" aria-label=\$\{`Back to \$\{props\.bot\.name\}`\}/u, "every page has a way back");
  assert.doesNotMatch(between(source, "/* ── side panel", "/* ── archive confirmation"), /role="tab"|SOUL\.md/iu, "no tabs or Soul editor");
});

test("an expanded panel keeps the chat mounted underneath, and Escape brings the chat back instead of stopping its turn", () => {
  const css = readFileSync(new URL("../styles/bots.css", import.meta.url), "utf8");
  assert.match(css, /\.bot-workspace--expanded > \.bot-workspace__chat \{ position: absolute; inset: 0; visibility: hidden; pointer-events: none; \}/u, "hidden, never unmounted: its stream, draft and scroll survive");
});

test("the bot panel's phone sheet pads itself clear of the phone's safe areas", () => {
  const css = readFileSync(new URL("../styles/bots.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//gu, "");
  const sheet = /\.bot-panel--sheet \{([^}]*)\}/u.exec(css)?.[1] ?? "";
  // The sheet is fixed to the viewport, so the shell's phone padding cannot reach it: without its own padding the
  // header sits under the notch and the body under the home indicator.
  assert.match(sheet, /position:\s*fixed;/u);
  assert.match(sheet, /inset:\s*0 0 0 auto;/u);
  assert.equal(
    /padding:([^;]+);/u.exec(sheet)?.[1]?.replace(/\s+/gu, " ").trim(),
    "var(--safe-area-top, 0px) var(--safe-area-right, 0px) var(--safe-area-bottom, 0px) var(--safe-area-left, 0px)",
  );
  assert.doesNotMatch(sheet, /env\(safe-area/u, "the sheet reads the safe-area tokens, not env()");
});

test("the routine's once row is sized by the panel it sits in, on every pointer", () => {
  const css = readFileSync(new URL("../styles/bots.css", import.meta.url), "utf8");
  const rule = (selector: string) => {
    const start = css.indexOf(`${selector} {`);
    assert.notEqual(start, -1, selector);
    return css.slice(start, css.indexOf("}", start));
  };
  // The panel is a 344px side panel on a 1440 screen, so a viewport media query never fires for it: its pages are keyed
  // on the panel's own container. Without that container the field runs past the card on every desktop width.
  assert.match(rule(".bot-panel"), /container-type: inline-size/u, "the panel is the container its pages are keyed on");
  // Measured there, the 16px field is 325.81px wide — 32.81px wider than the 293px row — and the 13px one was 270.63px,
  // 0.03px of slack that no other face promises, so the panel's own compact type (12px) is what keeps the row inline.
  const compactAt = css.indexOf("@container (max-width: 400px) {");
  const minimumAt = css.indexOf("@container (max-width: 340px) {");
  assert.ok(compactAt > 0 && minimumAt > compactAt, "the panel's width, then its minimum");
  const compact = css.slice(compactAt, minimumAt);
  const minimum = css.slice(minimumAt, css.indexOf(".bot-routine-form__actions {"));
  assert.match(compact, /\.bot-routine-form__when :is\(hui-date-field, hui-time-field\)\.settings-input \{ font-size: var\(--control-ui-text-sm\); \}/u,
    "the panel's own compact type: the label and the field fit the default width inline");
  // base.css's coarse-pointer floor is `input { font-size: … !important }`, which reaches the library's own segments:
  // without this the field is 320.22px on a tablet and runs 14.22px past the card, whatever the host says.
  assert.match(compact, /\.bot-routine-form__when :is\(hui-date-field, hui-time-field\)\.settings-input input \{ font-size: var\(--control-ui-text-sm\) !important; \}/u,
    "the segments take the panel's type on a touch screen too, where base.css forces 16px on every input");
  // The interval's number field is `.settings-input` too, so without this it keeps the 16px `.settings-input` type (and
  // base.css's coarse floor) beside the 12px time field: one row at two sizes. The picker's trigger takes the same 16px
  // from the unlayered rule above, so the container has to force both back to the panel's type.
  assert.match(compact, /\.bot-routine-form__when :is\(\.picker-select__trigger, input\[type="number"\]\.settings-input\) \{ font-size: var\(--control-ui-text-sm\) !important; \}/u,
    "the whole schedule row reads at the panel's own type, the picker's trigger and the interval's number field alike");
  // Above the container the row reads at the control layer's own input size: the trigger leaves the pinned sheet's 12px
  // for the 16px the number and time fields beside it read, so the row is one size either side of 400px.
  assert.match(css, /\.bot-routine-form__when \.picker-select__trigger \{ font-size: var\(--control-ui-input-text-size\); \}/u,
    "outside the panel's compact container the trigger reads at the fields' size");
  // The picker host carries an inline `width:100%`, so the wrapper beside the row's label is what the row sizes; and it is
  // as wide as the label its trigger has to draw. Above the container the trigger takes `--control-ui-input-text-size`
  // (16px at the default text size), where “Wednesday” measures 88.6px and the compact 124px left it 78px: 140px leaves
  // it 94px. Both widths follow the operator's text scale, because a fixed width truncates the longest weekday at the two
  // larger sizes the interface supports.
  const choiceAt = css.indexOf(".bot-routine-form__choice { display: block;");
  assert.ok(choiceAt > 0 && choiceAt < compactAt, "the base width is the wrapper's own rule, outside the container");
  assert.match(css, /\.bot-routine-form__choice \{ display: block; flex: 0 0 auto; inline-size: calc\(140px \* var\(--control-ui-text-scale\)\); min-width: 0; \}/u,
    "the schedule choice's wrapper leaves the 16px trigger's label room for “Wednesday”, and follows the text scale");
  // Inside the container that same trigger reads at the panel's 12px, so its longest day needs less: the wrapper keeps the
  // 124px the browser screenshots proved at the 390px phone and the 344px panel, where the 16px wider base crowds the row.
  assert.match(compact, /\.bot-routine-form__choice \{ inline-size: calc\(124px \* var\(--control-ui-text-scale\)\); \}/u,
    "the compact panel keeps its own 124px width for the trigger's 12px there, and follows the text scale too");
  // The once row wraps at every width, not just inside the container: at 402px, where 16px type resumes, the row has
  // 2.84px of slack left for a wider face or a longer label.
  const wrapAt = css.search(/\.bot-routine-form__when--once \.bot-routine-form__inline \{[^}]*flex-wrap: wrap;[^}]*row-gap: 4px;/u);
  assert.ok(wrapAt > 0 && wrapAt < compactAt, "the field wraps under its label before, and so outside, the container's rules");
  // The panel's 320px minimum: the field takes the row under its label, and the 12px field fits that card.
  assert.match(minimum, /\.bot-routine-form__when--once \.bot-routine-form__inline > hui-date-field \{ flex: 1 1 100%; width: 100%; \}/u);
  // The type comes from the panel's own container. This names the media-query shape the old override took; the value
  // ban that follows stops that too, inside a media query or out. The row's labels (`.bot-routine-form__inline`, in
  // every cadence row) are named as well: a 16px label beside a 12px field is the same mixed row this test stops.
  assert.doesNotMatch(css, /@media[^{]*\{[^}]*\.bot-routine-form__(?:when|inline)[^}]*font-size/u,
    "no media query puts a different type back on the routine field or its label");
  // Nor does any rule give the routine's labels a size other than the container's compact token, inside a media query or
  // out: a 16px label beside the row is the same mixed row this test stops.
  assert.doesNotMatch(css, /\.bot-routine-form__inline[^{}]*\{[^}]*font-size:\s*(?!\s*var\(--control-ui-text-sm\))/u,
    "no rule gives the routine's labels a size other than the container's compact type");
  // A control in the row reads at one of the two sizes the row owns: the panel's compact token inside the container, and
  // the control layer's own input size above it. A 16px floor, a 14px field or a `1rem` label is the same mixed row.
  assert.doesNotMatch(css, /\.bot-routine-form__when[^{}]*\{[^}]*font-size:\s*(?!\s*var\(--(?:control-ui-text-sm|control-ui-input-text-size)\))/u,
    "no rule gives a routine control a size the row does not own");
  // Inside the panel's container every control in the row is the compact type, the trigger included: a 16px control
  // beside a 12px time field is exactly what the container's rule is for.
  assert.doesNotMatch(compact, /font-size:\s*var\(--control-ui-input-text-size\)/u, "the compact container sets no control at the input size, the trigger included");
  // This slice is the routine form's own section, from its block to its actions, so the ban stays on the form's rules
  // instead of widening to the rest of the sheet.
  const routine = css.slice(css.indexOf(".bot-routine-form {"), css.indexOf(".bot-routine-form__actions {"));
  assert.doesNotMatch(routine, /@media \(max-width: 480px\)/u, "no viewport stack inside the routine form's own section beside the container's");
  // A touch screen leaves the pinned sheet's picker trigger and number field at the sheet's own box while the date and
  // time hosts grow to 44px, so the row's controls take the same touch height; the block must carry the host's own
  // media, `hover: none` included, or a coarse pointer that still hovers splits the row.
  const touchHeights = mediaBlocks(css).filter(({ body }) => body.includes(".bot-routine-form__when .picker-select__trigger"));
  assert.equal(touchHeights.length, 1, "the row's touch height lives in one media block");
  const touchHeight = touchHeights[0];
  assert.ok(touchHeight);
  assert.equal(touchHeight.prelude, "(hover: none) and (pointer: coarse)", "the host's own touch media, so a coarse pointer that still hovers keeps the sheet's box");
  assert.match(touchHeight.body, /\.bot-routine-form__when \.picker-select__trigger \{[^}]*min-height: max\(var\(--settings-control-height\), 44px\);[^}]*\}/u,
    "the row's picker trigger takes the 44px touch height beside the time host");
  assert.match(touchHeight.body, /\.bot-routine-form__when input\[type="number"\]\.settings-input \{[^}]*min-height: max\(var\(--settings-control-height\), 44px\);[^}]*\}/u,
    "and the interval's number field takes it too");
  // The phone keeps the host's 44px height, which is the whole of what a coarse pointer changes here: that rule lives in
  // the control layer's sheet and targets the host's own native `> input`, never the host the container keys on.
  const controls = readFileSync(new URL("../styles/ui-sdk-controls.css", import.meta.url), "utf8");
  assert.match(controls, /@media \(hover: none\) and \(pointer: coarse\) \{[^}]*hui-date-field\.settings-input,\s+hui-time-field\.settings-input \{\s+height: max\(var\(--settings-control-height\), 44px\);/u,
    "the touch target keeps its height, in the coarse-pointer block that holds the date and time hosts");
});

test("the Settings page uses no fixed heights that could clip it", () => {
  const css = readFileSync(new URL("../styles/bots.css", import.meta.url), "utf8");
  const tab = css.slice(css.indexOf("/* ── Settings page"), css.indexOf("/* The Look:"));
  // An icon's size is no container's height.
  assert.doesNotMatch(tab.replace(/[^{}]*\bsvg \{[^}]*\}/gu, ""), /(^|[\s;{])(max-)?height: \d/mu, "no fixed or maximum height");
  assert.match(tab, /\.bot-settings \.settings-row\.bot-setting \{[^}]*min-height: 0;/u, "compact rows");
  assert.match(tab, /\.bot-settings \.bot-setting--stacked \.settings-row__control \{ display: grid; grid-template-columns: minmax\(0, 1fr\);/u, "a stacked control takes the row's width");
  assert.doesNotMatch(css, /\.bot-dialog/u, "no dialog styles are left");
});

test("the overview's Tagging, Model and Calls rows name who may tag the bot, what it runs on and how it sounds on calls", () => {
  assert.deepEqual([botTaggingLabel({}), botTaggingLabel({ tagging: "mention" }), botTaggingLabel({ tagging: "nobody" })], ["Anyone", "Only when @mentioned", "Nobody"]);
  assert.match(between(read("./bots.ts"), "function renderSetup(", "function renderOverview("), /row\("settings-tagging", "settings", "Tagging", botTaggingLabel\(bot\), bot\.description \?\? botTaggingLabel\(bot\)\)/u,
    "it opens Settings at Tagging, its description as the title");
  const models = [{ provider: "anthropic", id: "claude-x", name: "Claude X" }];
  assert.equal(botModelLabel({}, models), "Gateway default");
  assert.equal(botModelLabel({ model: "anthropic/claude-x", thinking: "xhigh" }, models), "Claude X · Extra high");
  assert.equal(botModelLabel({ model: "openai/gone", thinking: "dancing" }, models), "openai/gone", "a model gone from the catalog still shows; an unknown thinking level doesn't");
  assert.equal(botCallsLabel({}, { defaultVoice: "supertonic-F2", defaultLanguage: "en" }), "Female 2 · Auto", "Settings' voice while it has none of its own");
  assert.equal(botCallsLabel({ voice: { live: "supertonic-F3", language: "es" } }, { defaultVoice: "supertonic-F2", defaultLanguage: "en" }), "Female 3 · Spanish");
});

test("the roster's + is a menu, New bot (on Local or on each worker while a worker exists) then Import bot…, and a choice creates the bot there at once", () => {
  const source = read("./bots.ts");
  const button = between(source, "export function renderNewBotButton(", "/** The menu item for this machine");
  assert.match(button, /if \(value === IMPORT_BOT\) props\.onImport\(\);\n\s+else if \(!props\.workers\.length\) props\.onNew\(\);/u, "without workers, New bot creates it here");
  assert.match(button, /<span class="session-menu__text">New bot<\/span><\/hui-menu-item>/u);
  assert.match(button, /<div class="session-menu__separator" role="separator"><\/div>\n\s+<hui-menu-item value=\$\{IMPORT_BOT\} class="session-menu__item">[^\n]*<span class="session-menu__text">Import bot…<\/span>/u, "Import bot… after a separator, always");
  assert.match(button, /<hui-menu class="session-menu new-bot-menu" placement="bottom-end"/u, "the menu is HUI's overlay seam, which draws the dropdown or the library's menu");
  assert.match(button, /<button slot="trigger" type="button" aria-label="New bot" title="New bot" data-new-bot-trigger /u, "the same + opens the menu");
  assert.match(button, /props\.onCreate\(value === NEW_BOT_LOCAL \? undefined : value\);/u, "a choice creates the bot there");
  assert.match(button, /New bot on Local<\/span><\/hui-menu-item>/u);
  assert.match(button, /New bot on \$\{worker\.name\}\$\{worker\.state === "connected"/u, "each worker, with its state while not connected");
  assert.match(button, /props\.onOpen\?\.\(\);/u, "opening it reads the workers again");
  const css = readFileSync(new URL("../styles/bots.css", import.meta.url), "utf8");
  assert.match(css, /\.sidebar-recent-sessions__toolbar \.new-bot-menu \{[^}]*text-transform: none;/u, "its items are not the toolbar's small caps");
  assert.match(button, /<hui-menu class="session-menu new-bot-menu"[^>]*@keydown=\$\{closeDropdownOnEscape\}/u, "Escape is HUI's, on the seam's own host");
  assert.match(button, /@wa-select=\$\{\(event: CustomEvent<\{ item: \{ value: string \} \}>\) => \{\n\s+const value = event\.detail\.item\.value;/u, "a choice still arrives as the row it was drawn for");
  assert.doesNotMatch(source, /<wa-dropdown/u, "the roster's menus are the seam's, on both paths");
  assert.match(source, /import "\.\.\/components\/ui-sdk\/menu\.ts";/u, "and the seam is what registers them");
  const shell = read("./shell.ts");
  assert.match(shell, /renderNewBotButton\(\{\n\s+workers: props\.bots\.workers, onNew: props\.bots\.onNew, onCreate: props\.bots\.onCreate,/u);
});

test("Settings → Workspace shows the machine a bot runs on, read-only, and offers only that machine's folders", () => {
  const source = read("./bot-settings.ts");
  assert.match(between(source, "export function renderBotMachine(", "/**\n * Runs on:"),
    /data-bot-machine>\$\{worker \? icons\.globe : icons\.terminal\}<span>\$\{worker\?\.name \?\? "Local"\}<\/span>/u, "a helper any view can show read-only");
  const field = between(source, "export function renderBotMachineField(", "/** What the directory row says");
  assert.match(field, /if \(!worker && !props\.workersExist\) return undefined;/u, "for a bot on a worker, and for one here while a worker exists");
  assert.match(field, /return html`Runs on \$\{renderBotMachine\(worker\)\}`;/u, "read-only: nothing to change it with");
  assert.match(field, /bot\.worker\n\s+\? html`<p class="bot-panel__hint bot-settings__machine-hint">A bot stays on the machine it was created on: its chat and memory live there\. Watchers stay on this machine, so it can't use them; it browses in its own, and its terminal is a shell there\.<\/p>`/u, "a remote bot's limits");
  assert.match(between(source, "function directoryHint(", "function renderWorkspace("), /A folder on \$\{bot\.worker\.name\}\. Can change only while it is idle\./u);
  const workspace = between(source, "function renderWorkspace(", "export function renderBotSettings(");
  assert.match(workspace, /\$\{sectionHead\(props, "workspace", "Workspace", renderBotMachineField\(props\)\)\}/u, "Runs on beside the heading, as Model's note: no height, so the tab still fits 1440×900 with a worker around");
  assert.match(workspace, /<\/div>\n\s+\$\{renderMachineHint\(props\.bot\)\}\n\s+<\/section>/u, "a bot on a worker says why under the section");
  assert.doesNotMatch(source, /renderPicker\(\{ label: "Runs on"/u, "a bot's machine is chosen with +, never changed");
});

test("a bot on a worker shows the machine compactly in its roster row, its chat header and its confirmations", () => {
  const source = read("./bots.ts");
  assert.match(between(source, "function botRow(", "function archivedRow("),
    /\$\{bot\.worker \? html`<span class="bot-row__tag bot-row__machine" title=\$\{`Runs on \$\{bot\.worker\.name\}`\}>\$\{icons\.globe\}<span>\$\{bot\.worker\.name\}<\/span><\/span>` : nothing\}/u);
  assert.match(read("../lib/bots/roster.ts"), /\.\.\.\(bot\.worker \? \[`on \$\{bot\.worker\.name\}`\] : \[\]\)/u, "the row's accessible name says where it runs");
  const identity = between(read("./home.ts"), "function renderBotIdentity(", "function renderHeader(");
  assert.match(identity, /<span class="bot-chat-identity__machine" title=\$\{`Runs on \$\{worker\.name\}`\}><span class="sr-only">on <\/span>\$\{icons\.globe\}<span>\$\{worker\.name\}<\/span><\/span> · /u);
  assert.match(identity, /title=\$\{worker \? `\$\{worker\.name\}:\$\{session\.cwd\}` : session\.cwd\}/u, "its folder reads devbox:/path");
  const css = readFileSync(new URL("../styles/bots.css", import.meta.url), "utf8");
  assert.match(css, /\.app-shell \.bot-row__machine \{[^}]*max-width: 45%;/u, "a long name never crowds the preview out");
  assert.match(css, /\.bot-chat-identity__machine svg \{ flex: none; width: 11px; height: 11px; \}/u);
  assert.match(between(source, "export function renderBotArchiveDialog(", "/* ── delete confirmation"), /stay on \$\{bot\.worker\?\.name \?\? "this machine"\}/u);
  assert.match(between(source, "function renderProfile(", "function renderRoutinesSummary("), /bot\.worker \? `on \$\{bot\.worker\.name\}` : ""/u, "its profile says where it runs");
  const deleting = source.slice(source.indexOf("export function renderBotDeleteDialog("));
  assert.match(deleting, /its memory and its folder\$\{bot\.worker \? ` on \$\{bot\.worker\.name\}` : ""\} \(SOUL\.md and every file in it\) go/u, "its folder on the worker");
  assert.match(deleting, /bot\.status === "disconnected" \? `; HUI is not connected to \$\{bot\.worker\.name\} now, so those go there when it reconnects` : ""/u, "and when they go while the worker is offline");
});

/* ── a bot's own work ─────────────────────────────────────────────────────── */

const at = (minute: number) => `2026-11-20T09:${String(minute).padStart(2, "0")}:00.000Z`;
const NOW = Date.parse(at(10));

function startedSession(id: string, title: string, overrides: Partial<SessionView> = {}): SessionView {
  return {
    id, title, group: "g", cwd: "/work", displayCwd: "/work", tool: "durable", status: "idle",
    createdAt: at(0), updatedAt: at(0), ...overrides,
  } as SessionView;
}

function botView(id: string, overrides: Partial<BotView> = {}): BotView {
  return { id, handle: id, name: id, cwd: `/bots/${id}`, sessionId: `chat-${id}`, createdAt: at(0), updatedAt: at(0), status: "idle", soul: false, unread: false, routines: 0, ...overrides } as BotView;
}

/** Only the overview's Work section is under test here; the other pages' reads and actions are not invoked. */
function overviewProps(work: BotPanelProps["work"]): BotPanelProps {
  return {
    id: "bot-panel", view: "overview", width: 400, timezone: "UTC",
    bot: { id: "b1", name: "Ada", handle: "ada", sessionId: "chat-b1", cwd: "/bots/b1", status: "idle" },
    routines: { automation: { scheduler: { enabled: true, activeRuns: 0 }, tasks: [], runs: [] } },
    triggers: { state: { list: { triggers: [], runs: [] } } },
    settings: { models: [], call: { defaultVoice: "supertonic-F2", defaultLanguage: "en" } },
    usage: { botId: "", error: "" },
    work,
    onOpenSession: () => {},
  } as unknown as BotPanelProps;
}

test("the roster's row counts the sessions it has in flight and, opened, lists its chat and the work it started", () => {
  const boss = botView("boss", { name: "Boss", status: "running", updatedAt: at(1) });
  const quiet = botView("quiet", { name: "Quiet", updatedAt: at(2) });
  const work = botWorkQueues(new Map([["boss", [
    startedSession("s-wait", "Answer the review", { status: "waiting", updatedAt: at(9) }),
    startedSession("s-run", "Ship the rail", { status: "running", updatedAt: at(8) }),
    startedSession("s-done", "Read the old logs", { updatedAt: at(5) }),
  ]]]));
  const render = (expandedSessions: ReadonlySet<string>) => markup(renderBotRoster({
    bots: [boss, quiet], query: "", showHidden: false, showArchived: false, activeBotId: "", menuFor: "", pendingId: "", now: NOW,
    work, expandedSessions, onToggleSessions: () => {},
  } as unknown as BotRosterProps, { navigate: () => {}, dialog: () => {} }));
  const collapsed = render(new Set());
  // The count is in the accessible name, and in the row's top line; a row with nothing in flight carries neither.
  assert.match(collapsed, /aria-label=Boss, working, 2 sessions in flight/u);
  assert.match(collapsed, /aria-label=Quiet, sleeping/u);
  assert.doesNotMatch(collapsed, /Quiet, sleeping, .*in flight/u);
  assert.equal(collapsed.match(/class="bot-row__inflight" data-testid="bot-row-inflight" aria-hidden="true">2</gu)?.length, 1);
  assert.doesNotMatch(collapsed, /bot-row-children/u, "a collapsed bot lists nothing");
  assert.match(collapsed, /class="bot-row-expander" aria-expanded=false/u);
  assert.match(collapsed, /aria-label=Expand sessions of Boss/u);
  assert.doesNotMatch(collapsed, /Expand sessions of Quiet/u, "a bot with nothing started has nothing to open");

  // Expanded: its own chat first, then what it started in lane order, each with its own time.
  const expanded = render(new Set(["boss"]));
  assert.match(expanded, /class="bot-row-expander" aria-expanded=true/u);
  assert.match(expanded, /aria-label=Collapse sessions of Boss/u);
  assert.match(expanded, /<ul class="bot-row-children" aria-label=Sessions Boss started>/u);
  const order = ["Chat with Boss", "Answer the review", "Ship the rail", "Read the old logs"].map((title) => expanded.indexOf(title));
  assert.ok(order.every((found, index) => found > (order[index - 1] ?? -1)), "the chat, then Needs you, Working and Recent");
  assert.match(expanded, /datetime=2026-11-20T09:01:00.000Z>9m<\/time>/u, "the chat's own time");
  assert.match(expanded, /datetime=2026-11-20T09:08:00.000Z>2m<\/time>/u, "a started session's time");
  assert.equal(expanded.match(/class="bot-row-child(?: bot-row-child--chat)?"/gu)?.length, 4, "one row for the chat and each session");
});

test("the roster's expansion says what each started session is doing in its row, and adds no row", () => {
  const boss = botView("boss", { name: "Boss", status: "running", updatedAt: at(1) });
  const page = markup(renderBotRoster({
    bots: [boss], query: "", showHidden: false, showArchived: false, activeBotId: "", menuFor: "", pendingId: "", now: NOW,
    work: botWorkQueues(new Map([["boss", [
      startedSession("s-wait", "Answer the review", { status: "waiting", updatedAt: at(9) }),
      startedSession("s-run", "Ship the rail", { status: "running", updatedAt: at(8) }),
      startedSession("s-done", "Read the old logs", { updatedAt: at(5) }),
    ]]])),
    expandedSessions: new Set(["boss"]), onToggleSessions: () => {},
  } as unknown as BotRosterProps, { navigate: () => {}, dialog: () => {} }));
  // Painted between the title and the time, in the order the link is read in.
  assert.match(page, /<span class="bot-row-child__title">Ship the rail<\/span>\s*<span class="bot-status-word" data-tone=busy>Running<\/span>\s*<time class="bot-row-child__time"/u);
  assert.match(page, /<span class="bot-row-child__title">Read the old logs<\/span>\s*<span class="bot-status-word" data-tone=rest>Idle<\/span>\s*<time class="bot-row-child__time"/u);
  assert.match(page, /<span class="bot-row-child__title">Answer the review<\/span>\s*<span class="bot-status-word" data-tone=question>Waiting for your answer<\/span>/u);
  assert.equal(page.match(/class="bot-status-word"/gu)?.length, 3, "one word per started session");
  // The bot's own chat is not a session it started, so its row carries no status: read the one row, not the page.
  const chat = page.slice(page.indexOf('class="bot-row-child bot-row-child--chat"'));
  const chatRow = chat.slice(0, chat.indexOf("</li>"));
  assert.match(chatRow, /Chat with Boss/u, "the row under test is the bot's own chat");
  assert.doesNotMatch(chatRow, /bot-status-word/u, "the chat's own row carries none");
  assert.equal(page.match(/class="bot-row-child(?: bot-row-child--chat)?"/gu)?.length, 4, "one row for the chat and each session");
});

test("a hidden bot offers no count and no sessions, even while it started some", () => {
  const hidden = botView("boss", { name: "Boss", hidden: true, status: "running" });
  const page = markup(renderBotRoster({
    bots: [hidden], query: "", showHidden: true, showArchived: false, activeBotId: "", menuFor: "", pendingId: "", now: NOW,
    work: botWorkQueues(new Map([["boss", [startedSession("s-run", "Ship the rail", { status: "running" })]]])),
    expandedSessions: new Set(["boss"]), onToggleSessions: () => {},
  } as unknown as BotRosterProps, { navigate: () => {}, dialog: () => {} }));
  assert.match(page, /data-bot-id=boss/u);
  assert.doesNotMatch(page, /bot-row__inflight|bot-row-expander|bot-row-children/u);
});

test("the overview draws Work first among what the bot does on its own: its counts, Needs you, Working and Recent in lane order, eight rows and Show more", () => {
  // The panel reads its own clock, so the times are built against it: ten seconds past a whole minute keeps "2m"
  // stable for the length of the test.
  const recent = new Date(Date.now() - 2 * 60_000 - 10_000).toISOString();
  const sessions = [
    startedSession("s-wait", "Answer the review", { status: "waiting", updatedAt: at(9) }),
    startedSession("s-run", "Ship the rail", { status: "running", updatedAt: recent }),
    ...Array.from({ length: 7 }, (_, index) => startedSession(`s-done-${index}`, `Finished ${index}`, { updatedAt: at(index) })),
  ];
  const props = overviewProps({ queue: botWorkQueue(sessions), expanded: false, onToggle: () => {} });
  const page = markup(renderBotPanel(props));
  assert.ok(page.indexOf(">Work<") < page.indexOf(">Routines<"), "Work is the first section of what the bot does");
  assert.match(page, /class="bot-overview__counts">1 needs you · 1 working · 7 recent</u);
  const lanes = ["Needs you", "Working", "Recent"].map((label) => page.indexOf(`>${label}</h4>`));
  assert.ok(lanes.every((found, index) => found > (lanes[index - 1] ?? -1)), "Needs you, Working, Recent");
  assert.equal(page.match(/class="bot-overview__row bot-work__row"/gu)?.length, 8, "eight rows across the queue");
  assert.match(page, />Show 1 more</u);
  assert.match(page, /aria-expanded=false/u);
  assert.match(page, /href=\/sessions\/s-run data-work-tone=busy/u, "a live turn's dot is busy");
  assert.match(page, /href=\/sessions\/s-wait data-work-tone=question/u, "a waiting row's dot asks for an answer");
  assert.ok(page.includes(`datetime=${recent}>2m</time>`), "a row says how long ago it last moved");

  const expanded = markup(renderBotPanel({ ...props, work: { ...props.work, expanded: true } }));
  assert.equal(expanded.match(/class="bot-overview__row bot-work__row"/gu)?.length, 9, "Show more draws the rest in place");
  assert.match(expanded, />Show less</u);
  assert.match(expanded, /aria-expanded=true/u);
});

test("a bot that started nothing says so in one calm hint", () => {
  const page = markup(renderBotPanel(overviewProps({ queue: EMPTY_WORK_QUEUE, expanded: false, onToggle: () => {} })));
  assert.match(page, /class="bot-panel__hint">Nothing yet\. Sessions Ada starts show here\.</u);
  assert.doesNotMatch(page, /bot-work__lane|bot-overview__counts/u);
});

test("a Work row reads in two lines, with a glyph for its state, for a reader who is not reading the lane", () => {
  const sessions = [
    startedSession("s-run", "Ship the rail", { status: "running", updatedAt: at(8) }),
    startedSession("s-wait", "Answer the review", { status: "waiting", updatedAt: at(9) }),
    startedSession("s-bad", "Lost the box", { status: "error", updatedAt: at(7) }),
    startedSession("s-done", "Read the old logs", { updatedAt: at(5) }),
  ];
  const page = markup(renderBotPanel(overviewProps({ queue: botWorkQueue(sessions), expanded: false, onToggle: () => {} })));
  // The glyph leads the row, the title and the state word are the copy beside it, and the time keeps the row's end.
  assert.match(page, /<span class="bot-work__icon" data-kind=running aria-hidden="true"><span class="session-run-spinner" aria-hidden="true"><\/span><\/span>\s*<span class="bot-work__copy">\s*<span class="bot-work__title ">Ship the rail<\/span>\s*<span class="bot-work__sub"><span class="bot-status-word" data-tone=busy>Running<\/span><\/span>\s*<\/span>\s*<time class="bot-work__time"/u, "glyph, title, status, time, in that order");
  assert.match(page, /<span class="bot-work__icon" data-kind=waiting aria-hidden="true"><svg/u);
  assert.match(page, /<span class="bot-status-word" data-tone=question>Waiting for your answer<\/span>/u);
  assert.match(page, /<span class="bot-work__icon" data-kind=failed aria-hidden="true"><svg/u);
  assert.match(page, /<span class="bot-status-word" data-tone=error>Error<\/span>/u);
  assert.match(page, /<span class="bot-work__icon" data-kind=idle aria-hidden="true"><svg/u);
  assert.match(page, /<span class="bot-status-word" data-tone=rest>Idle<\/span>/u);
  assert.equal(page.match(/class="bot-work__icon"/gu)?.length, 4, "one glyph per row");
  // It is not said twice: the link's name is the title, the word and the time, once each.
  assert.doesNotMatch(page, /class="sr-only"|bot-work__dot/u, "the old dot and its hidden copy are gone");
  assert.equal(page.match(/>Running</gu)?.length, 1, "a live row says it once, not in a copy beside the word");
});

test("a Work row says what its session asks, why it stopped, how far it got, or what it opened", () => {
  const sessions = [
    startedSession("s-wait", "Answer the review", { status: "waiting", updatedAt: at(9), question: { title: "Which slice ships first?" } as SessionView["question"] }),
    startedSession("s-bad", "Lost the box", { status: "error", updatedAt: at(7), failure: "The runtime could not start." }),
    startedSession("s-run", "Ship the rail", { status: "running", updatedAt: at(8), progress: { markdown: "", steps: [
      { step: "Read the code", status: "completed" },
      { step: "Write the row", status: "in_progress" },
    ] } }),
    startedSession("s-done", "Read the old logs", { updatedAt: at(5), pullRequests: [{ number: 412, state: "merged" }] as SessionView["pullRequests"] }),
  ];
  const page = markup(renderBotPanel(overviewProps({ queue: botWorkQueue(sessions), expanded: false, onToggle: () => {} })));
  // The same line the Run status section prints for the same session, under the state word that sets it off.
  assert.match(page, /data-tone=question>Waiting for your answer<\/span><span class="bot-work__detail"> · Which slice ships first\?<\/span>/u);
  assert.match(page, /data-tone=error>Error<\/span><span class="bot-work__detail"> · The runtime could not start\.<\/span>/u);
  assert.match(page, /data-tone=busy>Running<\/span><span class="bot-work__detail"> · 1\/2 · Write the row<\/span>/u);
  assert.match(page, /data-tone=rest>Idle<\/span><span class="bot-work__detail"> · #412 merged<\/span>/u);
  // A session with nothing to add draws the state word alone, on one line.
  const quiet = markup(renderBotPanel(overviewProps({ queue: botWorkQueue([startedSession("s-done", "Read the old logs", { updatedAt: at(5) })]), expanded: false, onToggle: () => {} })));
  assert.doesNotMatch(quiet, /bot-work__detail/u);
});

test("a Recent row nobody has read draws the accent dot and a heavier title", () => {
  const page = markup(renderBotPanel(overviewProps({ queue: botWorkQueue([
    startedSession("s-unread", "Read the old logs", { unread: true, updatedAt: at(5) }),
    startedSession("s-read", "Ship the rail", { updatedAt: at(4) }),
  ]), expanded: false, onToggle: () => {} })));
  assert.match(page, /<span class="bot-work__icon" data-kind=unread /u);
  assert.match(page, /<span class="bot-work__icon" data-kind=unread aria-hidden="true"><span class="bot-work__unread-dot" aria-hidden="true"><\/span><\/span>/u);
  assert.match(page, /<span class="bot-work__title bot-work__title--unread">Read the old logs<\/span>/u);
  assert.match(page, /<span class="bot-work__title ">Ship the rail<\/span>/u, "a read row keeps the plain title");
  const css = readFileSync(new URL("../styles/bots.css", import.meta.url), "utf8");
  assert.match(css, /\.bot-work__unread-dot \{ width: 7px; height: 7px; border-radius: var\(--radius-full\); background: var\(--accent\); \}/u);
  assert.match(css, /\.bot-work__title--unread \{ font-weight: 650; \}/u);
});

/** Only the overview is rendered here, so a run status's calls are never invoked. */
function runStatusProps(overrides: Partial<RunStatusProps> = {}): RunStatusProps {
  return {
    id: "bot-panel-run-status",
    session: startedSession("chat-b1", "Ada", { status: "running" }),
    subagents: [], childSessions: [], panelOpen: true, onPanelOpenChange: () => {},
    loading: false, streaming: true, waiting: false, sending: false, connectionLive: true,
    goalPanel: { editing: false, error: "" }, progressRefresh: { pending: false, error: undefined },
    onRecomputeProgress: () => {}, onGoalChange: () => {}, onGoalEdit: () => {}, onGoalSave: () => {},
    onGoalCancelEdit: () => {}, onSelectSubagent: () => {},
    ...overrides,
  };
}

test("the overview draws a bot chat's Run status under Work, and nothing at all when the chat holds none of it", () => {
  const ran = runStatusProps({
    session: startedSession("chat-b1", "Ada", {
      status: "running",
      goal: { objective: "Cut the build in half", status: "active", createdAt: at(1), continuations: 0 } as SessionView["goal"],
      progress: { markdown: "Wiring the row.", steps: [{ step: "Read the session", status: "completed" }, { step: "Write the card", status: "in_progress" }] },
    }),
    subagents: [{ taskId: "a", sessionId: "child", parentSessionId: "chat-b1", title: "Helper", status: "running", startedAt: at(8), updatedAt: at(8) }],
    watchers: {
      watchers: [{ id: "w1", sessionId: "chat-b1", purpose: "Watch the PR", command: "sleep 60", state: "running", startedAt: at(8) } as unknown as WatcherActivityProps["watchers"][number]],
      pendingId: "", log: null, expanded: new Set(), onToggle: () => {}, onStop: () => {}, onRestart: () => {}, onDismiss: () => {},
    },
  });
  const page = markup(renderBotPanel({ ...overviewProps({ queue: EMPTY_WORK_QUEUE, expanded: false, onToggle: () => {} }), runStatus: ran }));
  // Under Work, and above everything the bot does on its own: the same Goal, Plan, Helpers and Watchers the popover holds.
  assert.match(page, /class="bot-run-status" data-testid="bot-run-status"/u);
  assert.ok(page.indexOf(">Work<") < page.indexOf('data-testid="bot-run-status"'), "the chat's run sits right under Work");
  assert.ok(page.indexOf('data-testid="bot-run-status"') < page.indexOf(">Routines<"), "and above what the bot does on its own");
  assert.match(page, /Cut the build in half/u, "the goal's objective");
  assert.match(page, /data-testid="task-progress"/u, "the plan");
  assert.match(page, /Write the card/u, "its current step");
  assert.match(page, />Helpers</u);
  assert.match(page, />Watchers</u);
  assert.match(page, /Watch the PR/u);
  // A chat with no goal, plan, helpers or watchers draws no empty card at all.
  const empty = markup(renderBotPanel({ ...overviewProps({ queue: EMPTY_WORK_QUEUE, expanded: false, onToggle: () => {} }), runStatus: runStatusProps({ streaming: false }) }));
  assert.doesNotMatch(empty, /bot-run-status|data-testid="bot-run-status"/u);
  // The sections are the popover's own cards, so a session row and a helper card each close a popover only when it
  // sits in one.
  assert.match(read("./chat/run-status.ts"), /closest\("wa-popover"\) as RunStatusPopover \| null\)\?\.hide\(\)/u);
  assert.match(read("../components/subagent-monitor.ts"), /closest\("wa-popover"\) as \(Element & \{ hide\?: \(\) => void \}\) \| null\)\?\.hide\?\.\(\)/u);
});

test("a bot panel's Goal section names the goal's own state, because no popover head sits above it", () => {
  const page = (status: SessionGoal["status"]) => markup(renderBotPanel({
    ...overviewProps({ queue: EMPTY_WORK_QUEUE, expanded: false, onToggle: () => {} }),
    runStatus: runStatusProps({
      session: startedSession("chat-b1", "Ada", { goal: { objective: "Cut the build in half", status, createdAt: at(1), continuations: 0 } as SessionView["goal"] }),
      streaming: false,
    }),
  }));
  assert.match(page("paused"), /data-status=paused>Goal paused</u);
  assert.match(page("blocked"), /data-status=blocked>Goal blocked</u);
});

test("a session row's status word shares the row with its title, which keeps a readable floor", () => {
  const css = readFileSync(new URL("../styles/bots.css", import.meta.url), "utf8");
  const rule = between(css, ".bot-status-word {", "}");
  assert.match(rule, /flex: 0 1 auto;/u, "the word gives back the width it does not need, as the title beside it does");
  assert.match(rule, /min-width: 0;/u);
  assert.match(rule, /max-width: 45%;/u, "it still never takes half the row, so the title keeps the rest");
  assert.match(rule, /overflow: hidden;/u);
  assert.match(rule, /color: var\(--muted\);/u);
  assert.match(rule, /font-size: var\(--control-ui-text-xs\);/u, "the small status size the file already uses");
  assert.match(rule, /text-overflow: ellipsis;/u);
  assert.match(rule, /white-space: nowrap;/u, "one line");
  assert.match(css, /\.bot-status-word\[data-tone="question"\] \{ color: var\(--warn\); \}/u);
  assert.match(css, /\.bot-status-word\[data-tone="away"\] \{ color: var\(--warn\); \}/u);
  assert.match(css, /\.bot-status-word\[data-tone="error"\] \{ color: var\(--danger\); \}/u);
  assert.match(css, /\.bot-status-word\[data-tone="busy"\] \{ color: var\(--accent\); \}/u);
  // The title it shares the row with cannot be squeezed below a few characters, whatever the row width.
  const title = between(css, ".app-shell .bot-row-child__title {", "}");
  assert.match(title, /min-width: 6ch;/u, "the title keeps a readable floor beside the word");
});

test("a Work row keeps the word Idle when a failed run left its session idle, and tones it as the failure", () => {
  // The word stays the status label while the tone carries the failure: the lane and the glyph do the work.
  const failed = startedSession("s-failed", "Lost the box", { status: "idle", runFailed: true, updatedAt: at(6) });
  const page = markup(renderBotPanel(overviewProps({ queue: botWorkQueue([failed]), expanded: false, onToggle: () => {} })));
  assert.match(page, /data-lane=needs-you/u, "it sits in the lane that asks for the operator");
  assert.match(page, /<span class="bot-work__icon" data-kind=failed /u, "and draws the failure's own glyph");
  assert.match(page, /<span class="bot-work__title ">Lost the box<\/span>\s*<span class="bot-work__sub"><span class="bot-status-word" data-tone=error>Idle<\/span>/u);
});

test("a Work row draws an unreachable machine apart from a failure, and a tinted row keeps its tint on hover", () => {
  const away = startedSession("s-away", "Lost the box", { status: "disconnected", worker: { id: "w1", name: "Box" } as SessionView["worker"] });
  const page = markup(renderBotPanel(overviewProps({ queue: botWorkQueue([away]), expanded: false, onToggle: () => {} })));
  assert.match(page, /href=\/sessions\/s-away data-work-tone=away[^>]*>\s*<span class="bot-work__icon" data-kind=away /u);
  const css = readFileSync(new URL("../styles/bots.css", import.meta.url), "utf8");
  assert.match(css, /\.bot-work__icon\[data-kind="away"\] \{ color: var\(--status-stopped\); \}/u, "an unreachable machine is not drawn as a failure");
  assert.match(css, /\.bot-work__icon\[data-kind="failed"\] \{ color: var\(--danger\); \}/u);
  // Needs you carries its tint and a rule on its leading edge, and a pointer or a key deepens it rather than wiping it.
  assert.match(css, /\.bot-work__link\[data-work-tone="question"\] \{ background: color-mix\(in srgb, var\(--warn\) 8%, transparent\); box-shadow: inset 2px 0 0 color-mix\(in srgb, var\(--warn\) 70%, transparent\); \}/u);
  assert.match(css, /\.bot-work__link\[data-work-tone="error"\] \{ background: color-mix\(in srgb, var\(--danger\) 8%, transparent\); box-shadow: inset 2px 0 0 color-mix\(in srgb, var\(--danger\) 70%, transparent\); \}/u);
  assert.match(css, /\.bot-work__link\[data-work-tone="question"\]:hover \{ background: color-mix\(in srgb, var\(--warn\) 14%, transparent\); \}/u);
  assert.match(css, /\.bot-work__link\[data-work-tone="error"\]:hover \{ background: color-mix\(in srgb, var\(--danger\) 14%, transparent\); \}/u);
  assert.match(css, /\.bot-work__link\[data-work-tone="question"\]:focus-visible \{ background: color-mix\(in srgb, var\(--warn\) 14%, transparent\); \}/u);
  assert.match(css, /\.bot-work__link\[data-work-tone="error"\]:focus-visible \{ background: color-mix\(in srgb, var\(--danger\) 14%, transparent\); \}/u);
  assert.doesNotMatch(css, /backdrop-filter/u, "no card in the panel blurs what is behind it");
});

test("a Work row is a three-column grid, and the chat's Run status sits in one card under Work", () => {
  const css = readFileSync(new URL("../styles/bots.css", import.meta.url), "utf8");
  const link = between(css, ".bot-work__link {", "}");
  assert.match(link, /display: grid;/u, "the glyph, the copy and the time are the row's own columns");
  assert.match(link, /grid-template-columns: 16px minmax\(0, 1fr\) auto;/u);
  assert.match(link, /align-items: start;/u, "the two lines start at the glyph and the time, not centred against them");
  assert.match(link, /gap: 8px;/u);
  assert.match(link, /padding: 8px 10px;/u, "the tint's leading rule is drawn on the row, not paid for in the text's own edge");
  assert.match(css, /\.bot-run-status \{[^}]*border: 1px solid color-mix\(in srgb, var\(--border\) 80%, transparent\);[^}]*border-radius: var\(--radius-md\);[^}]*background: var\(--card\);/su,
    "one card, as the overview's own lists are");
  assert.match(css, /\.bot-work__sub \.bot-status-word \{ flex: none; max-width: none; \}/u, "the state word keeps its whole self on the row's second line");
  const sub = between(css, ".bot-work__sub {", "}");
  assert.match(sub, /overflow: hidden;/u);
  assert.match(sub, /white-space: nowrap;/u, "the second line never wraps to a third");
  const detail = between(css, ".bot-work__detail {", "}");
  assert.match(detail, /color: var\(--muted\);/u);
  assert.match(detail, /text-overflow: ellipsis;/u, "the detail is what gives way, once");
});

test("a bot's started-session rows close the navigation drawer without taking the link over", () => {
  const source = read("./bots.ts");
  const children = between(source, "function botStartedSessions(", "function archivedRow(");
  assert.match(children, /function botStartedSessions\(bot: BotView, queue: WorkQueue, now: number, drawer: RosterDrawer\)/u);
  assert.equal(children.match(/@click=\$\{\(event: MouseEvent\) => drawer\.navigate\(event\)\}/gu)?.length, 2, "the bot's own chat and each session it started");
  assert.doesNotMatch(children, /preventDefault/u, "the shell's delegated listener still opens the link");
  assert.match(source, /\$\{expanded && queue \? botStartedSessions\(bot, queue, props\.now, drawer\) : nothing\}/u);
});

test("the bot panel offers the Inspector activity view and a Work Tree toggle when it started sessions", () => {
  const started = startedSession("s-lead", "Motion PR", { status: "running", updatedAt: at(2) });
  const overview = markup(renderBotPanel(overviewProps({
    queue: botWorkQueue([started]),
    expanded: false,
    onToggle: () => {},
    tree: {
      session: startedSession("bot-sess", "Chief", { bot: { id: "b1", handle: "chief", name: "Chief" } }),
      kind: "bot",
      edge: "root",
      depth: 0,
      rollup: { total: 2, active: 1, waiting: 0, failed: 0 },
      children: [{ session: started, kind: "agent", edge: "created-by-bot", depth: 1, rollup: { total: 1, active: 1, waiting: 0, failed: 0 }, children: [] }],
    },
    mode: "tree",
    onMode: () => {},
  })));
  assert.match(overview, /data-panel-link=activity/u);
  assert.match(overview, /<hui-agent-tree/u);

  const activity = markup(renderBotPanel({
    ...overviewProps({ queue: botWorkQueue([]), expanded: false, onToggle: () => {} }),
    view: "activity",
  }));
  assert.match(activity, /<hui-activity-view[^>]*\bcompact\b/u);
});

/** The trees a rendered panel hands `<hui-agent-tree>` through its `.roots` binding. */
function treeRoots(value: unknown): readonly AgentTreeNode[] | undefined {
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = treeRoots(item);
      if (found) return found;
    }
    return undefined;
  }
  if (!value || typeof value !== "object" || !("strings" in value && "values" in value)) return undefined;
  const template = value as { strings: readonly string[]; values: readonly unknown[] };
  for (const [index, part] of template.strings.entries()) {
    if (part.includes(".roots=")) return template.values[index] as readonly AgentTreeNode[];
  }
  for (const bound of template.values) {
    const found = treeRoots(bound);
    if (found) return found;
  }
  return undefined;
}

/** The finished toggle's click handler, wherever the panel drew it. */
function finishedHandler(value: unknown): ((event: unknown) => void) | undefined {
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = finishedHandler(item);
      if (found) return found;
    }
    return undefined;
  }
  if (!value || typeof value !== "object" || !("strings" in value && "values" in value)) return undefined;
  const template = value as { strings: readonly string[]; values: readonly unknown[] };
  if (template.strings.join("").includes('data-testid="bot-work-finished"')) {
    return template.values.find((bound): bound is (event: unknown) => void => typeof bound === "function");
  }
  for (const bound of template.values) {
    const found = finishedHandler(bound);
    if (found) return found;
  }
  return undefined;
}

test("the bot panel's Work Tree draws live children and folds finished ones behind Show N finished", () => {
  const createdBy = { id: "b1", handle: "ada", name: "Ada" };
  const chat = startedSession("chat-b1", "Chat with Ada", { bot: { id: "b1", handle: "ada", name: "Ada" } });
  const live = startedSession("s-live", "Ship the rail", { status: "running", createdBy });
  const done = startedSession("s-done", "Read the old logs", { createdBy });
  const tree: AgentTreeNode = {
    session: chat,
    kind: "bot",
    edge: "root",
    depth: 0,
    rollup: { total: 3, active: 1, waiting: 0, failed: 0 },
    children: [
      { session: live, kind: "agent", edge: "created-by-bot", depth: 1, rollup: { total: 1, active: 1, waiting: 0, failed: 0 }, children: [] },
      { session: done, kind: "agent", edge: "created-by-bot", depth: 1, rollup: { total: 1, active: 0, waiting: 0, failed: 0 }, children: [] },
    ],
  };
  const work = (overrides: Partial<BotPanelProps["work"]> = {}): BotPanelProps["work"] => ({
    queue: botWorkQueue([live, done]), expanded: false, onToggle: () => {}, tree, mode: "tree", onMode: () => {}, ...overrides,
  });

  const folded = renderBotPanel(overviewProps(work()));
  assert.deepEqual(treeRoots(folded)?.[0]?.children.map((node) => node.session.id), ["s-live"], "the finished session folds away by default");
  const foldedMarkup = markup(folded);
  assert.match(foldedMarkup, /data-testid="bot-work-finished"/u);
  assert.match(foldedMarkup, />Show 1 finished</u);
  const foldedAt = foldedMarkup.indexOf('data-testid="bot-work-finished"');
  assert.match(foldedMarkup.slice(foldedMarkup.lastIndexOf("<button", foldedAt), foldedAt + 240), /\baria-expanded=false/u);

  const shown = renderBotPanel(overviewProps(work({ treeShowFinished: true })));
  assert.deepEqual(treeRoots(shown)?.[0]?.children.map((node) => node.session.id).sort(), ["s-done", "s-live"], "showing finished passes the full tree");
  const shownMarkup = markup(shown);
  assert.match(shownMarkup, />Hide finished</u, "the open toggle names what it folds back");
  const shownAt = shownMarkup.indexOf('data-testid="bot-work-finished"');
  assert.match(shownMarkup.slice(shownMarkup.lastIndexOf("<button", shownAt), shownAt + 240), /\baria-expanded=true/u);

  let toggles = 0;
  const clickable = renderBotPanel(overviewProps(work({ onTreeShowFinished: () => { toggles += 1; } })));
  const handler = finishedHandler(clickable);
  assert.ok(handler, "the finished toggle carries a click handler");
  handler({});
  assert.equal(toggles, 1, "the toggle reports to the bots controller");
});

/* ── the Bots landing board ───────────────────────────────────────────────── */

const boardDefaults = {
  mobileNav: false,
  onToggleNavigation: () => {},
  onOpenBot: () => {},
  onOpenSession: () => {},
  onCreate: () => {},
  expandedBotId: "",
  onToggleBot: () => {},
  now: NOW,
};

function sessionGroup(label: string, sessions: readonly SessionView[]): SessionGroup {
  return { label, sessions: [...sessions] };
}

function botChat(bot: BotView): SessionView {
  return startedSession(bot.sessionId, `Chat with ${bot.name}`, { bot: { id: bot.id, handle: bot.handle, name: bot.name } });
}

function startedBy(id: string, title: string, bot: BotView, overrides: Partial<SessionView> = {}): SessionView {
  return startedSession(id, title, { createdBy: { id: bot.id, handle: bot.handle, name: bot.name }, ...overrides });
}

function helperSession(id: string, title: string, parentId: string, overrides: Partial<SessionView> = {}): SessionView {
  return startedSession(id, title, {
    parentId,
    subagent: { taskId: `task-${id}`, label: title, status: "completed", startedAt: at(0), updatedAt: at(0), endedAt: at(1) },
    ...overrides,
  });
}

/** The one toggle button's click handler for a bot, wherever the board drew it. */
function boardToggleHandler(value: unknown, botId: string): ((event: unknown) => void) | undefined {
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = boardToggleHandler(item, botId);
      if (found) return found;
    }
    return undefined;
  }
  if (!value || typeof value !== "object" || !("strings" in value && "values" in value)) return undefined;
  const template = value as { strings: readonly string[]; values: readonly unknown[] };
  const toggle = template.strings.findIndex((part) => part.includes("bot-board__toggle"));
  if (toggle >= 0 && template.values.includes(`bot-crew-${botId}`)) {
    for (let index = toggle; index < template.strings.length - 1; index += 1) {
      const bound = template.values[index];
      if (template.strings[index]!.includes("@click=") && typeof bound === "function") return bound as (event: unknown) => void;
    }
  }
  for (const bound of template.values) {
    const found = boardToggleHandler(bound, botId);
    if (found) return found;
  }
  return undefined;
}

test("the Bots landing board's empty state explains a bot, offers Create a bot, and draws a decorative one-lane ghost of bot cards", () => {
  const board = buildBotsBoard({ bots: [], work: new Map(), groups: [] });
  const page = markup(renderBotsBoard({ board, ...boardDefaults, mobileNav: true }));
  assert.match(page, /<div class="bot-workspace bot-workspace--board" data-testid="bots-board">/u);
  assert.match(page, /aria-label="Open navigation"\s+aria-controls="primary-navigation-drawer" aria-expanded="false"/u);
  assert.match(page, /<h2 class="transcript__title chat-pane__session-title">Bots<\/h2>/u);
  assert.match(page, />Your first bot starts here</u);
  assert.match(page, /A bot is a named agent with one permanent chat, its own model, a memory and a workspace\. Create one and it asks what to call it\./u);
  assert.equal(page.match(/>Create a bot</gu)?.length, 1);
  assert.match(page, /class="bot-board__tray bot-board__tray--ghost" aria-hidden="true"/u);
  assert.equal(page.match(/<h3 class="bot-board__lane-title">Your bots<\/h3>/gu)?.length, 1, "only the bot overview lane is drawn");
  assert.ok(page.includes("A bot with a name and a memory"));
  assert.doesNotMatch(page, /Delegated sessions/u);
  assert.doesNotMatch(page, /Outputs/u);
  assert.doesNotMatch(page, /Pull requests · Routines · Sessions/u);
  assert.doesNotMatch(page, /No bots yet/u);
  assert.doesNotMatch(page, /No delegated sessions yet/u);
  assert.doesNotMatch(page, />New bot</u);
  assert.doesNotMatch(page, /Import bot…/u);
  // The illustration is one lane of ghost bot cards inside the aria-hidden tray: no connectors and no other rows.
  const ghost = page.slice(page.indexOf('class="bot-board__tray bot-board__tray--ghost"'));
  assert.match(ghost, /aria-hidden="true"/u);
  assert.equal(ghost.match(/class="bot-board__ghost-card"/gu)?.length, 3);
  assert.doesNotMatch(ghost, /bot-board__connector/u);
  // Without a phone drawer there is no Open navigation button.
  const wide = markup(renderBotsBoard({ board, ...boardDefaults }));
  assert.doesNotMatch(wide, /aria-label="Open navigation"/u);
});

test("the collapsed board is an overview of bot cards, each with an expand toggle and no crew tree in the DOM", () => {
  const ada = botView("ada", { name: "Ada", title: "Reviewer", status: "running", updatedAt: at(5), avatar: { color: "#d23ce0" } });
  const bo = botView("bo", { name: "Bo", updatedAt: at(4) });
  const quiet = botView("quiet", { name: "Quiet", updatedAt: at(3) });
  const work = botWorkQueues(new Map([
    ["ada", [
      startedSession("s-latest", "Answer the review", { status: "waiting", updatedAt: at(45) }),
      startedSession("s-run", "Run the board", { status: "running", updatedAt: at(44) }),
    ]],
    ["bo", [startedSession("s-bo", "Helper pass", { status: "error", updatedAt: at(43) })]],
  ]));
  const groups = [sessionGroup("g", [
    botChat(ada), botChat(bo),
    startedBy("s-latest", "Answer the review", ada, { status: "waiting", updatedAt: at(45) }),
    startedBy("s-run", "Run the board", ada, { status: "running", updatedAt: at(44) }),
    helperSession("s-latest-helper", "Quick researcher", "s-latest", { status: "running", updatedAt: at(43) }),
    startedBy("s-bo", "Helper pass", bo, { status: "error", updatedAt: at(42) }),
    // A settled session the board neither counts nor draws: it lives in the bot panel's Work lanes.
    startedBy("s-done", "Old finished pass", ada, { updatedAt: at(41) }),
  ])];
  const board = buildBotsBoard({ bots: [ada, bo, quiet], work, groups });
  assert.deepEqual(board.bots.map((card) => card.name), ["Ada", "Bo", "Quiet"]);
  assert.equal(board.bots[0]!.delegated, 3, "two live started sessions and one live nested subagent for Ada");
  const page = markup(renderBotsBoard({ board, ...boardDefaults }));
  assert.match(page, /data-testid="bots-board"/u);
  assert.match(page, /Every bot you run\. Open a bot to see the sessions and subagents it is working on\./u);
  assert.equal(page.match(/>Create a bot</gu)?.length, 1, "one Create a bot button in the intro");
  assert.equal(page.match(/<button/gu)?.length, 4, "Create a bot and one expand toggle per bot");
  assert.doesNotMatch(page, />New bot</u);
  assert.doesNotMatch(page, /Import bot…/u);
  assert.doesNotMatch(page, /Delegated sessions/u);
  assert.doesNotMatch(page, /Outputs/u);
  assert.match(page, /<h3 class="bot-board__lane-title" id="bots-board-lane-bots">Your bots<\/h3>/u);
  assert.match(page, /<div class="bot-board__overview-head">\s*<h3 class="bot-board__lane-title" id="bots-board-lane-bots">Your bots<\/h3>\s*<div class="bot-board__fleet">/u,
    "the fleet summary sits beside the Your bots heading");
  assert.match(page, /class="bot-board__fleet-count">3 bots</u);
  assert.match(page, /class="bot-board__fleet-count">4 active</u);
  assert.match(page, /class="bot-board__pill bot-board__pill--working">2 working</u);
  assert.match(page, /class="bot-board__pill bot-board__pill--waiting">1 waiting</u);
  assert.match(page, /class="bot-board__pill bot-board__pill--failed">1 failed</u);
  assert.match(page, /<ul class="bot-board__cards" aria-labelledby="bots-board-lane-bots">/u);
  assert.doesNotMatch(page, /aria-label="(?:Bots on this gateway|Workspaces bots started|What bots produced)"/u);
  // Bot identity links keep their names and open their chat; each card's li carries the bot color for accents only.
  assert.match(page, /<li class="bot-board__cell" data-bot-id=ada style=--bot-color: #d23ce0>\s*<div class="bot-board__card">\s*<a class="bot-card" href=\/bots\/ada\s+aria-label=Open Ada's chat, Reviewer: working, 2 active sessions, 2 working, 1 waiting/u);
  assert.match(page, /<li class="bot-board__cell" data-bot-id=bo style=--bot-color: #[0-9a-f]{6}>/u);
  assert.match(page, /<li class="bot-board__cell" data-bot-id=bo[\s\S]*?aria-label=Open Bo's chat: sleeping, 1 active session, 1 failed/u);
  assert.match(page, /<li class="bot-board__cell" data-bot-id=quiet[\s\S]*?aria-label=Open Quiet's chat: sleeping, No active work/u);
  assert.ok(page.includes("Reviewer · working"));
  assert.ok(page.includes("2 active sessions"));
  assert.doesNotMatch(page, /in flight/u, "the board card shows crew status pills, not the roster's in-flight count");
  assert.ok(page.includes("1 active session"));
  assert.ok(!page.includes("Old finished pass"), "a finished session is neither counted nor drawn on the board");
  // A bot with no session in flight and no live crew node says so in one plain stat, with no session count beside it.
  assert.match(page, /<span class="bot-card__stats">\s*<span class="bot-card__stat">No active work<\/span>\s*<\/span>/u);
  assert.ok(!page.includes("No active sessions"), "a card never prints an empty session count");
  assert.match(page, /class="bot-card__stat bot-card__stat--working">2 working</u);
  assert.match(page, /class="bot-card__stat bot-card__stat--waiting">1 waiting</u);
  assert.match(page, /class="bot-card__stat bot-card__stat--failed">1 failed</u);
  assert.match(page, /class="bot-card__name" data-hui-tooltip=Ada>Ada<\/span>/u, "a long bot name on the card keeps its full text in HUI's tooltip");
  // Every bot has an expand toggle outside its link, with aria-expanded, aria-controls and a named action.
  assert.match(page, /<button type="button" class="bot-board__toggle" aria-expanded=false\s+aria-controls=bot-crew-ada aria-label=Show 3 active nodes by Ada/u);
  assert.match(page, /<button type="button" class="bot-board__toggle" aria-expanded=false\s+aria-controls=bot-crew-bo aria-label=Show 1 active node by Bo/u);
  assert.match(page, /<button type="button" class="bot-board__toggle bot-board__toggle--quiet" aria-expanded=false\s+aria-controls=bot-crew-quiet aria-label=Show 0 active nodes by Quiet/u);
  assert.match(page, /<span class="bot-board__toggle-count" aria-hidden="true">3<\/span>/u);
  assert.match(page, /<span class="bot-board__toggle-count" aria-hidden="true">0<\/span>/u);
  // Collapsed bots draw no tree and no crew region: the tree DOM is only created when a card is expanded.
  assert.doesNotMatch(page, /<hui-agent-tree/u);
  assert.doesNotMatch(page, /data-testid="bot-crew"/u);
  assert.doesNotMatch(page, /class="bot-board__crew/u);

  // The toggle reports the bot's id to the app.
  const toggled: string[] = [];
  const clickable = renderBotsBoard({ board, ...boardDefaults, onToggleBot: (id) => { toggled.push(id); } });
  const handler = boardToggleHandler(clickable, "ada");
  assert.ok(handler, "the expand toggle carries a click handler");
  handler({});
  assert.deepEqual(toggled, ["ada"]);
});

test("an expanded bot draws its crew region with an agent tree bound to its crew, and other bots stay collapsed", () => {
  const ada = botView("ada", { name: "Ada", title: "Reviewer", updatedAt: at(5), avatar: { color: "#d23ce0" } });
  const bo = botView("bo", { name: "Bo", updatedAt: at(4) });
  const groups = [sessionGroup("g", [
    botChat(ada), botChat(bo),
    startedBy("s-one", "Ship the board", ada, { status: "running", updatedAt: at(9) }),
    startedBy("s-two", "Second session", ada, { status: "waiting", updatedAt: at(8) }),
    helperSession("s-child", "Quick researcher", "s-one", { status: "running", updatedAt: at(7) }),
    startedBy("s-bo", "Bo's helper", bo, { status: "running", updatedAt: at(6) }),
  ])];
  const board = buildBotsBoard({ bots: [ada, bo], work: new Map(), groups });
  const opened = renderBotsBoard({ board, ...boardDefaults, expandedBotId: "ada" });
  const page = markup(opened);
  // The expanded card spans the overview width and its toggle says it is expanded.
  assert.match(page, /<li class="bot-board__cell bot-board__cell--expanded" data-bot-id=ada/u);
  assert.match(page, /<li class="bot-board__cell" data-bot-id=bo/u);
  assert.match(page, /<button type="button" class="bot-board__toggle" aria-expanded=true\s+aria-controls=bot-crew-ada aria-label=Hide 3 active nodes by Ada/u);
  assert.match(page, /<button type="button" class="bot-board__toggle" aria-expanded=false\s+aria-controls=bot-crew-bo aria-label=Show 1 active node by Bo/u);
  // Only Ada's crew region and tree are drawn, with the crew bound as the tree's roots and the app's clock and opener.
  assert.equal(page.match(/data-testid="bot-crew"/gu)?.length, 1);
  assert.match(page, /<div class="bot-board__crew" id=bot-crew-ada role="region" aria-label=Ada's active sessions and subagents data-testid="bot-crew">/u);
  assert.equal(page.match(/<hui-agent-tree/gu)?.length, 1);
  assert.match(page, /<hui-agent-tree tabindex="0"[^>]*\.roots=[^>]*\.now=\d+/u,
    "the crew tree is one keyboard tab stop, so its sideways scroll works without a pointer");
  const roots = treeRoots(opened);
  assert.deepEqual(roots?.map((node) => node.session.id).sort(), ["s-one", "s-two"]);
  assert.deepEqual(roots?.find((node) => node.session.id === "s-one")?.children.map((node) => node.session.id), ["s-child"]);
  assert.equal(board.bots[0]!.delegated, 3);

  // A bot with no delegates still expands, saying so instead of drawing a tree.
  const quiet = botView("quiet", { name: "Quiet", updatedAt: at(3) });
  const quietBoard = buildBotsBoard({ bots: [quiet], work: new Map(), groups: [] });
  const quietPage = markup(renderBotsBoard({ board: quietBoard, ...boardDefaults, expandedBotId: "quiet" }));
  assert.match(quietPage, /<div class="bot-board__crew" id=bot-crew-quiet role="region" aria-label=Quiet's active sessions and subagents data-testid="bot-crew">/u);
  assert.ok(quietPage.includes("Quiet has no active sessions or subagents."));
  assert.doesNotMatch(quietPage, /<hui-agent-tree/u);
});

test("the board is an accordion: one expandedBotId opens only that bot's crew while every other card stays collapsed", () => {
  const chief = botView("chief", { name: "Chief of Staff", updatedAt: at(5) });
  const board = botView("board", { name: "Board Bot", updatedAt: at(4) });
  const groups = [sessionGroup("g", [
    botChat(chief), botChat(board),
    startedBy("s-chief", "Ship the board", chief, { status: "running", updatedAt: at(9) }),
  ])];
  const built = buildBotsBoard({ bots: [chief, board], work: new Map(), groups });
  // The app keeps one open bot id, so rendering with the second bot open closes the first bot's crew.
  const page = markup(renderBotsBoard({ ...boardDefaults, board: built, expandedBotId: "board" }));
  assert.equal(page.match(/data-testid="bot-crew"/gu)?.length, 1, "only one crew region exists at a time");
  assert.match(page, /<li class="bot-board__cell" data-bot-id=chief style=--bot-color: #[0-9a-f]{6}>/u);
  assert.match(page, /<li class="bot-board__cell bot-board__cell--expanded" data-bot-id=board style=--bot-color: #[0-9a-f]{6}>/u);
  assert.match(page, /aria-expanded=false\s+aria-controls=bot-crew-chief/u);
  assert.match(page, /aria-expanded=true\s+aria-controls=bot-crew-board/u);
  assert.ok(page.includes("Board Bot has no active sessions or subagents."));
  // The chief's only live work is the session it started, so its card carries no session stat and reads 1 working;
  // Board Bot has nothing live at all and reads No active work.
  assert.match(page, /aria-label=Open Chief of Staff's chat: sleeping, 1 working\n/u);
  assert.match(page, /aria-label=Open Board Bot's chat: sleeping, No active work\n/u);
  assert.match(page, /<span class="bot-card__stats">\s*<span class="bot-card__stat bot-card__stat--working">1 working<\/span>\s*<\/span>/u);
  assert.doesNotMatch(page, /id=bot-crew-chief/u);
  // The fleet summary never shows a pill for a count that is zero.
  assert.match(page, /class="bot-board__fleet-count">2 bots</u);
  assert.match(page, /class="bot-board__fleet-count">1 active</u);
  assert.match(page, /class="bot-board__pill bot-board__pill--working">1 working</u);
  assert.doesNotMatch(page, /bot-board__pill--(?:waiting|failed)/u, "no pill for a count of zero");
});

test("a roster row keeps a chief's group suffix visible when its name truncates, and shows the full name in a tooltip", () => {
  const chief = botView("chief", { name: "Chief of Staff · Stress A", updatedAt: at(5) });
  const scout = botView("scout", { name: "Scout", updatedAt: at(4) });
  const page = markup(renderBotRoster({
    bots: [chief, scout], query: "", showHidden: false, showArchived: false, activeBotId: "", menuFor: "", pendingId: "", now: NOW,
    onToggleSessions: () => {},
  } as unknown as BotRosterProps, { navigate: () => {}, dialog: () => {} }));
  // The last " · " splits head (with its dot) from a suffix that never shrinks or ellipsises.
  assert.match(page, /<span class="bot-row__name sidebar-recent-session__name" data-hui-tooltip=Chief of Staff · Stress A><span class="bot-row__name-head">Chief of Staff · <\/span><span class="bot-row__name-tail">Stress A<\/span><\/span>/u);
  assert.match(page, /aria-label=Chief of Staff · Stress A, sleeping/u, "the row's full accessible name is unchanged");
  // A name without a separator is one shrinkable span, with the same tooltip and class.
  assert.match(page, /<span class="bot-row__name sidebar-recent-session__name" data-hui-tooltip=Scout><span class="bot-row__name-head">Scout<\/span><\/span>/u);
  assert.equal(page.match(/bot-row__name-tail/gu)?.length, 1, "only the chief row carries a suffix span, with no empty one for Scout");
  const css = readFileSync(new URL("../styles/bots.css", import.meta.url), "utf8");
  const head = between(css, ".app-shell .bot-row__name-head {", "}");
  assert.match(head, /min-width:\s*0;/u);
  assert.match(head, /overflow:\s*hidden;/u);
  assert.match(head, /text-overflow:\s*ellipsis;/u);
  assert.match(head, /white-space:\s*nowrap;/u);
  assert.match(between(css, ".app-shell .bot-row__name-tail {", "}"), /flex:\s*none;/u, "the group suffix stays visible whatever the name length");
});

test("the board's styles make an overview grid, expand a card to full width, scope Agent Crew overrides to the crew tray and stack at 640px", () => {
  const css = readFileSync(new URL("../styles/bots.css", import.meta.url), "utf8");
  const start = css.indexOf("/* ── Bots landing board");
  assert.ok(start >= 0, "the board's own section exists");
  const section = css.slice(start);
  assert.doesNotMatch(section, /backdrop-filter/u);
  assert.doesNotMatch(section, /\.session-card|\.output-card|\.bot-board__connector|\.bot-board__cards--sessions/u, "obsolete board styles are gone");
  assert.match(between(section, ".bot-board {", "}"), /overflow-y:\s*auto;/u, "the board scrolls in the workspace, not the page");
  assert.match(between(section, ".bot-board {", "}"), /min-height:\s*0;/u, "and can shrink to the workspace's height");
  assert.match(between(section, ".bot-board__cards,", "}"), /repeat\(auto-fit, minmax\(min\(100%, 250px\), 1fr\)\)/u,
    "bot cards reflow in a responsive overview grid without overflowing");
  assert.match(between(section, ".bot-board__cell--expanded {", "}"), /grid-column:\s*1 \/ -1;/u,
    "an expanded bot spans the whole overview width so its crew has room");
  const tray = between(section, ".bot-board__crew {", "}");
  assert.match(tray, /border:/u);
  assert.match(tray, /border-radius:/u);
  assert.match(tray, /background:\s*color-mix\(/u);
  assert.match(section, /\.bot-board__crew::before \{[^}]*height:\s*13px;/u, "a stem connects the card header to the crew tray");
  // A crew wider than the tray scrolls sideways instead of squeezing or wrapping its cards into narrower columns.
  const scroller = between(section, ".bot-board__crew hui-agent-tree {", "}");
  assert.match(scroller, /overflow-x:\s*auto;/u, "the crew tray's tree scrolls sideways");
  assert.match(scroller, /overscroll-behavior-x:\s*contain;/u, "scrolling the crew never runs into the browser's back gesture");
  const roots = between(section, ".bot-board__crew .at-roots {", "}");
  assert.match(roots, /flex-direction:\s*row;[\s\S]*?flex-wrap:\s*nowrap;/u,
    "every delegated root stays on one row, so the tray scrolls rather than wrapping a card onto a second row");
  assert.match(roots, /width:\s*max-content;/u, "the root list is as wide as the crew, so the connector bus spans it");
  assert.match(roots, /min-width:\s*100%;/u, "a crew that fits keeps the tray's width and centers in it");
  assert.match(between(section, ".bot-board__crew .at-roots > .at-node {", "}"), /width:\s*clamp\(320px, 34vw, 400px\);/u,
    "a root card keeps a readable width in the scrolled row");
  assert.match(between(section, ".bot-board__crew .at-card__title {", "}"), /-webkit-line-clamp:\s*2;/u,
    "a crew card wraps its session title onto a second line instead of cutting it short");
  assert.match(section, /\.bot-board__crew .at-roots::before \{[^}]*height:\s*1\.5px;/u, "a connector bus sits above the root cards");
  assert.match(section, /\.bot-board__crew \.at-roots > \.at-node::before \{[^}]*width:\s*1\.5px;/u, "each root card hangs from a stem");
  assert.match(section, /\.bot-board__crew \.at-branch__list \{[^}]*flex-direction:\s*column;/u, "nested subagents keep their indented column");
  // Every agent tree override is scoped under the crew tray; nothing touches the shared .at-* rules.
  assert.doesNotMatch(section, /(^|\n)\s*\.at-/u, "the embedded tree overrides stay scoped under .bot-board__crew");
  assert.doesNotMatch(readFileSync(new URL("../styles/agent-activity.css", import.meta.url), "utf8"), /\.bot-board__crew/u);
  assert.match(between(section, ".bot-board__ghost-card {", "}"), /border:\s*1px dashed/u);
  assert.match(between(section, ".bot-board__tray--ghost {", "}"), /border-style:\s*dashed;/u);
  assert.match(section, /box-shadow:\s*var\(--focus-ring\);/u, "links and toggles show the focus ring");
  assert.match(section, /@media \(hover: hover\)/u, "hover styles stay behind a hover-capable pointer");
  assert.doesNotMatch(section, /color:[^;\n}]*--bot-color/u, "the bot's color is never a text color");
  assert.match(section, /background:\s*var\(--bot-color,\s*var\(--accent\)\);/u, "it fills the accent top rule");
  const small = mediaBlocks(section).find(({ prelude }) => prelude === "(max-width: 640px)");
  assert.ok(small, "the 640px media query exists");
  assert.match(small.body, /\.bot-board__cards,[\s\S]*?grid-template-columns:\s*minmax\(0, 1fr\);/u, "cards stack in one column on a phone");
  assert.match(small.body, /\.bot-board__crew::before \{\s*display:\s*none;/u, "the tray stem hides on a narrow screen");
  const phoneRoots = between(small.body, ".bot-board__crew .at-roots {", "}");
  assert.ok(phoneRoots.startsWith(".bot-board__crew .at-roots {"), "the 640px block restates the crew's root list");
  assert.match(small.body, /\.bot-board__crew hui-agent-tree \{\s*overflow-x:\s*visible;/u,
    "the tray stops scrolling sideways on a phone, where the roots stack at its width");
  assert.match(phoneRoots, /flex-direction:\s*column;/u, "delegated roots stack on a phone");
  assert.match(phoneRoots, /align-items:\s*stretch;/u, "each root takes the tray's width");
  assert.match(phoneRoots, /width:\s*auto;/u, "the stacked list gives up the crew's max-content width");
  assert.match(phoneRoots, /flex-wrap:\s*nowrap;/u,
    "the stacked column keeps nowrap, so no long session title sizes the line to max-content and overflows the tray");
  assert.match(between(small.body, ".bot-board__crew .at-roots > .at-node {", "}"), /width:\s*auto;/u,
    "a stacked root takes the tray's width instead of the scrolled row's card width");
  assert.match(small.body, /\.bot-board__crew \.at-roots::before,\s*\.bot-board__crew \.at-roots > \.at-node::before,\s*\.bot-board__crew \.at-roots > \.at-node::after \{\s*display:\s*none;\s*\}/u,
    "the connector bus, stems and dots hide on a narrow screen");
});

test("the Work head keeps its counts and Lanes|Tree switch anchored when the finished toggle appears", () => {
  const createdBy = { id: "b1", handle: "ada", name: "Ada" };
  const chat = startedSession("chat-b1", "Chat with Ada", { bot: { id: "b1", handle: "ada", name: "Ada" } });
  const live = startedSession("s-live", "Ship the rail", { status: "running", createdBy });
  const done = startedSession("s-done", "Read the old logs", { createdBy });
  const tree: AgentTreeNode = {
    session: chat,
    kind: "bot",
    edge: "root",
    depth: 0,
    rollup: { total: 3, active: 1, waiting: 0, failed: 0 },
    children: [
      { session: live, kind: "agent", edge: "created-by-bot", depth: 1, rollup: { total: 1, active: 1, waiting: 0, failed: 0 }, children: [] },
      { session: done, kind: "agent", edge: "created-by-bot", depth: 1, rollup: { total: 1, active: 0, waiting: 0, failed: 0 }, children: [] },
    ],
  };
  const work = (mode: "lanes" | "tree", treeShowFinished = false): BotPanelProps["work"] => ({
    queue: botWorkQueue([live, done]), expanded: false, onToggle: () => {},
    tree, mode, onMode: () => {}, treeShowFinished,
  });
  const head = (mode: "lanes" | "tree", treeShowFinished = false) => {
    const source = markup(renderBotPanel(overviewProps(work(mode, treeShowFinished))));
    return between(source, '<div class="bot-overview__head bot-work__head">', "</div>");
  };

  const lanesHead = head("lanes");
  const foldedHead = head("tree");
  const shownHead = head("tree", true);
  // The counts and the mode switch are the head's last two items in every state; the finished toggle only ever
  // appears ahead of them, so neither moves when it appears, flips its label or leaves.
  assert.match(lanesHead, /<h3[^>]*>Work<\/h3>\s*<span class="bot-overview__counts">[^<]+<\/span>\s*<span class="bot-work__mode">\s*<button[^>]*>Lanes<\/button>\s*<button[^>]*>Tree<\/button>\s*<\/span>\s*$/u);
  assert.match(foldedHead, /<h3[^>]*>Work<\/h3>\s*<button[^>]*data-testid="bot-work-finished"[^>]*>Show 1 finished<\/button>\s*<span class="bot-overview__counts">[^<]+<\/span>\s*<span class="bot-work__mode">/u);
  assert.match(shownHead, /<h3[^>]*>Work<\/h3>\s*<button[^>]*data-testid="bot-work-finished"[^>]*>Hide finished<\/button>\s*<span class="bot-overview__counts">[^<]+<\/span>\s*<span class="bot-work__mode">/u);

  // The CSS keeps the head on one line, holds the heading and switch at their widths, gives the finished toggle the
  // free space ahead of the counts, and leaves their right edge alone. The pressed label keeps one weight so
  // switching modes cannot change the switch's width either.
  const css = read("../styles/agent-activity.css");
  assert.match(css, /\.bot-overview__head\.bot-work__head \{ flex-wrap: nowrap; \}/u, "both classes keep the one-line head when bots.css loads after this file");
  assert.match(css, /\.bot-work__head \.bot-panel__heading,\s*\.bot-work__head \.bot-work__mode \{ flex: none; \}/u);
  assert.match(css, /\.bot-work__head \.bot-work__finished \{ flex: none; margin-inline-start: auto; padding-block: 3px; white-space: nowrap; \}/u, "the finished toggle stays inside the head's height so appearing cannot push the switch down");
  assert.match(css, /\.bot-work__head \.bot-work__finished \+ \.bot-overview__counts \{ margin-inline-start: 0; \}/u);
  assert.match(css, /\.bot-work__mode-btn \{[^}]*font-weight: 500;[^}]*\}/u, "both labels keep one weight so switching modes cannot change the switch's width");
  assert.doesNotMatch(css, /\.bot-work__mode-btn\[aria-pressed="true"\] \{[^}]*font-weight/u, "the pressed state changes colour only");
});

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test, vi } from "vitest";
import type { PowerStatus } from "../api/schema/power.ts";
import { AUTONOMY_DESCRIPTIONS } from "./effort-selector.ts";

test("effort preview owns a textContent property without destroying Lit child markers", () => {
  const source = readFileSync(new URL("./effort-selector.ts", import.meta.url), "utf8");
  assert.match(source, /class="chat-controls__effort-value"[^>]*\.textContent=\$\{shown\}/);
  assert.doesNotMatch(source, /class="chat-controls__effort-value"[^>]*>\$\{/);
});

function readStyles(path: string): string {
  const url = new URL(path, import.meta.url);
  const source = readFileSync(url, "utf8");
  return source.replace(/@import "([^"]+)";/g, (_, child: string) => readStyles(new URL(child, url).href));
}

test("home draws the launch feedback itself and leaves every chat notice to the shell's toast", async () => {
  const source = readFileSync(new URL("./home.ts", import.meta.url), "utf8");
  assert.doesNotMatch(source, /app-toast/u, "the shell's toast is drawn once, by components/ui-sdk/toast.ts");
  assert.doesNotMatch(source, /onDismissNote/u, "the page dismisses no notice of its own");
  const failed = await renderWorkerSession("idle", {
    session: undefined, workers: [], directorySuggestions: [], launchModels: [], groups: [],
    note: "Could not start that session.", noteLevel: "error",
  });
  assert.match(failed, /id="launch-feedback" data-testid="launch-feedback"/u, "the New Session page still says why its launch failed");
  assert.match(failed, /role=alert aria-atomic="true"/u, "the launch feedback is announced where it is drawn");
  assert.match(failed, /Could not start that session\./u);
  assert.doesNotMatch(failed, /app-toast/u, "no toast is drawn inside the page");
});

test("the open chat draws the sleep notice in flow between its header and its transcript, and only when handed one", async () => {
  const power: PowerStatus = { keepAwake: { state: "active", detail: "" }, lidAwake: { state: "active", detail: "" }, lidOn: true };
  const notice = { power, dismissed: false, onTurnOff: () => {}, onDismiss: () => {} };
  const html = await renderWorkerSession("idle", { powerNotice: notice });
  const header = html.indexOf('data-testid="chat-header"');
  const sleep = html.indexOf('aria-label="Sleep prevention"');
  const transcript = html.indexOf('data-testid="transcript"');
  assert.ok(header >= 0 && sleep > header && transcript > sleep, `header ${header}, notice ${sleep}, transcript ${transcript}`);
  assert.match(html, /class="chat-main__conversation-column"> <aside class="hui-update-notice" aria-label="Sleep prevention" \?inert=false>/u, "the column's first child, in flow");
  assert.doesNotMatch(await renderWorkerSession("idle"), /Sleep prevention/u, "a chat handed no notice draws none");
});

test("the composer's sign-in card waits for a failed connector tool call, and names only a connector the chat has enabled", async () => {
  const atlassian = {
    id: "atlassian", name: "Atlassian", transport: "http", url: "https://mcp.atlassian.com/v2/mcp",
    secretHeaders: [], secretEnv: [], defaultEnabled: false, exposure: "codemode", toolExposure: {},
    timeout: 60, state: "needs-auth", authenticated: false, hasResources: false,
    tools: [{ name: "get_page", fullName: "mcp__atlassian__get_page", exposure: "codemode" }],
    createdAt: "2026-12-14T00:00:00.000Z", updatedAt: "2026-12-14T00:00:00.000Z",
  };
  const idle = await renderWorkerSession("idle", { connectors: [{ ...atlassian, defaultEnabled: true }], onStartConnectorOAuth: () => {} });
  assert.doesNotMatch(idle, /chat-connector-auth/u, "a signed-out connector the chat never called draws no sign-in card above the composer");

  const failed = {
    kind: "tool", id: "t1", name: "mcp__atlassian__get_page", status: "failed", failed: true,
    output: `Connector "Atlassian" requires OAuth sign-in. Ask the operator to sign in using the Sign-in card or the Connectors page.`,
  };
  const off = await renderWorkerSession("idle", { connectors: [atlassian], transcript: [failed], onStartConnectorOAuth: () => {} });
  assert.doesNotMatch(off, /chat-connector-auth/u, "a seeded connector that ships off draws no sign-in card even after its failed call");

  const on = await renderWorkerSession("idle", { connectors: [{ ...atlassian, defaultEnabled: true }], transcript: [failed], onStartConnectorOAuth: () => {} });
  assert.match(on, /<div class="chat-connector-auth" role="region" aria-label=Sign in to Atlassian>/u, "a failed call brings the card above the composer");
  assert.match(on, /<strong>Atlassian<\/strong> requires sign-in to use its tools\./u);

  const signedIn = await renderWorkerSession("idle", {
    connectors: [{ ...atlassian, defaultEnabled: true, state: "connected" }], transcript: [failed], onStartConnectorOAuth: () => {},
  });
  assert.doesNotMatch(signedIn, /chat-connector-auth/u, "a connector signed in since the failed call hides the card");
});

const ADA = { id: "bot-ada", handle: "ada", name: "Ada", avatar: { emoji: "🦊" } };
const SESSION_STARTED_BY_ADA = {
  id: "s", title: "Build", group: "", cwd: "/repo", displayCwd: "devbox:/repo", tool: "durable", status: "idle",
  worker: { id: "w", name: "devbox" }, createdBy: { id: "bot-ada", handle: "ada", name: "Ada" },
};

/** The open chat's header alone: from its own test id up to the transcript. */
const headerOf = (html: string) => html.slice(html.indexOf('data-testid="chat-header"'), html.indexOf('data-testid="transcript"'));

test("an open chat names the bot that started it, on the title's own line", async () => {
  const html = await renderWorkerSession("idle", { session: SESSION_STARTED_BY_ADA, bots: [ADA], onOpenBot: () => {} });
  const header = headerOf(html);
  assert.match(header, /class="chat-pane__creator" data-testid="chat-pane-creator" href=\/bots\/bot-ada\b/u, "the chip leads to the bot's chat");
  assert.match(header, /Started by Ada/u);
  assert.match(header, /bot-avatar--emoji/u, "the chip carries the bot's own small face");
  // The label is the sentence's two halves, each its own element, so a header short of room drops the prefix and keeps
  // the name. The link carries the whole sentence itself, so the name a screen reader hears never shortens, and the
  // face stays decorative inside it.
  assert.match(header, /<a class="chat-pane__creator" data-testid="chat-pane-creator" href=\/bots\/bot-ada aria-label=Started by Ada /u,
    "the link is named for the bot that started the chat, whatever the chip draws");
  assert.match(header, /<span class="chat-pane__creator-face" aria-hidden="true"><span class="bot-avatar/u,
    "the face stays decorative inside the named link");
  assert.match(header, /<span class="chat-pane__creator-label"><span class="chat-pane__creator-prefix">Started by <\/span><span class="chat-pane__creator-name">Ada<\/span><\/span>/u,
    "the prefix and the name are the label's own two spans, in that order");
  assert.doesNotMatch(header, /chat-pane__creator-label">Started by/u, "the label holds no bare sentence the sheet cannot take apart");
  assert.match(header, /data-testid="session-title"/u, "the title keeps its place");
  assert.ok(header.indexOf('data-testid="session-title"') < header.indexOf('data-testid="chat-pane-creator"'), "the title comes first on the line");
  // The line is only a flex row: the title and the chip are its two siblings, the title first and the chip after it, so
  // the chip follows the title instead of landing at the header's edge. The title keeps its identity and, in the sheet,
  // the rule that ellipsizes it; the line declares no overflow of its own.
  const titleLine = header.match(/<div class="chat-pane__title-line">(.*?)<\/div>/u)?.[1] ?? "";
  assert.match(titleLine, /^<h2 class="transcript__title chat-pane__session-title" data-testid="session-title" title=Build>Build<\/h2><a class="chat-pane__creator" data-testid="chat-pane-creator" href=\/bots\/bot-ada\b/u,
    "the title and the chip are siblings in the title line, the chip after the title");
  const styles = readStyles("../styles/openclaw-chat.css");
  assert.match(styles, /\.transcript__head \.transcript__title,\s*\.transcript__head \.transcript__meta \{ display: block; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; \}/u,
    "the title still ellipsizes by the header's own rule");
  const titleInLine = styles.match(/\.chat-pane__title-line > \.transcript__title \{([^}]*)\}/u)?.[1] ?? "";
  assert.match(titleInLine, /min-width: 0;/u, "the title may shrink on the line, so its own ellipsis still applies");
  assert.doesNotMatch(titleInLine, /overflow|white-space/u, "the line lays out only; it never re-declares the title's ellipsis");
  // The chip's own rule keeps it on one line; a narrow header drops the prefix and so keeps the name, and the drawer
  // layout's chooser, which holds the line at any width, does the same.
  assert.match(styles, /\.chat-pane__creator \{[^}]*white-space: nowrap;/u, "the chip stays on one line");
  assert.match(styles, /\.transcript__head \.chat-pane__crumbs--picker \.chat-pane__creator-prefix \{ display: none; \}/u,
    "the chip drops its prefix where the chooser holds the line, so the bot's name keeps the room");
  assert.match(styles, /@container session-header \(max-width: 600px\) \{[^@]*?\.chat-pane__creator-prefix \{ display: none; \}/u,
    "a narrow header drops the prefix and keeps the name");
  assert.doesNotMatch(styles, /\.chat-pane__creator-label \{[^}]*display: none/u, "the label itself is never dropped");

  // Nothing at all without a creator, and nothing on a bot's own chat.
  assert.doesNotMatch(headerOf(await renderWorkerSession("idle", { bots: [ADA], onOpenBot: () => {} })), /chat-pane-creator/u);
  const ownChat = await renderWorkerSession("idle", {
    session: SESSION_STARTED_BY_ADA, bots: [ADA], onOpenBot: () => {},
    bot: { bot: ADA, panelOpen: false, panelId: "panel", onTogglePanel: () => {} },
  });
  assert.match(headerOf(ownChat), /bot-chat-identity/u, "a bot's chat keeps its own header");
  assert.doesNotMatch(ownChat, /chat-pane-creator/u, "a bot's own chat never says a bot started it");
});

test("a creator chip opens that bot's chat on a plain click, and leaves other clicks to the browser", async () => {
  const { renderHome } = await import("./home.ts");
  const opened: string[] = [];
  const view = renderHome(await workerSession("idle", {
    session: SESSION_STARTED_BY_ADA, bots: [ADA], onOpenBot: (botId: string) => opened.push(botId),
  }) as unknown as import("./home.ts").HomeProps);
  const click = clickHandler(view, 'class="chat-pane__creator"');
  assert.equal(typeof click, "function", "the chip binds its own click handler");
  let prevented = false;
  click!({ button: 0, preventDefault: () => { prevented = true; } } as unknown as MouseEvent);
  assert.equal(prevented, true, "the chip does not let the browser leave the app");
  assert.deepEqual(opened, ["bot-ada"], "the chip opens the bot that started the session");
  // A middle click keeps the browser's own behaviour, so its cancellation is the failure.
  click!({ button: 1, preventDefault: () => { throw new Error("a middle click is the browser's"); } } as unknown as MouseEvent);
  assert.deepEqual(opened, ["bot-ada"]);
});

test("auto-follow and scroll-to-latest target the real reference transcript scroller", async () => {
  const source = readFileSync(new URL("./home.ts", import.meta.url), "utf8");
  const { TRANSCRIPT_SCROLLER_SELECTOR } = await import("./home.ts");
  assert.equal(TRANSCRIPT_SCROLLER_SELECTOR, ".chat-thread");
  assert.match(await renderWorkerSession("idle"), /<div class="chat-thread chat-thread--direct" role="log"/u);
  assert.match(source, /class="chat-scroll-to-bottom"[^>]*\?inert=\$\{!props\.showScrollToBottom\}/);
  assert.match(source, /aria-label="Scroll to latest">\$\{icons\.arrowDown\}/);
});

test("PI choices use the original question option buttons and focus visible controls", async () => {
  const source = readFileSync(new URL("./home.ts", import.meta.url), "utf8");
  const { QUESTION_FOCUS_SELECTOR } = await import("./home.ts");
  assert.match(source, /class="chat-question-panel__option" role="radio" aria-checked="false"/);
  assert.match(source, /class="chat-question-panel__option-marker"/);
  assert.match(source, /option\.setAttribute\("aria-checked", String\(selected\)\)/);
  assert.equal(QUESTION_FOCUS_SELECTOR, '.session-question-card :is([role="radio"], [role="checkbox"])[tabindex="0"], .session-question-card input:not([type="hidden"]), .session-question-card textarea');
  assert.match(await renderWorkerSession("waiting", { question: { id: "q", method: "input", title: "Name?" } }), /<form class="session-question-card chat-question-panel"/u);
  assert.doesNotMatch(source, /input type="radio" name="answer"/);
});

test("the dynamic queue is announced as a polite live status", () => {
  const source = readFileSync(new URL("./home.ts", import.meta.url), "utf8");

  assert.match(source, /class="chat-queue"\s+role="status"/);
  assert.match(source, /role="status"\s+aria-live="polite"\s+aria-atomic="false"/);
  assert.match(source, /aria-label="Queued messages"/);
});

test("the queue offers sending its steers now, only while one is queued", async () => {
  const steering = await renderWorkerSession("running", { streaming: true, queue: { steering: ["How is it going?", "Skip the slow part."], followUp: [] } });
  assert.match(steering, /class="chat-queue__send-now"/u);
  assert.match(steering, /title="Stops this turn and sends every steered message now"/u);
  assert.match(steering, /<span>Send now<\/span>/u);
  const queuedFollowUp = await renderWorkerSession("running", { streaming: true, queue: { steering: [], followUp: ["later"] } });
  assert.doesNotMatch(queuedFollowUp, /chat-queue__send-now/u);
  // PI keeps its steering queue through Stop and delivers it with the next run, so there is nothing to force there.
  const pi = await renderWorkerSession("running", { streaming: true, session: { id: "s", title: "Build", group: "", cwd: "/repo", displayCwd: "repo", tool: "pi", status: "running" }, queue: { steering: ["How is it going?"], followUp: [] } });
  assert.match(pi, /class="chat-queue__item/u);
  assert.doesNotMatch(pi, /chat-queue__send-now/u);
});

test("a queued row draws one chip per attachment, and none when its message carries no file", async () => {
  const withFiles = await renderWorkerSession("running", {
    streaming: true,
    queue: {
      steering: [], followUp: ["look at these"],
      items: [{
        id: "q1", text: "look at these", mode: "followUp",
        attachments: [{ name: "shot.png", kind: "image", mimeType: "image/png" }, { name: "notes.pdf", kind: "file" }],
      }],
    },
  });
  assert.match(withFiles, /class="chat-queue__attachments" role="list" aria-label="Attachments"/u);
  // Each chip is one listitem named by its file and whether it is an image or a file, so a screen reader hears the kind
  // the row's icon only shows; `title` stays the bare name. An image and a file draw different icons.
  const chips = [...withFiles.matchAll(/class="chat-queue__attachment" role="listitem" aria-label=(.+?) title=(\S+)>(.*?)<span class="chat-queue__attachment-name">([^<]+)<\/span>/gu)]
    .map(([, label, title, icon, name]) => ({ label, title, icon, name }));
  assert.deepEqual(chips.map(({ label, title, name }) => ({ label, title, name })), [
    { label: "shot.png, image", title: "shot.png", name: "shot.png" },
    { label: "notes.pdf, file", title: "notes.pdf", name: "notes.pdf" },
  ]);
  assert.notEqual(chips[0]?.icon, chips[1]?.icon, "an image and a file draw their own icon");
  // The chips' group precedes the message's own text in the copy, so the row reads as the files, then what it says.
  const chipsAt = withFiles.indexOf('class="chat-queue__attachments"');
  const textAt = withFiles.indexOf('class="chat-queue__text"');
  assert.ok(chipsAt >= 0 && textAt > chipsAt, `the text is drawn after the chips: chips ${chipsAt}, text ${textAt}`);
  assert.ok(withFiles.slice(textAt).startsWith('class="chat-queue__text" title=look at these>look at these</span>'),
    "and it is the message's own text that follows them");

  // Editing the text still shows what the row will send: the chips stay above the row's own editor.
  const editing = await renderWorkerSession("running", {
    streaming: true,
    queueEditingId: "q1",
    queueEditingText: "look at these",
    queue: {
      steering: [], followUp: ["look at these"],
      items: [{
        id: "q1", text: "look at these", mode: "followUp",
        attachments: [{ name: "shot.png", kind: "image" }],
      }],
    },
  });
  assert.match(editing, /class="chat-queue__attachments" role="list" aria-label="Attachments"/u, "the editor still shows the attachments");
  const editorAt = editing.indexOf('<textarea class="chat-queue__edit-input"');
  assert.ok(editorAt >= 0 && editorAt > editing.indexOf('class="chat-queue__attachments"'),
    `the row is edited in its own textarea, drawn under the chips: chips ${editing.indexOf('class="chat-queue__attachments"')}, editor ${editorAt}`);

  // A follow-up the runtime holds is reported as text alone, so its row has no chip to draw.
  const without = await renderWorkerSession("running", { streaming: true, queue: { steering: [], followUp: ["later"] } });
  assert.match(without, /class="chat-queue__item/u, "the row itself is drawn");
  assert.doesNotMatch(without, /chat-queue__attachment/u, "a message with no attachment draws no chip");
  // HUI's own editable queue carries attachments, so its row with none draws no chip either.
  const editableWithout = await renderWorkerSession("running", {
    streaming: true,
    queue: { steering: [], followUp: [], items: [{ id: "q1", text: "no files", mode: "followUp" }] },
  });
  assert.ok(editableWithout.includes('<div class="chat-queue__copy"><span class="chat-queue__text" title=no files>no files</span>'),
    "an editable row with no attachment draws its text and nothing above it");
  assert.doesNotMatch(editableWithout, /chat-queue__attachment/u, "and no chip");
});

test("the queued row's chips are one scrollable rail, so every name stays readable and the edge that hides chips fades", async () => {
  const source = readFileSync(new URL("./home.ts", import.meta.url), "utf8");
  const styles = readStyles("../styles/openclaw-chat.css").replace(/\/\*[\s\S]*?\*\//gu, "");
  /** The declarations of the one rule whose selector is exactly this. */
  const body = (selector: string) => {
    const rules = styles.match(new RegExp(`(?<=^|[{}])[^{}]*${selector.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}[^{}]*\\{[^}]*\\}`, "gu")) ?? [];
    const rule = rules.find((entry) => entry.slice(0, entry.indexOf("{")).trim() === selector);
    assert.ok(rule, `the stylesheet declares ${selector}`);
    return rule.slice(rule.indexOf("{") + 1, rule.lastIndexOf("}"));
  };
  // The directive writes these attributes at runtime, so no string test can see them: what is proven here is that the
  // group is drawn with the one rail observer HUI has, and that the stylesheet answers every state it writes.
  assert.match(source, /import \{ observeAttachmentRail \} from "\.\.\/lib\/composer\/attachment-rail\.ts"/u);
  assert.match(source, /class="chat-queue__attachments" role="list" aria-label="Attachments" \$\{observeAttachmentRail\(\)\}/u,
    "the chip group is the rail the composer's chips are measured by, not a second mechanism");

  const group = body(".chat-queue__attachments");
  assert.match(group, /flex-wrap:\s*nowrap;/u, "the chips stay on one line, so the row never grows a second");
  assert.match(group, /overflow-x:\s*auto;/u, "and the chips past the edge are reachable by scrolling");
  assert.match(group, /overflow-y:\s*hidden;/u, "one chip line, never a taller box");
  assert.match(group, /overscroll-behavior-inline:\s*contain;/u, "a sideways flick stops at the rail instead of the page");
  assert.match(group, /scrollbar-width:\s*none;/u, "a 10px chip line draws no scrollbar");
  assert.match(styles, /\.chat-queue__attachments::-webkit-scrollbar\s*\{\s*display:\s*none;\s*\}/u, "nor in an engine that ignores the above");

  const chip = body(".chat-queue__attachment");
  assert.match(chip, /flex:\s*0 0 auto;/u, "a chip keeps its width, so its name never shrinks to zero and stays readable");
  assert.doesNotMatch(chip, /flex:\s*0 1|flex-shrink:\s*[1-9]/u, "nothing lets a chip shrink its name away again");
  const bound = /max-width:\s*(\d+(?:\.\d+)?)ch;/u.exec(chip)?.[1];
  assert.ok(bound !== undefined, `one long name is bounded so it cannot fill the line: ${chip}`);
  assert.ok(Number(bound) >= 8 && Number(bound) <= 20, `a bound that still names a file: ${bound}ch`);
  const name = body(".chat-queue__attachment-name");
  assert.match(name, /min-width:\s*0;/u, "a name inside that bound may shrink");
  assert.match(name, /text-overflow:\s*ellipsis;/u, "and says it was cut instead of hiding its tail");

  const fade = Number(/--chat-queue-attachment-fade:\s*(\d+)px;/u.exec(group)?.[1]);
  assert.ok(Number.isFinite(fade) && fade > 0 && fade <= 16, `the fade band suits this 10px chip line: ${fade}px`);
  const mask = (atStart: string, atEnd: string) => {
    const selector = `.chat-queue__attachments[data-scrollable="true"][data-at-start="${atStart}"][data-at-end="${atEnd}"]`;
    const value = /mask-image:\s*([^;]+);/u.exec(body(selector))?.[1]?.replace(/\s+/gu, " ").trim();
    assert.ok(value !== undefined, `${selector} declares a mask`);
    return value;
  };
  assert.equal(mask("true", "false"),
    "linear-gradient(to right, black 0, black calc(100% - var(--chat-queue-attachment-fade)), transparent 100%)",
    "at the start with chips past the trailing edge, only that edge fades");
  assert.equal(mask("false", "false"),
    "linear-gradient(to right, transparent 0, black var(--chat-queue-attachment-fade), black calc(100% - var(--chat-queue-attachment-fade)), transparent 100%)",
    "and once the operator has scrolled past the first chips, both edges do");
  assert.equal(mask("false", "true"),
    "linear-gradient(to right, transparent 0, black var(--chat-queue-attachment-fade), black 100%)",
    "scrolled to the end, the leading edge fades the chips it scrolled past");
});

test("the composer routes Enter shortcuts through explicit steer and queue modes", () => {
  const source = readFileSync(new URL("./home.ts", import.meta.url), "utf8");
  const editor = readFileSync(new URL("../lib/composer/editor.ts", import.meta.url), "utf8");
  // The editor decides what Enter means; the view hands it the running turn's mode and the form's send.
  assert.match(editor, /composerEnterMode\(\{/u);
  assert.match(editor, /coarsePointer: coarsePointer\(\)/u);
  assert.match(source, /submitPromptFromForm\(props, form, mode\)/u);
  assert.match(source, /onSubmit: \(mode\) => \{/u);
  assert.match(source, /onBeforeKeyDown: \(event\) => \{/u);
  assert.match(source, /props\.streaming \? "steer" : "prompt"/u);
  assert.match(source, /touch and hold to enqueue/u);
  assert.match(source, />Enqueue</u);
  assert.doesNotMatch(source, /Queue mode|Steer next|onFollowUpMode/u);
});

test("session history actions expose direct editable rewind and prompt-free continuation", () => {
  const source = readFileSync(new URL("./home.ts", import.meta.url), "utf8");

  assert.doesNotMatch(source, /aria-label="Rewind session"/u);
  assert.match(source, /class="chat-group-rewind" aria-label=\$\{props\.rewindPending \? "Rewinding…" : "Rewind to here"\}/u);
  assert.match(source, /renderActionTooltip\(rewindTooltipId, props\.rewindPending \? "Rewinding…" : "Rewind"/u);
  assert.match(source, /props\.onRewind\(rewindTo, last\?\.text \?\? "", last\?\.attachments\)/u);
  assert.doesNotMatch(source, /row\.role === "user" && !props\.streaming/u);
  assert.match(source, /\$\{session\.tool === "pi" \? html`<button[^`]*aria-label="Continue without a prompt"/u);
  assert.doesNotMatch(source, /rewind-session-dialog|Rewind here|Rewind point/u);
  // The rewind itself, also while the session runs, is composer-controller.test.ts's.
});

test("runtime-owned queue rows cannot collide with the empty edit sentinel", () => {
  const source = readFileSync(new URL("./home.ts", import.meta.url), "utf8");

  assert.match(source, /const editing = row\.editable && row\.id === props\.queueEditingId/u);
});

test("the composer attachment button exposes camera, photo and file pickers", () => {
  const source = readFileSync(new URL("./home.ts", import.meta.url), "utf8");

  assert.match(source, /aria-label="Add attachment"/);
  assert.match(source, /accept="image\/\*" capture="environment"/);
  assert.match(source, />Take photo</);
  assert.match(source, />Photo</);
  assert.match(source, />File</);
  assert.match(source, /openAttachmentInput\(event, "\.agent-chat__camera-input"\)/);
  assert.match(source, /input\.closest\("details"\)\?\.removeAttribute\("open"\)/);
});

test("sent file cards retain original compact geometry", () => {
  const source = readFileSync(new URL("./home.ts", import.meta.url), "utf8");
  assert.match(source, /chat-assistant-attachment-card chat-assistant-attachment-card--compact/);
});

test("sent attachments do not render stray template syntax", () => {
  const source = readFileSync(new URL("./home.ts", import.meta.url), "utf8");
  const attachmentList = source.match(/<div class="chat-assistant-attachments" role="list" aria-label="Attachments">([\s\S]*?)<\/div>`/u)?.[1] ?? "";

  assert.match(attachmentList, /item\.attachments\.map\(\(attachment\) => renderMessageAttachment\(attachment\)\)/u);
  assert.doesNotMatch(attachmentList, /\n\s*\)\}\s*$/u);
});

test("the composer ports OpenClaw input interactions without unsupported controls", () => {
  const source = readFileSync(new URL("./home.ts", import.meta.url), "utf8");
  const styles = readStyles("../styles/openclaw-chat.css");

  assert.match(source, /import \{ mountEditorAtEnd \} from "\.\.\/lib\/composer\/textarea\.ts"/);
  assert.doesNotMatch(source, /@scroll=\$\{[^\n]*syncComposerTextarea/);
  assert.match(source, /onPaste: \(event\) => onComposerPaste\(props, event\)/);
  assert.match(source, /PASTED_TEXT_ATTACHMENT_THRESHOLD/);
  assert.match(source, /data-attachment-drop-active/);
  assert.match(source, /@click=\$\{focusComposerFromSurface\}/);
  assert.match(source, /options\.id = "launch-prompt"/);
  assert.match(source, /options\.keyShortcuts = "Enter Control\+Enter Meta\+Enter"/);
  assert.match(source, /onBlur: \(event\) => \{/);
  assert.match(styles, /\.agent-chat__composer-combobox > \.cm-editor\[data-scroll-fade-top\]/);
  assert.match(styles, /\.chat\[data-attachment-drop-active\]/);
  assert.doesNotMatch(source, /Full Access/);
});

test("the composer draws a microphone that says what it is doing", async () => {
  const dictation = (phase: string, extra: Record<string, unknown> = {}) => ({
    dictation: { state: { phase, error: undefined, latched: false, enabled: true, reason: undefined, preview: "", ...extra },
      press: () => {}, release: () => {}, toggle: () => {}, cancel: () => {} },
  });
  const idle = await renderWorkerSession("idle", dictation("idle"));
  assert.match(idle, /<button type="button"[^>]*data-testid="dictate-button" data-state=idle aria-label=Dictate/u);
  assert.match(idle, /role="status"/u);
  const recording = await renderWorkerSession("idle", dictation("recording"));
  assert.match(recording, /data-state=recording aria-label=Stop dictation/u);
  assert.match(recording, /Recording… release to transcribe/u);
  const transcribing = await renderWorkerSession("idle", dictation("transcribing"));
  assert.match(transcribing, /aria-label=Transcribing \?disabled=true/u);
  assert.match(transcribing, /btn__spinner/u);
  const off = await renderWorkerSession("idle", dictation("idle", { enabled: false, reason: "No speech model" }));
  assert.match(off, /data-hui-tooltip=No speech model/u);
  assert.doesNotMatch(off, /dictate-button"[^>]*title=/u);
  assert.doesNotMatch(await renderWorkerSession("idle"), /dictate-button/u, "without a dictation group nothing draws");
});

test("typing edits the composer without re-rendering the transcript behind it", () => {
  const home = readFileSync(new URL("./home.ts", import.meta.url), "utf8");

  // Typing itself renders only when the composer starts or stops holding text (composer-controller.test.ts).
  // The wire the editor wrote is what the draft becomes, and a reply quotes that live wire, not a draft rendered earlier.
  assert.match(home, /props\.onDraftInput\(markdown\)/u);
  assert.match(home, /props\.onDraftChange\(replyDraft\(editor\?\.control\.markdown\(\) \?\? props\.draft, markdownToSlack\(text\)\)\)/u);
});

test("chat and New Session expose cursor-aware local path completion", () => {
  const source = readFileSync(new URL("./home.ts", import.meta.url), "utf8");
  assert.match(source, /renderLocalPathMenu\(\{ \.\.\.props\.localPathMenu/u);
  assert.match(source, /localPathQuery\(text, start, end\)/u);
  assert.match(source, /slashCommandQuery\(text, start, end\)/u);
  assert.match(source, /const \{ start, end \} = control\.selection\(\);/u);
  assert.match(source, /props\.onLocalPathKeydown\(event\)/u);
  // Loading and completing the paths is composer-controller.test.ts's.
});

test("the primary chat uses the OpenClaw transcript and composer hierarchy", () => {
  const source = readFileSync(new URL("./home.ts", import.meta.url), "utf8");
  const styles = readStyles("../styles/openclaw-chat.css");

  assert.match(source, /class="chat-thread chat-thread--direct"/);
  assert.match(source, /props\.mobileNavLayout \? html`<button/);
  // The tool card's anatomy lives in the module that owns it (`views/chat/tool-call-group.ts`), which the Reasoning
  // Summary card's step bodies draw; the chat view itself only places the card.
  const toolCard = readFileSync(new URL("./chat/tool-call-group.ts", import.meta.url), "utf8");
  assert.match(toolCard, /class="chat-tool-card__header"/);
  assert.match(toolCard, /class="chat-tool-card__block-header"/);
  assert.match(toolCard, /<hui-tool-code /);
  assert.doesNotMatch(toolCard, /class="chat-tool-card__block-content"/, "the generic body draws its blocks through the shared code element");
  assert.match(source, /renderReasoningSummary\(summary, \{/);
  assert.match(readFileSync(new URL("./chat/reasoning-summary.ts", import.meta.url), "utf8"), /renderToolBody\(item, context\.options\.onCopy\)/);
  assert.doesNotMatch(styles, /\.chat-tool-msg-body pre\s*\{/);
  assert.match(source, /class="chat-group \$\{row\.role\} chat-group--with-footer \$\{row\.id === latestAssistantRowId/);
  assert.match(source, /<div class="agent-chat__composer-shell"/);
  assert.match(source, /<form class="agent-chat__input agent-chat__input--chat/);
  assert.match(source, /agent-chat__input--chat agent-chat__input--mobile-toolbar/);
  assert.match(source, /chat-send-control chat-mobile-primary-action chat-desktop-primary-action/);
  assert.match(source, /const hasContent = promptHasContent\(props\.draft, props\.attachments\);/);
  assert.match(source, /const showStop = props\.streaming && !hasContent;/);
  assert.match(source, /action\.showStop\s*\? html`<button[^>]*chat-send-btn--stop/);
  assert.match(readFileSync(new URL("./effort-selector.ts", import.meta.url), "utf8"), /chat-controls__inline-select-trigger chat-controls__effort-trigger/);
  assert.match(readFileSync(new URL("./effort-selector.ts", import.meta.url), "utf8"), /class="chat-controls__effort-gauge-needle" d="M12 12V6"/);
  assert.match(source, /class="agent-chat__composer-footer"/);
  assert.match(source, /class="chat-controls__inline-select chat-controls__model-picker"/);
  assert.match(styles, /\.agent-chat__composer-combobox > \.cm-editor:focus-visible,\s*\.agent-chat__composer-combobox > \.cm-editor\.cm-focused\s*\{\s*box-shadow: none;/);
  assert.match(styles, /--chat-turn-gap: 28px;/);
  assert.match(styles, /\.chat-group\.user \.chat-bubble\s*\{[^}]*--chat-bubble-background: var\(--accent-subtle\);/s);
  assert.match(styles, /--chat-composer-surface: var\(--popover\);/);
  assert.match(styles, /--chat-composer-hairline: color-mix\(in srgb, var\(--text-strong\) 16%, transparent\);/);
  assert.match(styles, /\.agent-chat__input:has\(\.agent-chat__composer-combobox > \.cm-editor\.cm-focused\)/);
  assert.match(styles, /\.chat-text\s*\{[^}]*font-family: var\(--font-chat\);[^}]*color: var\(--chat-text\);/s);
  assert.doesNotMatch(styles, /--focus-ring-color/);
  assert.match(styles, /\.chat-text\s*\{[^}]*font-size: var\(--chat-text-size\);[^}]*line-height: 1\.5;/s);
});

test("user messages preserve explicit line breaks", async () => {
  const source = readFileSync(new URL("./home.ts", import.meta.url), "utf8");
  const styles = readStyles("../styles/openclaw-chat.css");

  // The operator's own prompt is the Markdown the composer previewed; a routine's or a trigger's prompt stays plain.
  assert.match(source, /item\.role === "user" \? renderUserText\(props, item, embeds, item\.text, true\)/);
  assert.match(source, /attributed\.sender\.kind !== "routine" && attributed\.sender\.kind !== "trigger"/);
  assert.match(source, /class="chat-text chat-text--plain"/);
  assert.match(styles, /\.chat-text--plain\s*\{\s*white-space:\s*pre-wrap;\s*\}/);

  // An operator prompt is rendered Markdown (`renderAgentMarkdown`: markdown-it with `breaks: true`), so a line break
  // is the parser's own `<br>` between the two lines rather than a pre-wrap box the Markdown never passed through.
  const html = await renderWorkerSession("idle", { transcript: [{ kind: "message", role: "user", text: "first line\nsecond line" }] });
  assert.match(html, /first line<br>\s*second line/u);
  assert.doesNotMatch(html, /chat-text--plain/u, "the operator's own words take the Markdown path");
  // A routine's line break still comes from its plain, pre-wrapped box.
  const routine = await renderWorkerSession("idle", { transcript: [{ kind: "message", role: "user", text: "[routine: Digest] first line\nsecond line" }] });
  assert.match(routine, /class="chat-text chat-text--plain"[^>]*>first line\s+second line/u);
  assert.doesNotMatch(routine, /<br>/u);
});

test("the operator's own prompt renders the Markdown the composer previewed", async () => {
  const text = "Ship **this** and *that* with `npm test`:\n- one\n  1. nested\n\n```ts\nconst a = 1;\n```";
  const html = await renderWorkerSession("idle", { transcript: [{ kind: "message", role: "user", text }] });
  assert.match(html, /<strong>this<\/strong>/u);
  assert.match(html, /<em>that<\/em>/u);
  assert.match(html, /<code>npm test<\/code>/u);
  assert.match(html, /<pre><code class="language-ts">/u);
  assert.match(html, /<ul>/u);
  assert.match(html, /<ol>/u);
  assert.doesNotMatch(html, /chat-text--plain/u);
  // The operator's own fence is code in the transcript too: the reference sheet strips a user bubble's `pre` back to
  // the body face, so this HUI rule restores the code face for the operator's message and no one else's.
  const styles = readStyles("../styles/openclaw-chat.css");
  assert.match(styles, /\.chat-group\.user:not\(\.chat-group--peer\) \.chat-text :is\(\.code-block-wrapper pre, pre code\)\s*\{[^}]*font-family: var\(--mono, ui-monospace, monospace\);[^}]*font-size: 12px;[^}]*line-height: 1\.55;/su);
  // A routine's prompt is machine text: its own asterisks stay asterisks.
  const routine = await renderWorkerSession("idle", { transcript: [{ kind: "message", role: "user", text: "[routine: Inbox] **Summarize**" }] });
  assert.match(routine, /class="chat-text chat-text--plain"/u);
  assert.match(routine, /\*\*Summarize\*\*/u);
  assert.doesNotMatch(routine, /<strong>Summarize<\/strong>/u);
});

test("a message's text box carries the test id a clip can be measured by, and keeps its classes", async () => {
  const source = readFileSync(new URL("./home.ts", import.meta.url), "utf8");
  const userText = source.slice(source.indexOf("function renderUserText("), source.indexOf("function renderMetrics("));

  // The browser test that measures a clipped prompt takes the `.chat-text` box, which is the element the fold clips;
  // WebKit otherwise resolves the Markdown's full-height `<p>` inside it and the box it measures never fits.
  assert.match(userText, /class="chat-text chat-text--plain chat-text--rich-link" data-testid="message-text"><hui-slack-link/u, "a Slack message keeps its card inside the measured box");
  assert.match(userText, /class="chat-text" data-testid="message-text">\$\{renderAgentMarkdown\(content, embeds\)\}<\/div>/u);
  assert.match(userText, /class="chat-text chat-text--plain" data-testid="message-text">\$\{content\}<\/div>/u);
  assert.match(userText, /class="chat-text \$\{markdown \? "" : "chat-text--plain"\} chat-text--collapsible \$\{expanded \? "" : "chat-text--collapsed"\}" data-testid="message-text"/u, "the collapsible prompt keeps the box the fold clips");
  assert.match(source, /html`<div class="chat-text" data-testid="message-text">\$\{renderAgentMarkdown\(item\.text, embeds\)\}<\/div>`/u, "an answer's text box too");

  // Rendered: the id sits on the container of each branch, not on a paragraph inside one.
  const short = await renderWorkerSession("idle", { transcript: [{ kind: "message", role: "user", text: "Ship it" }] });
  assert.match(short, /<div class="chat-text" data-testid="message-text"><p>Ship it<\/p>/u);
  const long = await renderWorkerSession("idle", { transcript: [{ kind: "message", role: "user", text: "E2E_CALL:".padEnd(900, "a") }] });
  assert.match(long, /<div class="chat-text\s+chat-text--collapsible chat-text--collapsed" data-testid="message-text">/u);
  assert.match(long, /class="chat-prompt-toggle"[^>]*aria-expanded=false/u, "the toggle stays beside the clipped box");
  const routine = await renderWorkerSession("idle", { transcript: [{ kind: "message", role: "user", text: "[routine: Digest] first line" }] });
  assert.match(routine, /<div class="chat-text chat-text--plain" data-testid="message-text">first line<\/div>/u);
});

test("both composers boot on a plain Markdown textarea and swap to the Slack-marked editor", () => {
  const source = readFileSync(new URL("./home.ts", import.meta.url), "utf8");
  const editor = readFileSync(new URL("../lib/composer/editor.ts", import.meta.url), "utf8");
  const warm = readFileSync(new URL("../lib/composer/editor-cm.ts", import.meta.url), "utf8");
  const styles = readStyles("../styles/openclaw-chat.css");

  assert.equal(source.match(/class="agent-chat__composer-combobox" data-composer-editor/gu)?.length, 2);
  assert.equal(source.match(/mountComposerEditor\(element, composerEditorOptions\(props, element, "/gu)?.length, 2);
  assert.doesNotMatch(source, /composer-mode|composer-toolbar|composer-formatting-bar|Format selection/u);

  // The surface the chat screen boots on is the textarea, and it is the form's own field while it draws.
  assert.match(editor, /document\.createElement\("textarea"\)/u);
  assert.match(editor, /el\.name = this\.#options\.name;/u);
  assert.match(editor, /el\.dataset\.testid = "composer-markdown";/u);
  assert.match(editor, /setAttribute\("role", "combobox"\)/u);
  assert.match(editor, /fenceEnterAt\(el\.value, activeOffset\)/u);
  assert.match(editor, /observeTextareaOverflow\(el\)/u);
  // A render never rewrites the box the operator is typing into: props can trail the live value.
  assert.match(editor, /options\.markdown !== this\.#textarea\.value && document\.activeElement !== this\.#textarea/u);
  // The chat is the phone's main screen: nothing on the boot path may pull CodeMirror in, in any kind of import.
  assert.doesNotMatch(editor, /from "@codemirror\//u);
  assert.doesNotMatch(editor, /import\(.@codemirror/u);
  assert.match(editor, /import\("\.\/editor-cm\.ts"\)/u, "the editor arrives through one dynamic import");
  // Every holder of the composer reaches whichever surface draws, whatever the swap did in between.
  assert.match(editor, /markdown: \(\) => this\.#surface\.control\.markdown\(\),/u);
  assert.match(editor, /replaceRange: \(from, to, insert, caret\) => this\.#surface\.control\.replaceRange/u);
  // An input method's marked text is never taken away by a swap.
  assert.match(editor, /addEventListener\("compositionstart"/u);
  assert.match(editor, /addEventListener\("compositionend"/u);

  // The warm surface: one visible editor with a native caret, and one hidden input carrying the source to the form.
  assert.match(warm, /new EditorView\(\{ parent: host, state: this\.#createState\(carry\.markdown, selection\) \}\)/u);
  assert.match(warm, /this\.#input\.type = "hidden";/u);
  assert.match(warm, /this\.#input\.name = options\.name;/u);
  assert.match(warm, /this\.#input\.dataset\.testid = "composer-markdown";/u);
  assert.match(warm, /this\.#input\.value = source;/u, "every change reaches the field the form submits");
  // The combobox contract the completion menus, the a11y tree and the e2e suite read.
  assert.match(warm, /role: "combobox",/u);
  assert.match(warm, /"aria-label": options\.label,/u);
  assert.match(warm, /"aria-multiline": "true",/u);
  assert.match(warm, /"aria-autocomplete": "list",/u);
  assert.match(warm, /"aria-haspopup": "listbox",/u);
  assert.match(warm, /attributes\["aria-keyshortcuts"\] = options\.keyShortcuts;/u);
  assert.match(warm, /attributes\["aria-activedescendant"\] = options\.ariaActiveDescendant;/u);
  // A locked composer is refused typing and reads as disabled.
  assert.match(warm, /attributes\["aria-disabled"\] = "true";/u);
  assert.match(warm, /this\.#editable\.of\(EditorView\.editable\.of\(!this\.#options\.locked\)\)/u);
  // Undo comes from the editor's own history, and the markers from the preview the send conversion feeds.
  assert.match(warm, /history\(\),/u);
  assert.match(warm, /\.\.\.historyKeymap/u);
  assert.match(warm, /composerPreview\(source, \{/u);
  assert.match(warm, /fenceEnterAt\(source, activeOffset\)/u);
  assert.match(warm, /options\.markdown !== this\.#source\(\) && !this\.#view\.hasFocus/u);

  assert.match(source, /label: chat \? "Message" : "What should this session work on\?",/u);
  assert.match(source, /options\.id = "launch-prompt";/u);
  // Both surfaces are drawn as one box, so the swap never moves the text.
  assert.match(styles, /\.agent-chat__composer-combobox > textarea/u);
  assert.match(styles, /\.agent-chat__composer-combobox > \.cm-editor/u);
  assert.match(styles, /\.agent-chat__composer-combobox > \.cm-editor \.cm-md-bold/u);
  // A fence's lines draw as one tinted code block, in either theme.
  assert.match(styles, /\.agent-chat__composer-combobox > \.cm-editor \.cm-md-code-line[\s\S]*color-mix\(in srgb, currentColor/u);
  assert.match(styles, /\.agent-chat__composer-placeholder\s*\{/u);
  assert.match(styles, /\.chat-group\.user:not\(\.chat-group--peer\) \.chat-text :is\(\.code-block-wrapper pre, pre code\)/u);
});

test("composer keys run completion menus first, then Markdown shortcuts and Enter policy", () => {
  const source = readFileSync(new URL("./home.ts", import.meta.url), "utf8");
  const plain = readFileSync(new URL("../lib/composer/editor.ts", import.meta.url), "utf8");
  const warm = readFileSync(new URL("../lib/composer/editor-cm.ts", import.meta.url), "utf8");
  const options = source.slice(source.indexOf("function composerEditorOptions"), source.indexOf("function hasDraggedFiles"));
  const order = ["props.onLocalPathKeydown(event)", "props.onCommandKeydown(event)"].map((marker) => options.indexOf(marker));
  assert.ok(order.every((index, at) => index > 0 && (at === 0 || index > order[at - 1]!)), String(order));

  // Both surfaces keep the same order of decisions, so swapping one in for the other never changes a key's meaning.
  for (const surface of [
    { name: "textarea", file: plain, draft: "el.value", handler: "#onKeyDown(event: KeyboardEvent)" },
    { name: "CodeMirror", file: warm, draft: "source", handler: "#onKeyDown(event: KeyboardEvent" },
  ]) {
    const keydown = surface.file.slice(
      surface.file.indexOf(surface.handler),
      surface.file.indexOf("#onPaste(event: ClipboardEvent)", surface.file.indexOf(surface.handler)),
    );
    assert.match(keydown, /composerEnterMode\(\{/u, `${surface.name} asks the Enter policy`);
    assert.match(keydown, /coarsePointer: coarsePointer\(\)/u, `${surface.name} gives the policy the pointer it was typed on`);
    const menu = keydown.indexOf("this.#options.onBeforeKeyDown(event);");
    const prevented = keydown.indexOf("if (event.defaultPrevented || event.isComposing)");
    const fence = keydown.indexOf(`fenceEnterAt(${surface.draft}, activeOffset)`);
    const submit = keydown.indexOf("this.#options.onSubmit(mode);");
    assert.ok(menu > 0 && prevented > menu && fence > prevented && submit > fence,
      `${surface.name}: ${menu}, ${prevented}, ${fence}, ${submit}`);
  }
});

test("long user prompts collapse and user rows offer Copy prompt", async () => {
  const source = readFileSync(new URL("./home.ts", import.meta.url), "utf8");
  const { isLongPrompt } = await import("./home.ts");
  assert.equal(isLongPrompt("short"), false);
  assert.equal(isLongPrompt("x".repeat(701)), true);
  assert.equal(isLongPrompt(Array(12).fill("a").join("\n")), true);
  assert.match(source, /"Copy prompt"/);
  assert.match(source, /Show more/);
});

test("the latest assistant copy action stays reachable on touch layouts", () => {
  const source = readFileSync(new URL("./home.ts", import.meta.url), "utf8");
  const styles = readStyles("../styles/openclaw-chat.css");
  assert.match(source, /latestAssistantRowId = rows\.findLast/);
  assert.match(source, /row\.id === latestAssistantRowId \? "chat-group--latest-assistant"/);
  assert.match(styles, /@media \(hover: none\)[\s\S]*:where\(\.chat-thread\) \.chat-group--latest-assistant\s*\{[\s\S]*--chat-footer-disclosure-pointer-events: auto;/u);
});

test("chat and New Session share the OpenClaw composer surface", () => {
  const source = readFileSync(new URL("./home.ts", import.meta.url), "utf8");
  const chatStyles = readStyles("../styles/openclaw-chat.css");
  const workspaceStyles = readStyles("../styles/openclaw-workspaces.css") + readStyles("../styles/openclaw-launch.css");

  assert.match(chatStyles, /--chat-composer-surface:\s*var\(--popover\)/);
  assert.match(chatStyles, /\.agent-chat__input\s*\{[^}]*border-radius:\s*calc\(20px \* var\(--openclaw-corner-radius-scale\)\)/s);
  assert.match(source, /class="agent-chat__composer-shell new-session-page__composer"/);
  assert.match(source, /class="agent-chat__input agent-chat__input--mobile-toolbar"/);
  assert.match(workspaceStyles, /\.new-session-page__composer\.agent-chat__composer-shell\s*\{[^}]*margin-top: 0;/s);
  assert.doesNotMatch(workspaceStyles, /\.new-session-page \.launch__submit/);
  assert.doesNotMatch(chatStyles, /--chat-composer-(?:surface|hairline):[^;]*var\(--primary\)/);
});

test("the composer send control uses OpenClaw's SVG geometry and state colors", () => {
  const source = readFileSync(new URL("./home.ts", import.meta.url), "utf8");
  const styles = readStyles("../styles/openclaw-chat.css");

  assert.match(source, /const arrowUpIcon = icons\.arrowUp/);
  assert.match(source, /chat-send-btn chat-send-btn--send launch__submit/);
  assert.doesNotMatch(source, /\? "…" : "↑"/);
  assert.match(styles, /--chat-composer-send-size:\s*32px/);
  assert.match(styles, /\.agent-chat__input \.chat-send-btn--send > svg\s*\{[^}]*width:\s*21px;[^}]*height:\s*21px;/s);
  assert.match(styles, /\.agent-chat__input \.chat-send-btn:disabled\s*\{[^}]*background:\s*var\(--chat-composer-hover\);[^}]*color:\s*var\(--chat-composer-tertiary\);[^}]*opacity:\s*1;/s);
  // ...and HUI restates that ink one step up the same ramp: the tertiary step measured 2.62:1 on the light theme's wash,
  // which is a glyph the eye has to hunt for on a control that is only waiting for words.
  assert.match(styles, /\.agent-chat__input \.chat-send-btn:disabled\s*\{\s*color:\s*var\(--chat-composer-secondary\);\s*\}/u);
  assert.match(styles, /\.agent-chat__input \.chat-send-btn\s*\{[^}]*height:\s*var\(--chat-composer-send-size\);[^}]*color:\s*var\(--primary-foreground\);[^}]*box-shadow:\s*none;/s);
});

// The reference draws both of the composer's filled controls at 2 user units on a 24-unit grid, which the composer's
// own box sizes down to a 1.75px stroke (Send, 21px) and 1.5px inherited into the call's 17px glyph. At 1x that is a
// hairline: the colours clear AA (5.17:1 and 10.42:1 in the light theme), and the glyphs still read as pale sketches of
// their own fill. Each sheet states the weight its glyph needs, and 2.5/2.25 units give every stroke a solid core.
test("the composer's filled controls draw their glyphs heavy enough to read at 1x", () => {
  const chatStyles = readStyles("../styles/openclaw-chat.css");
  const voiceStyles = readFileSync(new URL("../styles/live-voice.css", import.meta.url), "utf8");

  assert.match(chatStyles, /\.agent-chat__input \.chat-send-btn--send > svg\s*\{\s*stroke-width:\s*2\.5px;\s*\}/u);
  assert.match(voiceStyles, /\.agent-chat__input \.agent-chat__input-btn--live > svg\s*\{[^}]*stroke-width:\s*2\.25px;/su);
});

// On a phone the reference footer paints one glyph tier — `--muted` — over every icon it holds, and that tier outranks
// the two fills which state their own ink. Under it Send's arrow measured 1.05:1 on `--primary` and the call's waveform
// 2.01:1 on `--text` (light theme, 390px), and every palette failed the same way in both modes. Each control restates its
// pair for the narrower cascade; the assertions name the tier's class too, so a rule that loses the cascade fails here.
test("the phone's composer row keeps each filled control's own ink", () => {
  const chatStyles = readStyles("../styles/openclaw-chat.css");
  const voiceStyles = readFileSync(new URL("../styles/live-voice.css", import.meta.url), "utf8");
  const phoneRule = (styles: string, selector: string, ink: string) =>
    new RegExp(`@media \\(max-width: 560px\\)\\s*\\{[\\s\\S]*?\\.agent-chat__input--mobile-toolbar\\s*\\.agent-chat__composer-footer\\s*${selector}\\s*>\\s*svg\\s*\\{\\s*color:\\s*${ink};`, "u").test(styles);

  assert.ok(phoneRule(chatStyles, "\\.chat-send-btn--send:not\\(:disabled\\)", "var\\(--primary-foreground\\)"), "Send's arrow keeps the ink its fill is drawn for");
  assert.ok(phoneRule(chatStyles, "\\.chat-send-btn--stop", "var\\(--danger\\)"), "Stop's square keeps the danger ink that reads as interrupt");
  assert.ok(phoneRule(voiceStyles, "\\.agent-chat__input-btn--live:not\\(:disabled\\)", "var\\(--bg\\)"), "the call's waveform keeps the pair its circle holds");
});

test("Task progress lives in the Run status popover and never draws in the transcript", async () => {
  const source = readFileSync(new URL("./home.ts", import.meta.url), "utf8");
  const view = readFileSync(new URL("./chat/run-status.ts", import.meta.url), "utf8");
  const planView = readFileSync(new URL("./chat/agent-plan.ts", import.meta.url), "utf8");
  assert.match(view, /data-testid="task-progress"/);
  assert.match(planView, /role="region" aria-label="Task progress steps"/);
  // Calls an older transcript still holds are never drawn as activity.
  assert.match(source, /item\.name !== "progress_card"/);

  const session = { id: "s", title: "Build", group: "", cwd: "/repo", displayCwd: "devbox:/repo", tool: "durable", status: "running", worker: { id: "w", name: "devbox" } };
  const html = await renderWorkerSession("running", {
    streaming: true,
    session: { ...session, progress: { markdown: "Wiring the card.", steps: [
      { step: "Read the session", status: "completed" },
      { step: "Check the build", status: "in_progress" },
    ] } },
  });
  assert.match(html, /class="chat-run-status__trigger"[^>]*data-tone=running/u);
  assert.match(html, /aria-label=Run status: Working, 1 of 2 steps done/u);
  // The pill and the panel's title line read one state: the word and the count are drawn twice in the markup, and while
  // the panel is out the trigger itself is not painted — its box stays as the popover's anchor and its accessible name
  // still carries the whole state. The morph is what makes that one control visible as both.
  assert.equal(html.match(/>Working</gu)?.length, 2, "the pill and the panel head both carry the state word");
  assert.match(html, /class="chat-run-status__head"[\s\S]*?class="chat-run-status__label">Working</u);
  assert.doesNotMatch(html, /class="chat-run-status__count"/u, "plan completion stays in the Plan section");
  // One close, and it is the whole line: the head's copy and its chevron mark are a single button, so a tap anywhere that
  // reads as the pill closes the panel. The pill itself is not painted while the panel is out, which is why the dialog's
  // own first line carries that state — and it names the close instead of a second, invisible label for assistive tech.
  assert.equal(html.match(/data-testid="run-status-head-close"/gu)?.length, 1, "the panel holds exactly one close control");
  assert.match(html, /<button type="button" class="chat-run-status__head-close" data-testid="run-status-head-close"/u, "the head's line is that one control");
  assert.doesNotMatch(html, /aria-label="Close run status"/u, "the close is named by the copy it shows, not by a label beside it");
  const headCloseAt = html.indexOf('data-testid="run-status-head-close"');
  const headCloseEnd = html.indexOf("</button>", headCloseAt);
  const headClose = html.slice(headCloseAt, headCloseEnd);
  assert.match(headClose, /class="chat-run-status__state" data-tone=running>/u, "the control carries the state copy");
  assert.match(headClose, /<span class="chat-run-status__collapse" aria-hidden="true"><svg/u, "and the chevron that marks it as the pill's own close");
  assert.doesNotMatch(headClose, /chat-run-status__body|data-testid="task-progress"/u, "the rows are the dialog's, not the close's");
  assert.match(
    html.slice(headCloseEnd),
    /^<\/button>\s*<\/header>\s*<div class="chat-run-status__body">/u,
    "the close ends with the head, and the body starts after it",
  );
  assert.match(html, /class="chat-run-status__state" data-tone=running>\s*<span class="chat-run-status__state-mark" aria-hidden="true">/u, "the head's word and count are readable while the pill is not drawn");
  assert.doesNotMatch(html, /chat-run-status__close/u, "the X is gone: the chevron closes");
  const panelStyles = readStyles("../styles/chat-run-status.css");
  assert.match(panelStyles, /\.chat-run-status__trigger \{[^}]*height: 28px;/s, "the trigger's own height is the overlay the popover uses to pin the panel's top edge");
  assert.match(panelStyles, /\.chat-run-status__trigger-chevron svg \{[^}]*width: 13px;[^}]*height: 13px;/s, "the chevron reads as the affordance it is");
  assert.match(panelStyles, /\.chat-run-status__collapse > svg \{[^}]*width: 13px;[^}]*height: 13px;[^}]*transform: rotate\(180deg\);/s, "the head's chevron is the pill's, pointing up as the mark of that close");
  assert.match(panelStyles, /\.chat-run-status__head-close \{[^}]*cursor: pointer;/s, "the head's line is a control, so it reads as one");
  assert.match(panelStyles, /\.chat-run-status__head-close:hover \{[^}]*background: var\(--bg-hover\);/s, "and answers a pointer in the panel's own tokens");
  assert.match(panelStyles, /\.chat-run-status__head-close:focus-visible \{[^}]*outline: 2px solid var\(--ring\);/s, "while a keyboard finds it with a visible focus");
  assert.doesNotMatch(panelStyles, /\.chat-run-status__collapse:(?:hover|focus-visible)/u, "the chevron is the close's mark, not a second control with an affordance of its own");
  // One painted card: Web Awesome's own shadow body is the box the morph moves, so it paints no surface of its own and
  // the panel carries the border and shadow that travel with the box.
  assert.match(
    panelStyles,
    /\.chat-run-status__popover::part\(body\) \{[^}]*background: transparent;[^}]*box-shadow: none;/s,
    "the wrapper Web Awesome draws around the panel paints no second card",
  );
  assert.match(panelStyles, /\.chat-run-status__panel \{[^}]*border: var\(--wa-panel-border-width\) solid var\(--wa-color-surface-border\);[^}]*box-shadow: var\(--wa-shadow-l\);/s, "the panel is the card, and it is the box the morph moves");
  assert.match(panelStyles, /\.chat-run-status__head \{[^}]*justify-content: flex-start;/s, "the head is the panel's own title line, left-aligned rather than parked at the box's right edge");
  assert.match(panelStyles, /\.chat-run-status__head \{[^}]*padding: 0 28px 0 12px;/s, "its left padding is the section rows' 12px, and its right keeps the close chevron's slot");
  assert.match(html, /data-testid="task-progress"/u);
  assert.match(html, /Check the build/u);
  assert.match(html, /1 of 2/u);
  assert.match(html, /Wiring the card\./u);
  // The affectUI Agent Plan-style card: eyebrow, title, marker rail with a spinner on the step in hand and a drawn
  // check on the completed one, and the running status tray carrying done-of-total.
  assert.match(html, /class="agent-plan" data-phase=running/u);
  assert.match(html, /class="agent-plan__state-label">Plan · 2 steps</u);
  assert.match(html, /class="agent-plan__title" dir="auto">Build</u);
  assert.match(html, /class="agent-plan__summary"/u);
  assert.match(html, /data-status=completed[^>]*>.*?agent-plan__draw/u);
  assert.match(html, /data-status=in_progress[^>]*aria-current=step[^>]*>.*?agent-plan__spinner/u);
  assert.match(html, /class="agent-plan__status" role="status" aria-live="polite" aria-atomic="true"/u);
  assert.match(html, /class="agent-plan__status-label">Running · <span class="agent-plan__count">1 of 2<\/span>/u);
  assert.match(html, /class="agent-plan__rail" aria-hidden="true"/u);
  assert.doesNotMatch(html, /session-progress-card/u, "the old composer card is gone");
  // The card's step markers sit at the card's own 13px icon scale, not towering over the 13px step text: one token on the
  // card sizes the 16px disc, the drawn check keeps its original drawn size inside a 12px box (an even 2px inset in the
  // disc, so the tick centres on whole pixels) beside the ray spinner's original 13px box, and the rail derives its
  // geometry from that same token so a smaller marker keeps its rail centred underneath.
  const planStyles = readStyles("../styles/chat-agent-plan.css");
  assert.match(planStyles, /\.agent-plan \{[^}]*--agent-plan-marker-size: 16px;/s,
    "the card declares one 16px marker size at its icon scale");
  assert.match(planStyles, /\.agent-plan__step \{[^}]*grid-template-columns: var\(--agent-plan-marker-size\) minmax\(0, 1fr\);/s,
    "a step reserves exactly the marker's own column, so nothing leaves room for a 20px disc");
  assert.match(planStyles, /\.agent-plan__marker \{[^}]*width: var\(--agent-plan-marker-size\);[^}]*height: var\(--agent-plan-marker-size\);/s,
    "and the marker itself draws at that token");
  assert.match(planStyles, /\.agent-plan__marker \{[^}]*margin-top: 1px;/s,
    "the disc drops a pixel below the row's top so the rail under it reads centred");
  assert.match(planStyles, /\.agent-plan__marker \{[^}]*font-size: calc\(var\(--agent-plan-marker-size\) - 6px\);/s,
    "and the number inside the disc takes its size off the same token, six pixels under the disc");
  assert.match(planStyles, /\.agent-plan__marker > \.agent-plan__spinner \{[^}]*width: calc\(var\(--agent-plan-marker-size\) - 3px\);[^}]*height: calc\(var\(--agent-plan-marker-size\) - 3px\);/s,
    "the ray spinner keeps its 13px box inside the 16px disc, derived from the token rather than a literal");
  assert.match(planStyles, /\.agent-plan__mark \{[^}]*width: calc\(var\(--agent-plan-marker-size\) - 4px\);[^}]*height: calc\(var\(--agent-plan-marker-size\) - 4px\);/s,
    "the drawn check sits in a 12px box that leaves a whole 2px each side in the 16px disc, so the tick paints centred instead of snapping half a pixel off");
  assert.match(planStyles, /\.agent-plan__mark \{[^}]*stroke-width: 1\.74px;/s,
    "the declared 1.74px weight keeps the tick's original rendered ~1.31px stroke on the wider 12px box");
  assert.match(planView, /<path d="M4\.52 8\.18 6\.9 10\.57l4\.58-5\.14" pathLength="1" class="agent-plan__draw">/u,
    "and the tick's own path is the old one scaled 11/12 around the viewBox centre and shifted 0.2 units onto it, so its box centre lands exactly on (8, 8)");
  assert.match(planStyles, /\.agent-plan__spinner line \{[^}]*stroke-width: 1\.7px;/s,
    "and the spinner's rays keep their original weight too");
  assert.match(planStyles, /\.agent-plan__rail \{[^}]*top: calc\(var\(--agent-plan-marker-size\) \+ 10px\);[^}]*bottom: -8px;[^}]*left: calc\(8px \+ var\(--agent-plan-marker-size\) \/ 2 - 0\.5px\);/s,
    "the rail runs from the marker's own underside to the next step, centred under it, all off that one token");
  assert.doesNotMatch(await renderWorkerSession("idle"), /chat-run-status__trigger/u, "nothing to report, nothing drawn");
});

test("side work uses a keyed dot-only badge and the plan is always open", async () => {
  const session = { id: "s", title: "Build", group: "", cwd: "/repo", tool: "pi", status: "idle", progress: {
    markdown: "Plan", steps: [{ step: "Verify", status: "in_progress" }],
  } };
  const subagents = [{ taskId: "a", sessionId: "child", parentSessionId: "s", title: "Helper", status: "running", startedAt: new Date().toISOString() }];
  const html = await renderWorkerSession("idle", { session, subagents, mobileNavLayout: true, onClosePane: () => {} });
  assert.equal(html.match(/class="chat-run-status__activity-dot" aria-hidden="true"/gu)?.length, 2);
  assert.equal(html.match(/class="chat-run-status__count"> · 1 helper</gu)?.length, 2);
  assert.doesNotMatch(html, /side task active|1 active/u);
  assert.match(html, /<section class="chat-run-status__section chat-run-status__plan" data-testid="task-progress"/u);
  assert.doesNotMatch(html, /<details class="chat-run-status__plan"/u);
  const paused = await renderWorkerSession("idle", { session });
  assert.match(paused, /class="agent-plan" data-phase=draft/u);
  assert.match(paused, /class="agent-plan__status-label">Paused · <span class="agent-plan__count">0 of 1<\/span>/u);
  assert.match(paused, /data-status=in_progress[^>]*>.*?agent-plan__spinner/u);
  const pending = await renderWorkerSession("idle", { session: { ...session, progress: { markdown: "", steps: [{ step: "Wait", status: "pending" }] } } });
  assert.match(pending, /class="agent-plan__num">1<\/span>/u);
  const notes = await renderWorkerSession("idle", { session: { ...session, progress: { markdown: "Only notes", steps: [] } } });
  assert.match(notes, /class="agent-plan__state-label">Plan<\/span>/u);
  assert.match(notes, /Only notes/u);
  assert.doesNotMatch(notes, /data-testid="task-progress-steps"/u, "a notes-only card has no invented steps");
  assert.doesNotMatch(notes, /class="agent-plan__status"/u, "and no invented status tray or count");
  assert.match(notes, />Recompute<\/button>/u);
  const done = await renderWorkerSession("idle", { session: { ...session, progress: { markdown: "Done", steps: [{ step: "Verify", status: "completed" }] } } });
  assert.match(done, /data-testid="task-progress-steps"/u, "completed steps stay visible");
  assert.match(done, /class="agent-plan" data-phase=done/u);
  assert.match(done, /class="agent-plan__status-label">Done · <span class="agent-plan__count">1 of 1<\/span>/u);
  assert.doesNotMatch(done, /<details class="chat-run-status__plan"/u);
  assert.match(await renderWorkerSession("idle", { subagents }), /class="chat-run-status__activity-dot"/u, "live work needs no plan");
  assert.doesNotMatch(await renderWorkerSession("idle", { session, subagents: [] }), /class="chat-run-status__activity-dot"/u);
  const view = readFileSync(new URL("./chat/run-status.ts", import.meta.url), "utf8");
  assert.match(view, /keyed\(activity\.signature, html/u);
  assert.match(view, /skidding = actionsGroup \? actionsGroup\.getBoundingClientRect\(\)\.right - trigger\.getBoundingClientRect\(\)\.right : 0/u);
  const css = readStyles("../styles/chat-run-status.css");
  assert.match(css, /\.chat-run-status__activity-dot \{[^}]*display: inline-flex;[^}]*flex: none;/su);
  assert.match(css, /\.chat-run-status__activity-ping \{[^}]*position: absolute;/su);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{\s*\.chat-run-status__activity-ping \{ animation: none;/su);
  const actions = html.slice(html.indexOf('class="chat-pane__actions chat-pane__header-actions"'));
  const controls = ['data-testid="run-status-trigger"', 'aria-label="Continue without a prompt"', 'aria-label="Close session pane"'];
  let previous = -1;
  for (const control of controls) {
    const index = actions.indexOf(control);
    assert.ok(index > previous, "header control follows its predecessor: " + control);
    previous = index;
  }
  const leading = html.slice(html.indexOf('class="chat-pane__header-leading"'), html.indexOf('class="chat-pane__header-trailing"'));
  assert.match(leading, /class="chat-pane__header-leading">\s*<button class="btn btn--ghost btn--icon chat-icon-btn chat-pane__nav-toggle"/u, "navigation leads the header");
  const source = readFileSync(new URL("./home.ts", import.meta.url), "utf8");
  const groupAt = source.indexOf('class="chat-pane__header-leading"');
  const toggleAt = source.indexOf("chat-pane__nav-toggle", groupAt);
  const handleAt = source.indexOf("renderPaneMoveHandle(props.paneMovable)", groupAt);
  assert.ok(groupAt > 0 && toggleAt > groupAt && handleAt > toggleAt, "navigation leads the header");
  const movable = await renderWorkerSession("idle", { mobileNavLayout: true, paneMovable: true });
  const navigationAt = movable.indexOf('aria-label="Open navigation"');
  const moveAt = movable.indexOf('aria-label="Move panel"');
  assert.ok(navigationAt > 0 && moveAt > 0 && navigationAt < moveAt, "navigation comes before the pane handle");
  assert.doesNotMatch(await renderWorkerSession("idle", { mobileNavLayout: false }), /Open navigation/u, "a wide window draws no navigation toggle");
});

test("a bot chat draws no Run status pill: its panel toggle carries the run as a dot", async () => {
  const session = { id: "s", title: "Build", group: "", cwd: "/repo", tool: "durable", status: "running", progress: {
    markdown: "Plan", steps: [{ step: "Verify", status: "in_progress" }],
  } };
  const bot = (panelOpen: boolean, indicator?: "waiting" | "attention" | "running") => ({
    bot: { id: "b", name: "Ada" }, panelOpen, panelId: "panel", ...(indicator ? { indicator } : {}), onTogglePanel: () => {},
  });
  const live = { session, streaming: true };
  const closed = await renderWorkerSession("running", { ...live, bot: bot(false, "waiting") });
  // The pill and its panel are gone whatever the conversation holds: a bot chat's run lives in the panel beside it.
  assert.doesNotMatch(closed, /data-testid="run-status-trigger"|data-testid="run-status"|chat-run-status__trigger/u);
  const header = headerOf(closed);
  assert.match(header, /class="btn btn--ghost btn--icon chat-icon-btn bot-panel-toggle" aria-label=Show the bot panel/u, "the toggle keeps its clean name");
  assert.match(closed, /<span class="bot-panel-toggle__dot" data-tone=waiting aria-hidden="true"><\/span>/u, "the closed panel says what it holds");
  // An open panel already shows the run, and a chat with nothing to report marks nothing.
  assert.doesNotMatch(await renderWorkerSession("running", { ...live, bot: bot(true, "waiting") }), /bot-panel-toggle__dot/u);
  assert.doesNotMatch(await renderWorkerSession("running", { ...live, bot: bot(false) }), /bot-panel-toggle__dot/u);
  const css = readStyles("../styles/bots.css");
  assert.match(css, /\.bot-panel-toggle \{ position: relative; \}/u);
  const dot = css.slice(css.indexOf(".bot-panel-toggle__dot {"), css.indexOf("}", css.indexOf(".bot-panel-toggle__dot {")));
  assert.match(dot, /top: 4px;/u);
  assert.match(dot, /inset-inline-end: 4px;/u);
  assert.match(dot, /width: 6px;/u);
  assert.match(dot, /height: 6px;/u);
  assert.match(dot, /border-radius: var\(--radius-full\);/u);
  assert.match(dot, /background: var\(--accent\);/, "a run with nothing to name is the accent");
  assert.match(css, /\.bot-panel-toggle__dot\[data-tone="waiting"\] \{ background: var\(--warn\); \}/u);
  assert.match(css, /\.bot-panel-toggle__dot\[data-tone="attention"\] \{ background: var\(--danger\); \}/u);
});

test("a bot chat's header keeps the panel toggle and no ⋯ menu", async () => {
  const bot = { bot: { id: "b", name: "Ada" }, panelOpen: false, onTogglePanel: () => {} };
  const html = await renderWorkerSession("idle", { bot });
  const header = headerOf(html);
  assert.match(header, /bot-panel-toggle/u, "the panel toggle stays the header's own bot control");
  assert.doesNotMatch(header, /bot-header-menu|Actions for Ada|Call Ada/u, "the ⋯ menu left the header");
  assert.doesNotMatch(html, /bot-call-toggle/u, "the header draws no Call control of its own");
});

test("a phone's chat column keeps space above its header, and no wider layout moves with it", () => {
  const css = readStyles("../styles/openclaw-shell.css");
  const bots = readStyles("../styles/bots.css");
  const phoneQuery = "@media (max-width: 768px), (max-width: 932px) and (max-height: 500px) and (orientation: landscape)";
  const preludeAt = (source: string, index: number) => source.slice(source.lastIndexOf("@media", index), source.indexOf("{", source.lastIndexOf("@media", index))).trim();
  const column = [...css.matchAll(/\.app-shell > \.content--chat \{([^}]*)\}/gu)];
  const topOf = (rule: string) => /padding-top:\s*([^;]+);/u.exec(rule)?.[1]?.trim() ?? /(?:^|[^-])padding:\s*([^;]+);/u.exec(rule)?.[1]?.trim().split(/\s+/u)[0];
  assert.deepEqual(column.map((match) => topOf(match[1]!)), ["0", undefined, "var(--chat-phone-top-pad)"],
    "only the phone's rule pads the column's top: the base rule and the 769–900px one keep none, so a 1440x900 window is untouched");
  // One number for a phone's top pad, written once and read by both chat columns.
  const declared = [...css.matchAll(/--chat-phone-top-pad:\s*([^;]+);/gu)];
  assert.deepEqual(declared.map((match) => match[1]!.trim()), ["12px"], "the top pad is declared once, as 12px");
  assert.equal(preludeAt(css, declared[0]!.index!), phoneQuery, "and it is the phone's number, so no wider layout gets it");
  const phone = column.at(-1)!;
  assert.match(phone[1]!, /padding: var\(--chat-phone-top-pad\) 4px 0;/u, "the phone's header row starts 12px under the inset, not 4px");
  assert.doesNotMatch(phone[1]!, /env\(safe-area-inset-top\)/u, "the device inset stays the shell's one: the chat column never applies it twice");
  assert.equal(preludeAt(css, phone.index!), phoneQuery, "the padding lives in the phone query alone");
  assert.match(css, /@media \(display-mode: browser\) and \(max-width: 900px\)[^]*?\.app-shell,\s*\.settings-shell \{\s*padding-top: var\(--safe-area-top, 0px\);/u, "and the shell keeps the single `--safe-area-top` inset it had");
  // A bot's chat is its own column (`bots.css`): the same two rules, in the one file whose rule can reach it.
  const botColumn = [...bots.matchAll(/\.app-shell > \.content--chat:has\(> \.bot-workspace\) \{([^}]*)\}/gu)];
  assert.deepEqual(botColumn.map((match) => topOf(match[1]!)), ["0", "var(--chat-phone-top-pad, 12px)"],
    "a bot's chat keeps no pad of its own on a wide layout, and the phone's pad on a phone");
  assert.match(botColumn[0]![1]!, /gap: 0; padding: 0;/u, "the wide rule still zeroes every side, so 1440x900 does not move");
  assert.equal(preludeAt(bots, botColumn[1]!.index!), phoneQuery, "a bot's pad is the phone's, and it lives beside the rule that zeroes the padding");
  assert.ok(botColumn[0]!.index! < botColumn[1]!.index!, "after it in source order, so this padding-top is the one that applies");
  for (const rule of [...column, ...botColumn]) assert.doesNotMatch(rule[1]!, /env\(/u, "no column writes a second `env()` for the device inset");
});

test("Run status counts live child sessions while closed and draws capped session rows only while open", async () => {
  const { childSessionsByParent } = await import("../lib/session/sidebar-sessions.ts");
  const childSessions = childSessionsByParent([{ label: "", sessions: Array.from({ length: 10 }, (_, i) => ({
    id: `child-${i}`, title: `Operator child ${i}`, parentId: "s", status: i === 9 ? "running" : i === 8 ? "waiting" : i === 7 ? "error" : "idle",
    tool: "durable", cwd: "/repo", displayCwd: "", group: "", createdAt: "", updatedAt: "",
    ...(i === 8 ? { question: { id: "q", method: "select", title: "Which branch?" } } : {}),
    ...(i === 7 ? { failure: "Provider refused" } : {}),
    ...(i === 6 ? { unread: true } : {}),
  })) }]).get("s")!;
  const subagents = [{ taskId: "a", sessionId: "helper", parentSessionId: "s", title: "Helper title", status: "running", startedAt: new Date().toISOString(), updatedAt: new Date().toISOString() }];
  const watchers = { expanded: new Set(), pending: new Set(), errors: {}, onExpanded: () => {}, onAction: () => {}, watchers: [{ id: "w", purpose: "Watcher purpose", target: "", outcome: "", command: "true", pid: null, logPath: "", state: "running", startedAt: new Date().toISOString(), lastLine: "" }] };
  const closed = await renderWorkerSession("idle", { childSessions, subagents, watchers });
  assert.match(closed, /class="chat-run-status__count"> · 1 helper · 1 session · 1 waiting · 1 failed · 1 watcher</u);
  assert.match(closed, /1 session running/u);
  assert.match(closed, /1 session waiting, 1 session failed/u, "a child the operator owes an answer is announced while the pill is closed");
  assert.doesNotMatch(closed, /Operator child|aria-label="Sessions"/u, "closed panels do not construct child rows");
  const open = await renderWorkerSession("idle", { childSessions, subagents, watchers, runStatusPanelOpen: true });
  const helper = open.indexOf('>Helpers<');
  const sessions = open.indexOf('aria-label="Sessions"');
  const watcher = open.indexOf('>Watchers<');
  assert.ok(helper > 0 && sessions > helper && watcher > sessions, "Sessions sits between Helpers and Watchers");

  // The section's own head says what the children add up to, and its tint says whether that is a question or a failure.
  assert.match(open, /<span class="chat-run-status__meta" data-status=waiting>2 need you<\/span>/u);

  // A question, then a failure, then the running child: what the operator owes comes before what is still going.
  const ask = open.indexOf(">Operator child 8<");
  const failed = open.indexOf(">Operator child 7<");
  const running = open.indexOf(">Operator child 9<");
  assert.ok(ask > 0 && failed > ask && running > failed, `needs-you rows come first: ${ask}, ${failed}, ${running}`);
  assert.match(open, /data-session-kind=waiting data-lane=needs-you/u);
  assert.match(open, /<span class="chat-run-status__helper-icon chat-run-status__session-icon" data-kind=waiting>/u, "a question draws the message mark");
  assert.match(open, /<span class="chat-run-status__session-state" data-tone=warn>Waiting<\/span><span class="chat-run-status__session-detail"> · Which branch\?<\/span>/u);
  assert.match(open, /aria-label=Open session Operator child 8, Waiting, Which branch\?/u, "a row's name carries what its second line says");
  assert.match(open, /<span class="chat-run-status__helper-icon chat-run-status__session-icon" data-kind=failed>/u, "a failure draws the alert mark");
  assert.match(open, /<span class="chat-run-status__session-state" data-tone=danger>Error<\/span><span class="chat-run-status__session-detail"> · Provider refused<\/span>/u);
  assert.match(open, /data-session-kind=running data-lane=working/u);
  assert.match(open, /data-kind=running><span class="session-run-spinner" aria-hidden="true"><\/span><\/span>/u, "a running child draws the spinner");
  assert.match(open, /<span class="chat-run-status__session-state" data-tone=accent>Running<\/span>/u);

  // Its rows are built only while the popover is open; the idle ones sit behind one quiet fold, unread first.
  assert.equal(open.match(/aria-label=Open session Operator child/gu)?.length, 10);
  assert.match(open, /<details class="chat-run-status__children chat-run-status__sessions-fold" data-testid="run-status-sessions-idle-fold">/u);
  assert.match(open, /<span class="chat-run-status__sessions-fold-dot" aria-hidden="true"><\/span><span class="chat-run-status__sessions-fold-label">7 idle · 1 unread<\/span>/u);
  assert.match(open, /data-session-kind=unread data-lane=idle/u, "the unread idle child leads its lane");
  assert.match(open, /<span class="chat-run-status__session-unread-dot" aria-hidden="true"><\/span>/u);
  assert.match(open, /<span class="chat-run-status__session-state" data-tone=accent>Unread<\/span>/u);
  assert.ok(open.indexOf(">Operator child 6<") < open.indexOf(">Operator child 0<"), "an unread idle child sorts first in its fold");
  assert.doesNotMatch(open, /chat-run-status__note">\+/u, "the fold, not the warning note, carries what it hides");
  assert.doesNotMatch(await renderWorkerSession("idle", { runStatusPanelOpen: true, subagents }), /aria-label="Sessions"/u);

  // Past both caps the section says how many rows it folded away, and what it could not list at all.
  const many = await renderWorkerSession("idle", {
    childSessions: Array.from({ length: 30 }, (_, i) => ({ id: `busy-${i}`, title: `Busy child ${i}`, parentId: "s", status: "running", tool: "durable", cwd: "/repo", displayCwd: "", group: "", createdAt: "", updatedAt: "" })),
    runStatusPanelOpen: true,
  });
  assert.equal(many.match(/aria-label=Open session Busy child/gu)?.length, 24, "eight open rows and sixteen folded ones");
  assert.match(many, /<span class="chat-run-status__meta">30 running<\/span>/u, "a head with nothing urgent prints no state at all");
  assert.doesNotMatch(many, /data-status=>/u, "not even an empty one");
  assert.match(many, /data-testid="run-status-sessions-active-fold">/u);
  assert.match(many, /<span class="chat-run-status__sessions-fold-label">22 more active<\/span>/u);
  assert.match(many, /<p class="chat-run-status__sessions-more">\+6 more<\/p>/u);

  // A bot's own chat lists what it started through create_session too: Run status draws it under the same
  // Sessions section, at the head of the working lane and counted in the pill, with no idea where the row came from.
  const { mergeChildAndStartedSessions, startedSessionsByBot } = await import("../lib/session/sidebar-sessions.ts");
  const started = startedSessionsByBot([{ label: "", sessions: [{
    id: "bot-started", title: "Bot started session", createdBy: { id: "bot-x", handle: "bot-x", name: "Bot X" },
    status: "running", tool: "durable", cwd: "/repo", displayCwd: "", group: "", createdAt: "", updatedAt: "2099-01-01T00:00:00Z",
  }] }]).get("bot-x") ?? [];
  const merged = mergeChildAndStartedSessions(childSessions, started);
  const openWithStarted = await renderWorkerSession("idle", { childSessions: merged, subagents, watchers, runStatusPanelOpen: true });
  assert.match(openWithStarted, /class="chat-run-status__count"> · 1 helper · 2 sessions · 1 waiting · 1 failed · 1 watcher</u);
  assert.match(openWithStarted, /2 sessions running/u);
  assert.match(openWithStarted, /aria-label=Open session Bot started session, Running, now/u);
  assert.ok(openWithStarted.indexOf(">Bot started session<") < openWithStarted.indexOf(">Operator child 9<"),
    "the newest running session sorts first, whether it came from a parent's children or a bot's started list");
  assert.match(openWithStarted, /<span class="chat-run-status__sessions-fold-label">7 idle · 1 unread<\/span>/u, "the merged session shares the section's own fold");
});

test("Plan recompute exposes pending, connection and failure without discarding steps", async () => {
  const session = { id: "s", title: "Build", group: "", cwd: "/repo", tool: "pi", status: "running", progress: {
    markdown: "Keep this card", steps: [{ step: "Verify", status: "in_progress" }],
  } };
  const normal = await renderWorkerSession("running", { session, streaming: true });
  assert.match(normal, /data-hui-tooltip="Ask HUI to recompute the plan from what is actually done and running"/u);
  assert.match(normal, /\?disabled=false[^>]*>Recompute</u);
  const pending = await renderWorkerSession("running", { session, progressRefresh: { pending: true, error: undefined } });
  assert.match(pending, /\?disabled=true[^>]*>Recomputing…</u);
  const offline = await renderWorkerSession("idle", { session, connection: "reconnecting" });
  assert.match(offline, /\?disabled=true[^>]*>Recompute</u);
  const waiting = await renderWorkerSession("waiting", { session: { ...session, status: "waiting" } });
  assert.match(waiting, /\?disabled=true[^>]*>Recompute</u, "the button agrees with the controller's status guard");
  assert.match(waiting, /class="agent-plan" data-phase=draft/u, "waiting for an answer is not work in hand");
  assert.match(waiting, /class="agent-plan__status-label">Paused · <span class="agent-plan__count">0 of 1<\/span>/u);
  const failed = await renderWorkerSession("idle", { session, progressRefresh: { pending: false, error: "utility unavailable" } });
  assert.match(failed, /role="alert">Could not recompute the plan: utility unavailable</u);
  assert.match(failed, /Keep this card/u);
  assert.match(failed, /data-testid="task-progress-steps"/u);
});

test("only the operator's press opens the Run status popover", () => {
  const view = readFileSync(new URL("./chat/run-status.ts", import.meta.url), "utf8");
  // The only path that opens the popover is Web Awesome's own response to a press on its trigger: the view writes no
  // `open`, calls no `show()`, and the `<wa-popover>` tag binds no `open`, so a future programmatic open has to fail here
  // and in CHAT-090.
  assert.doesNotMatch(view, /\.open\s*=\s*true/u);
  assert.doesNotMatch(view, /\.show\(\)/u);
  const popover = view.match(/<wa-popover\b[^>]*>/u)?.[0];
  assert.ok(popover, "the view draws the popover");
  assert.doesNotMatch(popover, /\bopen\b/u, `the popover tag binds no open: ${popover}`);
});

test("the chat header keeps one row under 70px and gives a phone's row to the chat's own name", async () => {
  const styles = readStyles("../styles/openclaw-chat.css");
  // One row: the header is the reference's single flex line, and neither chip introduces a second one.
  assert.match(styles, /:is\(\.content--chat, \.hui-session-multiplex__cell, \.hui-embedded-session\) > \.transcript__head \{ flex: 0 0 auto; min-height: 48px;/u);
  assert.match(styles, /\.chat-pane__model-chip \{ display: flex; flex: 0 1 auto; min-width: 0; max-width: 260px; \}/u);
  assert.match(styles, /\.transcript__head \.chat-pane__header-trailing \{ display: flex; flex: 0 0 auto; align-items: center;/u);
  // The chip is a 28px pill like the run's, so the row stays under the phone's 70px whatever it carries.
  assert.match(styles, /\.chat-pane__model-chip \.chat-controls__model-trigger \{[^}]*height: 28px;[^}]*min-height: 28px;/su);
  assert.match(styles, /\.chat-pane__model-chip \.chat-controls__inline-select-label \{ flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; \}/u, "the name gives way first");
  // A short header drops the level word, then takes the chip's share of the header instead of its own content, because
  // the cluster beside it is sized by what it holds: a phone's row then writes the name of the chat itself, and no rigid
  // floor eats that room back. Below 420 the chip is its marks alone.
  assert.match(styles, /@container session-header \(max-width: 720px\) \{\s*\.chat-pane__model-effort-word \{ display: none; \}/u);
  assert.match(styles, /@container session-header \(max-width: 560px\) \{\s*\.chat-pane__model-chip \{ min-width: 0; max-width: 20cqi; \}/u, "the chip takes a share of the header, not its own width");
  assert.doesNotMatch(styles, /\.chat-pane__model-chip \{[^}]*min-width: 104px;/su, "no rigid floor the chat's name has to pay for");
  assert.match(styles, /@container session-header \(max-width: 420px\) \{\s*(?:\/\*[\s\S]*?\*\/\s*)?\.chat-pane__model-chip \.chat-controls__inline-select-label \{ display: none; \}/u, "a phone's header writes one name, the chat's own");

  // A bot chat carries the panel toggle and no Run status pill of its own, and still leads with the model chip; the
  // context ring moved to the composer, so the header no longer draws it.
  const bot = await renderWorkerSession("running", {
    session: { ...SESSION_STARTED_BY_ADA, status: "running", bot: { id: "bot-ada", handle: "ada", name: "Ada" } },
    bot: { bot: ADA, panelOpen: false, panelId: "panel", onTogglePanel: () => {} },
    streaming: true,
    models: [OPUS], currentModel: OPUS, thinking: "medium",
  });
  const header = headerOf(bot);
  assert.match(header, /data-testid="chat-model-chip"/u);
  assert.doesNotMatch(header, /data-testid="chat-context-chip"/u, "the ring is a composer control now");
  assert.doesNotMatch(header, /chat-run-status__trigger/u, "a bot's run state is the panel beside its chat, never a second pill");
  assert.match(header, /bot-panel-toggle/u, "the panel toggle is the one bot control in the row");
});

test("the header's pickers and the composer's share one exclusive picker pattern", () => {
  const source = readFileSync(new URL("./home.ts", import.meta.url), "utf8");
  const styles = readStyles("../styles/openclaw-chat.css");

  assert.match(source, /function prepareComposerPicker/);
  // One lane: the model chip in the header, the context ring and every other picker in a composer, and the Run status
  // popover that shares the header's lane with the chip.
  assert.match(source, /details\.closest\("\.agent-chat__input, \.chat-pane__header-actions"\)/);
  assert.match(source, /querySelectorAll<HTMLDetailsElement>\("details\[open\]"\)/);
  assert.match(source, /querySelector<HTMLElement & \{ hide\?: \(\) => void \}>\("\.chat-run-status__popover"\)\?\.hide\?\.\(\)/);
  assert.match(source, /@click=\$\{prepareComposerPicker\}/);
  assert.match(source, /@keydown=\$\{closeComposerPicker\}/);
  // The header's pickers open under their trigger, a composer's above it where the keyboard sits.
  assert.match(source, /positionNativePicker\(picker, picker\.closest\("\.chat-pane__header-actions"\) \? "below" : "above"\)/);
  const effort = readFileSync(new URL("./effort-selector.ts", import.meta.url), "utf8");
  assert.match(effort, /class=\$\{`chat-controls__reasoning-range /);
  assert.match(effort, /class="chat-controls__reasoning-dots"/);
  assert.match(effort, /class="chat-controls__reasoning-spectrum"/);
  assert.match(effort, /@hui-input=\$\{/);
  assert.match(styles, /\.chat-controls__effort-menu\s*\{[^}]*width: min\(330px,/s);
  assert.match(styles, /\.chat-controls__reasoning-spectrum::before\s*\{[^}]*clip-path: inset\(0 calc\(\(1 - var\(--effort-fill, 0\)\) \* 100%\) 0 0\);/s);
  assert.match(styles, /\.chat-controls__reasoning-range ui-slider-thumb\s*\{[^}]*width: calc\(24px \+ 10px \* var\(--effort-fill, 0\)\);/s);
  assert.doesNotMatch(styles, /\.chat-controls__effort-picker\s*\{\s*display:\s*none;\s*\}/);
  assert.match(styles, /--chat-composer-chip-height:/);
  assert.match(source, /@toggle=\$\{openModelPicker\}/);
});

test("the model chip drills from providers to one provider's models and searches every provider", () => {
  const source = readFileSync(new URL("./home.ts", import.meta.url), "utf8");
  const styles = readStyles("../styles/openclaw-chat.css");

  // The step lives on the menu element Lit keeps, so browsing or typing survives a streamed re-render, and one function
  // paints every path into it.
  assert.match(source, /function syncModelPicker\(menu: HTMLElement, query: string\): void \{/);
  assert.match(source, /const view = modelPickerView\(query, menu\.dataset\["stepProvider"\] \?\? ""\);/);
  assert.match(source, /menu\.dataset\["modelStep"\] = view\.step;/);
  assert.match(source, /syncModelPicker\(element, element\.querySelector<HTMLInputElement>\("\.chat-controls__model-search"\)\?\.value \?\? ""\)/);
  // A streamed frame re-renders a closed picker too: it returns before it queries a single row, and the toggle that
  // opens it is what paints the panes.
  const sync = source.slice(source.indexOf("function syncModelPicker("), source.indexOf("function searchModelPicker("));
  assert.match(sync, /void \{\n(?:  \/\/[^\n]*\n)*  if \(menu\.closest\("details"\)\?\.open !== true\) return;\n/u,
    "a closed picker returns first");
  assert.ok(sync.indexOf("closest(\"details\")") < sync.indexOf("querySelector"), "and never queries the rows it would have painted");
  // The menu's own ref hands the open picker its box; a closed one is not read at all, so no streamed frame of a
  // conversation whose picker is shut touches its rows.
  assert.match(source, /ref\(\(element\) => \{\n\s+if \(!\(element instanceof HTMLElement\) \|\| element\.closest\("details"\)\?\.open !== true\) return;/u,
    "a closed picker's ref reads nothing either");
  // A provider row and the back control move the step in place; the popover stays open.
  assert.match(source, /menu\.dataset\["stepProvider"\] = row\.dataset\["modelPickerProvider"\] \?\? "";\s*syncModelPicker\(menu, ""\);/);
  assert.match(source, /data-model-picker-back aria-label="Back to providers"/);
  assert.match(source, /data-model-picker-provider=\$\{group\.provider\} data-model-picker-label=\$\{group\.label\}/);
  assert.match(source, /<span class="chat-pane__model-provider-count">\$\{group\.models\.length\} \$\{group\.models\.length === 1 \? "model" : "models"\}<\/span>/);
  // Every model row searches on its own words and knows its provider, which is what the panes and the search read.
  assert.match(source, /data-model-search=\$\{modelSearchText\(model\)\} data-model-provider=\$\{model\.provider\}/);
  assert.match(source, /formatModelDisplayName\(model, \{ providerLabel: group\.label \}\)/);
  // A picker opens clean, on the one provider's models when there is nothing to choose between.
  assert.match(source, /modelPickerOpeningView\(\[\.\.\.new Set\(providers\)\]\)/);
  // The rows and panes are painted per step, not laid out by the sheet alone.
  assert.match(styles, /\.chat-pane__model-step\[hidden\], \.chat-pane__model-head\[hidden\], \.chat-pane__model-empty\[hidden\] \{ display: none; \}/u);
  assert.match(styles, /\.chat-pane__model-menu\[data-model-step="search"\] \.chat-controls__model-option-meta \{ display: inline-flex; \}/u, "a search result names its provider");
  assert.match(styles, /\.chat-pane__model-browse \{ flex: 1 1 auto; min-height: 0; overflow-y: auto;/u, "the list scrolls under the reasoning controls");
});

test("a model picker's panes follow one rule: every provider's matches, one provider's models, or the providers", async () => {
  const { modelPickerView, modelPickerOpeningView, modelPickerShows } = await import("./home.ts");
  assert.deepEqual(modelPickerView("", ""), { step: "providers", provider: "" });
  assert.deepEqual(modelPickerView("   ", "anthropic"), { step: "models", provider: "anthropic" });
  assert.deepEqual(modelPickerView("opus", "anthropic"), { step: "search", provider: "anthropic" }, "a search keeps the provider it can return to");
  assert.deepEqual(modelPickerOpeningView([]), { step: "providers", provider: "" });
  assert.deepEqual(modelPickerOpeningView(["anthropic"]), { step: "models", provider: "anthropic" }, "one provider is nothing to choose between");
  assert.deepEqual(modelPickerOpeningView(["anthropic", "openai"]), { step: "providers", provider: "" });

  const opus = { provider: "anthropic", search: "opus anthropic" };
  const other = { provider: "openai", search: "gpt openai" };
  assert.equal(modelPickerShows(opus, "", { step: "models", provider: "anthropic" }), true);
  assert.equal(modelPickerShows(other, "", { step: "models", provider: "anthropic" }), false, "the models pane is one provider's");
  assert.equal(modelPickerShows(opus, "opus", { step: "search", provider: "openai" }), true, "a search reaches every provider");
  assert.equal(modelPickerShows(other, "opus", { step: "search", provider: "openai" }), false);
  assert.equal(modelPickerShows(opus, "", { step: "providers", provider: "" }), false, "the provider list draws no models");
});

test("a picker's side follows the room it has, preferring the one its caller asks for", async () => {
  const { pickerSide } = await import("./home.ts");
  assert.equal(pickerSide("above", 300, 200), "above", "a composer opens over the keyboard");
  assert.equal(pickerSide("below", 260, 200), "below", "the header opens under its chip");
  assert.equal(pickerSide("above", 40, 300), "below", "a picker at the top of the viewport opens where the room is");
  assert.equal(pickerSide("below", 400, 30), "above", "and one at the bottom opens up");
  assert.equal(pickerSide("below", 100, 90), "below", "a short page keeps the preferred side while it fits a menu");
});

test("the model control names the model and says why it cannot switch while PI has no catalog", () => {
  const source = readFileSync(new URL("./home.ts", import.meta.url), "utf8");
  const styles = readStyles("../styles/openclaw-chat.css");

  // No catalog: the chip still names the model PI reports, says it cannot be switched, and its popover says why.
  assert.match(source, /const modelText = `Model: \$\{triggerName\}\$\{catalog \? "" : "\. No model catalog available"\}`/);
  assert.match(source, /PI has not reported a model catalog/);
  assert.doesNotMatch(source, /Default \(Full Access\)/);
  assert.match(styles, /\.chat-controls__inline-select-trigger--disabled/);
});

test("the launch directory picker uses the themed combobox instead of a native datalist", () => {
  const source = readFileSync(new URL("./directory-picker.ts", import.meta.url), "utf8");
  const consumer = readFileSync(new URL("./home.ts", import.meta.url), "utf8");
  assert.match(consumer, /renderDirectoryPicker\(/);
  assert.doesNotMatch(consumer, /<datalist id="(?:launch-directories|group-default-directories)"/);
  const styles = readStyles("../styles/openclaw-workspaces.css") + readStyles("../styles/openclaw-launch.css");

  assert.match(source, /role="combobox"/);
  assert.match(source, /class="new-session-page__directory-menu" role="listbox"/);
  assert.match(source, /role="option"/);
  assert.doesNotMatch(source, /<datalist id="launch-directories"/);
  assert.match(styles, /\.new-session-page__directory-menu/);
});

test("the composer shows context usage and only offers compaction on a live idle session", async () => {
  const usage = { percent: 50, contextTokens: 5_000, contextWindow: 10_000, inputTokens: 1_000, outputTokens: 200, costUsd: 0.05, sessionCost: { usd: 1.23, source: "Metered", asOf: new Date().toISOString() } };
  const ready = await renderWorkerSession("idle", { usage });
  assert.match(ready, /aria-label=Context window: 50% used/u);
  assert.match(ready, /Latest run tokens/u);
  assert.match(ready, /<dt>Est\. cost<\/dt><dd>\$<hui-count [^>]*>0\.05<\/hui-count><\/dd>/u, "and so does the run's estimate");
  assert.match(ready, /<dt>Metered<\/dt><dd>\$<hui-count [^>]*>1\.23<\/hui-count><\/dd>/u, "the session cost counts to its figure, the dollar sign outside it");
  assert.match(ready, /<dt>Checked<\/dt>/u);
  assert.match(ready, /context-usage__compact" \?disabled=false/u);
  for (const state of [{ streaming: true }, { compaction: { status: "running" } }, ...["saved", "reconnecting", "outdated"].map((connection) => ({ connection }))]) {
    assert.match(await renderWorkerSession("idle", { usage, ...state }), /context-usage__compact" \?disabled=true/u);
  }
  assert.doesNotMatch(await renderWorkerSession("idle", { usage, session: { id: "bot", title: "Bot", tool: "pi", status: "idle", bot: "bot" } }), /Compact now/u);
});

test("the meter adds what every model call cost, compaction summaries included", async () => {
  const usage = { percent: 10, contextTokens: 2_000, contextWindow: 200_000, inputTokens: 1_000, outputTokens: 200, costUsd: 0.01, sessionTotal: { tokens: 1_200_000, usd: 4.25, reported: true, asOf: Date.now() - 60_000 } };
  const html = await renderWorkerSession("idle", { usage });
  assert.match(html, /Session total/u);
  assert.match(html, /<dt>All model calls<\/dt><dd>1\.2m tokens · \$4\.25<\/dd>/u, "the whole conversation, not the latest run");
  assert.doesNotMatch(html, /Latest run tokens/u, "the run's figures give way to the session's");
  assert.match(html, /<dt>Checked<\/dt>/u);
  const unpriced = await renderWorkerSession("idle", { usage: { ...usage, sessionTotal: { tokens: 12_000, usd: null, reported: true, asOf: Date.now() } } });
  assert.match(unpriced, /12\.0k tokens · unpriced/u, "a call nobody priced is said, not counted as free");
  assert.match(unpriced, /<dt>Checked<\/dt>/u);
  // Version skew: a worker from before `reported` sends its total without the field, and still spent what it says.
  const legacy = await renderWorkerSession("idle", { usage: { ...usage, sessionTotal: { tokens: 12_000, usd: null } } });
  assert.match(legacy, /12\.0k tokens · unpriced/u, "an older payload's total still reads");
  assert.doesNotMatch(legacy, /No calls recorded yet/u, "not as an empty ledger");
  const empty = await renderWorkerSession("idle", { usage: { ...usage, sessionTotal: { tokens: 0, usd: null, reported: false, asOf: Date.now() } } });
  assert.match(empty, /<dt>All model calls<\/dt><dd>No calls recorded yet<\/dd>/u, "an empty ledger says no call was recorded");
  assert.doesNotMatch(empty, /<dd>0 tokens/u, "rather than reading as a zero total");
  assert.match(empty, /<dt>Checked<\/dt>/u, "when it was read still shows");
  const bot = { id: "bot", title: "Bot", group: "", cwd: "/repo", displayCwd: "repo", tool: "durable", status: "idle" as const, bot: { id: "b", handle: "ada", name: "Ada" } };
  const botChat = await renderWorkerSession("idle", { session: bot, usage, botCost: { usd: 1.5, subagents: 0 } });
  assert.doesNotMatch(botChat, /Session total/u, "a bot's cost already counts its chat and its subagents");
  assert.doesNotMatch(botChat, /Latest run tokens/u);
});

test("a bot's chat says what the bot has cost, and how much of it is its subagents", async () => {
  const bot = { id: "bot", title: "Bot", group: "", cwd: "/repo", displayCwd: "repo", tool: "durable", status: "idle" as const, bot: { id: "b", handle: "ada", name: "Ada" } };
  const usage = { percent: 10, contextTokens: 2_000, contextWindow: 200_000, inputTokens: 1_000, outputTokens: 200, costUsd: 0.01 };
  const render = async (botCost: object) => await renderWorkerSession("idle", { session: bot, usage, botCost });
  const paid = await render({ usd: 1.5, memory: 0.25, subagents: 3 });
  assert.match(paid, /Bot cost/u);
  assert.match(paid, /<dt>Includes 3 subagents<\/dt><dd>\$1\.75<\/dd>/u, "the panel's total, memory included");
  assert.match(await render({ usd: 1.5, memory: 0.25, subagents: 1 }), /<dt>Includes one subagent<\/dt><dd>\$1\.75<\/dd>/u);
  assert.match(await render({ usd: null, memory: 0, subagents: 0 }), /<dt>Chat, subagents and memory<\/dt><dd>Not reported<\/dd>/u);
  assert.match(await render({ reading: true }), /<dt>Reading<\/dt><dd>cost…<\/dd>/u);
  assert.match(await render({ remote: "build-2" }), /<dt>Kept on<\/dt><dd>build-2<\/dd>/u, "a worker keeps its own");
  assert.doesNotMatch(await renderWorkerSession("idle", { usage }), /Bot cost/u, "an ordinary session has no bot to price");
});

test("the context popover splits the meter into what the context carries", async () => {
  const breakdown = [{ id: "system", tokens: 400 }, { id: "tools", tokens: 200, count: 12 }, { id: "conversation", tokens: 300, count: 40 }, { id: "summary", tokens: 100 }];
  const usage = { percent: 10, contextTokens: 1_000, contextWindow: 10_000, inputTokens: 10, outputTokens: 2, costUsd: 0.01, breakdown };
  const cells = (html: string) => html.match(/class="context-window__cell [^"]*"/gu) ?? [];
  const cellsOf = (html: string, part: string) => cells(html).filter((cell) => cell.includes(`context-window__cell--${part}"`)).length;
  const html = await renderWorkerSession("idle", { usage });

  // The card is one named group, ahead of the spend sections, with the model tag only once a model is reported.
  assert.match(html, /class="context-window" role="group" aria-label="Context window" data-level=normal>/u, "the card is one named group");
  assert.ok(html.indexOf('aria-label="Context window"') < html.indexOf("Latest run tokens"), "the card leads the popover, the spend follows it");
  assert.doesNotMatch(html, /context-window__model/u, "no model reported, no tag");
  const tagged = await renderWorkerSession("idle", { usage, currentModel: { provider: "openai", id: "gpt", name: "GPT-5.6" } });
  assert.match(tagged, /class="context-window__model">/u);
  const tag = tagged.slice(tagged.indexOf('class="context-window__model">'), tagged.indexOf('class="context-window__figure"'));
  assert.match(tag, /chat-controls__trigger-provider-icon/u, "the tag carries the provider's mark");
  assert.match(tag, /<span class="context-window__model-name">GPT-5\.6<\/span>/u, "and the model's name");

  // The figure: the total's row, one row per part, and the occupancy percent, all decorative.
  assert.match(html, /class="context-window__figure" data-testid="context-window-figure" aria-hidden="true">/u);
  assert.match(html, /class="context-window__roll-row context-window__roll-row--total"><span class="context-window__roll-value">1\.0k<\/span><span class="context-window__roll-unit">of 10\.0k tokens<\/span>/u, "the total sits in the roll");
  assert.match(html, /class="context-window__roll-row" data-part=system><span class="context-window__roll-value">400<\/span><span class="context-window__roll-unit">System prompt<\/span>/u, "each part rolls its own tokens");
  assert.match(html, /class="context-window__roll-row" data-part=summary><span class="context-window__roll-value">100<\/span><span class="context-window__roll-unit">Summarized conversation<\/span>/u);
  assert.match(html, /class="context-window__percent" data-testid="context-window-percent">10%<\/span>/u);
  assert.match(html, /class="sr-only">1\.0k of 10\.0k tokens used, 10 percent<\/span>/u, "one sentence says what the figure draws");

  // The field: 216 cells, each row of the split drawing its own run and the rest of the window left empty.
  assert.match(html, /class="context-window__field" data-testid="context-window-field" aria-hidden="true">/u);
  assert.equal(cells(html).length, 216, "the field is 216 cells");
  assert.equal(cellsOf(html, "system"), 8);
  assert.equal(cellsOf(html, "tools"), 5);
  assert.equal(cellsOf(html, "conversation"), 6);
  assert.equal(cellsOf(html, "summary"), 3);
  assert.equal(cellsOf(html, "empty"), 194, "the rest of the window stays empty");
  assert.match(html, /class="context-window__cell context-window__cell--system" data-part="system" data-testid="context-window-cell" style="--cell-index: 0">/u, "a part's cells name it for the hover rules");
  assert.doesNotMatch(html, /context-window__cell--(?:used|empty)" data-part=[a-z]/u, "only a real part names itself on a cell");

  // The rows keep their detail, tokens and percent, with the estimate's note, and the tray carries the room left.
  assert.match(html, /<li class="context-usage__part context-usage__part--system" data-part=system data-testid="context-window-row">/u, "each split row is one row of the card, named for its part");
  assert.match(html, /System prompt<\/span><span class="context-usage__part-tokens">400<\/span><span class="context-usage__part-percent">4%<\/span>/u);
  assert.match(html, /Tool definitions<\/span><span class="context-usage__part-detail">12 tools<\/span>/u);
  assert.match(html, /Conversation<\/span><span class="context-usage__part-detail">40 messages<\/span>/u);
  assert.match(html, /Summarized conversation/u);
  assert.match(html, /Category breakdown is estimated/u);
  assert.match(html, /class="context-window__caption" aria-live="polite">/u);
  assert.match(html, /class="context-window__caption-line context-window__caption-line--summary" data-testid="context-window-remaining">9\.0k left<\/span>/u, "the tray reads how much room is left");
  assert.match(html, /class="context-window__caption-line" data-part=conversation aria-hidden="true">Conversation · 3% of the window<\/span>/u, "and a part's own share for when the figure rolls");
  assert.match(html, /class="context-window__tray">/u);
  assert.ok(html.indexOf("Category breakdown is estimated") < html.indexOf("context-window__tray"), "the tray closes the card");

  // Over the window a row and its hover caption share the window's basis: the split can add up past 100%.
  const over = await renderWorkerSession("idle", { usage: {
    percent: 150, contextTokens: 300_000, contextWindow: 200_000, inputTokens: 10, outputTokens: 2, costUsd: 0.01,
    breakdown: [{ id: "system", tokens: 40_000 }, { id: "conversation", tokens: 260_000 }],
  } });
  assert.match(over, /class="context-usage__part context-usage__part--conversation" data-part=conversation data-testid="context-window-row">.*?<span class="context-usage__part-percent">130%<\/span>/su, "the row reads the part's share of the window");
  assert.match(over, /class="context-window__caption-line" data-part=conversation aria-hidden="true">Conversation · 130% of the window<\/span>/u, "the hover caption agrees with the row");
  assert.equal(cellsOf(over, "system"), 30);
  assert.equal(cellsOf(over, "conversation"), 186);
  assert.equal(cellsOf(over, "empty"), 0, "past the window the field is full");

  // The warning level: amber from 80%, the danger ink and "Window full" from 95%.
  const warn = await renderWorkerSession("idle", { usage: { ...usage, percent: 82, contextTokens: 8_200 } });
  assert.match(warn, /class="context-window" role="group" aria-label="Context window" data-level=warn>/u);
  assert.match(warn, /style=--ctx-color: color-mix\(in srgb, var\(--warn\)/u, "the ring mixes towards the danger ink over 80–95%");
  assert.match(warn, /context-window__caption-line--summary" data-testid="context-window-remaining">1\.8k left<\/span>/u);
  const full = await renderWorkerSession("idle", { usage: { ...usage, percent: 96, contextTokens: 9_600 } });
  assert.match(full, /class="context-window" role="group" aria-label="Context window" data-level=full>/u);
  assert.match(full, /style=--ctx-color: var\(--danger\)/u, "a full window is the danger ink");
  assert.match(full, /context-window__caption-line--summary" data-testid="context-window-remaining">Window full<\/span>/u);

  // The one occupancy percent the card computes is rounded once, so the level, the pill, the sentence, the ring and the
  // caption of the same usage never disagree at a step: 79.6 is the 80% that warns, 94.6 the 95% that reads full.
  const nearWarn = await renderWorkerSession("idle", { usage: { ...usage, percent: 79.6, contextTokens: 7_960 } });
  assert.match(nearWarn, /class="context-window" role="group" aria-label="Context window" data-level=warn>/u, "79.6 rounds to the 80 that warns");
  assert.match(nearWarn, /aria-label=Context window: 80% used/u);
  assert.match(nearWarn, /class="context-window__percent" data-testid="context-window-percent">80%<\/span>/u);
  assert.match(nearWarn, /class="sr-only">8\.0k of 10\.0k tokens used, 80 percent<\/span>/u);
  assert.match(nearWarn, /context-window__caption-line--summary" data-testid="context-window-remaining">2\.0k left<\/span>/u);
  const nearFull = await renderWorkerSession("idle", { usage: { ...usage, percent: 94.6, contextTokens: 9_460 } });
  assert.match(nearFull, /class="context-window" role="group" aria-label="Context window" data-level=full>/u, "94.6 rounds to the 95 that reads full");
  assert.match(nearFull, /aria-label=Context window: 95% used/u);
  assert.match(nearFull, /class="context-window__percent" data-testid="context-window-percent">95%<\/span>/u);
  assert.match(nearFull, /class="sr-only">9\.5k of 10\.0k tokens used, 95 percent<\/span>/u);
  assert.match(nearFull, /context-window__caption-line--summary" data-testid="context-window-remaining">Window full<\/span>/u);

  // While compaction runs the summarisable cells shimmer and the tray says so.
  const compacting = await renderWorkerSession("idle", { usage, compaction: { status: "running" } });
  assert.match(compacting, /class="context-window context-window--compacting" role="group" aria-label="Context window"/u);
  assert.match(compacting, /context-window__caption-line--summary" data-testid="context-window-remaining">Compacting…<\/span>/u);
  assert.match(compacting, /context-usage__compact" \?disabled=true/u);

  // A runtime that reports no split draws the plain used cells with no rows and no note.
  const plain = await renderWorkerSession("idle", { usage: { ...usage, breakdown: undefined } });
  assert.doesNotMatch(plain, /Category breakdown is estimated/u, "a runtime that reports no split keeps the plain field");
  assert.equal(cells(plain).length, 216);
  assert.equal(cellsOf(plain, "used"), 22, "the plain field draws the occupancy as one used run");
  assert.equal(cellsOf(plain, "empty"), 194);
  assert.doesNotMatch(plain, /context-usage__part--/u, "and no split rows");
  assert.doesNotMatch(plain, /data-part=[a-z]/u, "nor any part to hover");

  // A window with no reported occupancy keeps its figure and its window, says the occupancy is unknown and draws
  // the whole field empty; a session with no usage at all says the usage is unavailable and draws no field.
  const fresh = await renderWorkerSession("idle", { usage: { percent: null, contextTokens: null, contextWindow: 200_000, inputTokens: 0, outputTokens: 0, costUsd: null } });
  assert.match(fresh, /class="sr-only">Context occupancy unavailable<\/span>/u);
  assert.match(fresh, /context-window__roll-unit">of 200k tokens<\/span>/u);
  assert.match(fresh, /aria-label=Context window: 200k · usage unavailable/u, "the ring names its window alone");
  assert.match(fresh, /class="context-window__percent" data-testid="context-window-percent">—<\/span>/u);
  assert.match(fresh, /context-window__caption-line--summary" data-testid="context-window-remaining">Occupancy unavailable<\/span>/u);
  assert.equal(cellsOf(fresh, "empty"), 216, "an unknown occupancy leaves the whole field empty");
  const none = await renderWorkerSession("idle");
  assert.match(none, /class="sr-only">Context usage unavailable<\/span>/u);
  assert.match(none, /context-window__roll-value">—<\/span><span class="context-window__roll-unit">usage unavailable<\/span>/u);
  assert.doesNotMatch(none, /context-window__field/u, "no window, no field");

  // A measured total with no occupancy percent derives the percent from the two figures the card already has, so the
  // pill, the ring, the sentence and the caption say one occupancy; a percent with no total has nothing to be a share
  // of, so every one of them says the occupancy is unknown; non-finite numbers never draw.
  const noPercent = await renderWorkerSession("idle", { usage: { percent: null, contextTokens: 1_000, contextWindow: 10_000, inputTokens: 10, outputTokens: 2, costUsd: 0.01 } });
  assert.match(noPercent, /aria-label=Context window: 10% used/u, "the ring reads the derived occupancy");
  assert.match(noPercent, /class="sr-only">1\.0k of 10\.0k tokens used, 10 percent<\/span>/u, "the sentence says the derived percent");
  assert.match(noPercent, /class="context-window__percent" data-testid="context-window-percent">10%<\/span>/u, "the pill agrees with the ring");
  assert.match(noPercent, /data-level=normal/u, "a tenth of the window is the normal level");
  assert.match(noPercent, /context-window__caption-line--summary" data-testid="context-window-remaining">9\.0k left<\/span>/u, "the room left still reads");
  const derivedFull = await renderWorkerSession("idle", { usage: { percent: null, contextTokens: 9_500, contextWindow: 10_000, inputTokens: 10, outputTokens: 2, costUsd: 0.01, breakdown: [{ id: "system", tokens: 5_000 }, { id: "conversation", tokens: 4_500 }] } });
  assert.match(derivedFull, /class="context-window" role="group" aria-label="Context window" data-level=full>/u, "a derived 95% is a full window");
  assert.match(derivedFull, /aria-label=Context window: 95% used/u);
  assert.match(derivedFull, /class="context-window__percent" data-testid="context-window-percent">95%<\/span>/u);
  assert.match(derivedFull, /class="sr-only">9\.5k of 10\.0k tokens used, 95 percent<\/span>/u);
  assert.match(derivedFull, /context-window__caption-line--summary" data-testid="context-window-remaining">Window full<\/span>/u);
  assert.match(derivedFull, /context-usage__part--system" data-part=system data-testid="context-window-row">.*?<span class="context-usage__part-percent">50%<\/span>/su, "the derived total still fits the split to its rows");
  const noTotal = await renderWorkerSession("idle", { usage: { percent: 50, contextTokens: null, contextWindow: 10_000, inputTokens: 10, outputTokens: 2, costUsd: 0.01 } });
  assert.match(noTotal, /aria-label=Context window: 10\.0k · usage unavailable/u, "no total leaves the ring naming its window alone");
  assert.match(noTotal, /class="sr-only">Context occupancy unavailable<\/span>/u);
  assert.match(noTotal, /class="context-window__percent" data-testid="context-window-percent">—<\/span>/u, "no total, no percent pill");
  assert.match(noTotal, /context-window__caption-line--summary" data-testid="context-window-remaining">Occupancy unavailable<\/span>/u);
  assert.equal(cellsOf(noTotal, "empty"), 216, "no total leaves the whole field empty");
  const notANumber = await renderWorkerSession("idle", { usage: { percent: Number.NaN, contextTokens: Number.NaN, contextWindow: 200_000, inputTokens: 0, outputTokens: 0, costUsd: null } });
  assert.doesNotMatch(notANumber, /NaN/u, "non-finite usage never reaches the figure or the ring");
  assert.match(notANumber, /aria-label=Context window: 200k · usage unavailable/u);

  // The card's geometry, its hover-driven roll and its shimmer live in the sheet, not in per-cell script.
  const styles = readStyles("../styles/openclaw-chat.css");
  assert.match(styles, /\.chat-composer__context-popover \{[^}]*width: 344px;/u);
  assert.match(styles, /\.context-window \{ container-type: inline-size;/u);
  assert.match(styles, /\.context-window__field \{ display: grid; grid-template-columns: repeat\(36, 1fr\);/u);
  assert.match(styles, /@media \(hover: hover\) \{[^@]*\.context-window:not\(\.context-window--compacting\):has\(/su, "hover names a part without JavaScript state");
  assert.match(styles, /\.context-window:not\(\.context-window--compacting\) \.context-usage__part:hover \{/u, "a row does not light up while compaction rewrites the field");
  assert.match(styles, /@container \(max-width: 310px\) \{/u);
  assert.match(styles, /@media \(prefers-reduced-motion: reduce\) \{ \.context-window \*/u);
  assert.match(styles, /@keyframes context-window-shimmer/u);
  assert.doesNotMatch(styles, /context-usage__bar--breakdown/u, "the old stacked bar is gone");
});

test("Compact now returns focus to the picker before it compacts", async () => {
  const { renderHome } = await import("./home.ts");
  const usage = { percent: 10, contextTokens: 1_000, contextWindow: 10_000, inputTokens: 10, outputTokens: 2, costUsd: 0.01 };
  const events: string[] = [];
  const view = renderHome(await workerSession("idle", { usage, onCompact: () => events.push("compact") }) as unknown as import("./home.ts").HomeProps);
  const click = clickHandler(view, "context-usage__compact");
  assert.equal(typeof click, "function", "the button binds its own click handler");
  const summary = { focus: () => events.push("focus") };
  const details = { querySelector: (selector: string) => (selector === "summary" ? summary : null) };
  const button = { closest: (selector: string) => (selector === "details" ? details : null) };
  click!({ currentTarget: button } as unknown as MouseEvent);
  assert.deepEqual(events, ["focus", "compact"], "the summary takes focus before the compaction disables the button");
});

test("a picker left open with focus outside it still closes on Escape and gives its trigger the focus", async () => {
  const { positionNativePicker } = await import("./home.ts");
  const keydowns = new Map<EventListenerOrEventListenerObject, boolean>();
  const document = {
    activeElement: null as unknown,
    addEventListener: (type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions) => {
      if (type === "keydown") keydowns.set(listener, typeof options === "boolean" ? options : options?.capture === true);
    },
    removeEventListener: (type: string, listener: EventListenerOrEventListenerObject, options?: boolean | EventListenerOptions) => {
      if (type !== "keydown") return;
      const capture = typeof options === "boolean" ? options : options?.capture === true;
      assert.equal(keydowns.get(listener), capture, "the listener is removed with the same capture flag it was added with");
      keydowns.delete(listener);
    },
  };
  const viewport = Object.assign(new EventTarget(), { offsetTop: 0, offsetLeft: 0, width: 412, height: 867 });
  const windowTarget = Object.assign(new EventTarget(), {
    innerWidth: 412, innerHeight: 867, visualViewport: viewport,
    requestAnimationFrame: () => 1, cancelAnimationFrame: () => {},
  });
  vi.stubGlobal("window", windowTarget);
  vi.stubGlobal("document", document);
  const trigger = { focused: 0, focus() { this.focused += 1; }, getBoundingClientRect: () => ({ top: 100, bottom: 144, right: 200 }) };
  const menu = {
    style: { getPropertyValue: () => "", setProperty: () => {} },
    getBoundingClientRect: () => ({ width: 240, height: 300 }),
    hidePopover: () => {},
  };
  const details = {
    open: true,
    isConnected: true,
    contains: (node: unknown) => node === trigger,
    querySelector: (selector: string) => (selector === "summary" ? trigger : menu),
  };
  const picker = details as unknown as HTMLDetailsElement;
  const press = (key: string) => {
    const event = { key, prevented: 0, stopped: 0, preventDefault() { this.prevented += 1; }, stopPropagation() { this.stopped += 1; } };
    for (const listener of [...keydowns.keys()]) (listener as unknown as (e: typeof event) => void)(event);
    return event;
  };

  positionNativePicker(picker);
  assert.equal(keydowns.size, 1, "an open picker listens on the document for the Escape it cannot hear itself");
  assert.deepEqual([...keydowns.values()], [true], "in capture, before the app's bubble-phase global Escape handler");
  document.activeElement = trigger;
  const inside = press("Escape");
  assert.equal(inside.prevented, 0, "an Escape inside the picker is the element's own handler's, untouched");
  assert.equal(inside.stopped, 0, "and it leaves the press for the handler that owns it");
  assert.equal(details.open, true, "an Escape inside the picker is the element's own handler's");
  assert.equal(trigger.focused, 0);

  document.activeElement = {};
  const outside = press("Escape");
  assert.equal(outside.prevented, 1, "closing the picker marks the press handled");
  assert.equal(outside.stopped, 1, "and stops it before the global handler aborts a running turn");
  assert.equal(details.open, false, "focus elsewhere still lets Escape close the picker");
  assert.equal(trigger.focused, 1, "and hands focus back to the trigger");

  positionNativePicker(picker);
  assert.equal(keydowns.size, 0, "the closed picker leaves no listener behind");
});

test("a bot's own message offers Rewind to here, and a bot's chat offers no fork or compaction", async () => {
  const bot = { id: "bot", title: "Bot", group: "", cwd: "/repo", displayCwd: "repo", tool: "durable", status: "idle", bot: { id: "b", handle: "ada", name: "Ada" } };
  const transcript = [{ kind: "message", id: "u1", role: "user", text: "Plan the week", entryId: 7 }, { kind: "message", id: "a1", role: "assistant", text: "Here it is." }];
  const usage = { percent: 10, contextTokens: 2_000, contextWindow: 200_000, inputTokens: 1_000, outputTokens: 200, costUsd: 0.01, sessionCost: { usd: 0.1, source: "Metered", asOf: new Date().toISOString() } };
  const html = await renderWorkerSession("idle", { session: bot, transcript, usage });
  assert.match(html, /class="chat-group-rewind" aria-label=Rewind to here/u, "the bot's user message offers the rewind");
  assert.doesNotMatch(html, /Fork into a new session from here/u);
  assert.doesNotMatch(html, /Compact now/u);
});

test("a saved PI conversation cannot continue", async () => {
  const html = await renderWorkerSession("disconnected", {
    connection: "saved", session: { id: "s", title: "Saved", tool: "pi", status: "disconnected" },
  });
  assert.match(html, /session-history-action" \?disabled=true[^>]*aria-label="Continue without a prompt"/u);
  assert.doesNotMatch(html, /aria-label="Open terminal"/u);
});

test("PI questions use the inline OpenClaw card instead of a modal", () => {
  const source = readFileSync(new URL("./home.ts", import.meta.url), "utf8");
  const styles = readStyles("../styles/openclaw-chat.css");

  assert.match(source, /class="session-question-card chat-question-panel"/);
  assert.match(source, /Type your own answer here/);
  assert.match(source, /secret \? "Cancel" : "Skip"/);
  assert.match(source, />Submit</);
  // A secret request is masked, kept from password managers and never prefilled.
  assert.match(source, /<input class="input" type="password" name="answer" autocomplete="one-time-code" aria-describedby=\$\{reasonId\} \/>/);
  assert.doesNotMatch(source, /class="question-dialog"/);
  assert.match(styles, /\.chat-question-panel\s*\{[^}]*gap: 12px;[^}]*padding: 14px;/s);
  assert.match(styles, /\.chat-question-panel__option\s*\{[^}]*padding: 10px 11px;/s);
});

test("a pending question is the transcript's last row, not a dock in the composer", async () => {
  const source = readFileSync(new URL("./home.ts", import.meta.url), "utf8");
  const styles = readStyles("../styles/openclaw-chat.css");
  const waiting = await renderWorkerSession("waiting", { question: { id: "q", method: "input", title: "Name?" } });
  const thread = waiting.indexOf('class="chat-thread-inner"');
  const dock = waiting.indexOf('class="chat-question-dock"');
  const composer = waiting.indexOf('class="agent-chat__composer-shell"');
  assert.ok(thread >= 0 && dock > thread && composer > dock, "the card is the transcript's last content, above the composer");
  assert.match(styles, /\.chat-question-dock\s*\{[^}]*min-width: 0;/s);
  assert.doesNotMatch(source, /agent-chat__composer-shell--question-composer/u);
});

test("the pending question card blurs nothing behind it, in the transcript", () => {
  const styles = readStyles("../styles/openclaw-chat.css").replace(/\/\*[\s\S]*?\*\//gu, "");
  const rules = styles.match(/(?<=^|[{}])[^{}]*\.chat-question-dock[^{}]*\{[^}]*\}/gu) ?? [];
  assert.ok(rules.length > 0);
  assert.ok(rules.some((rule) => /\.chat-question-dock \.chat-question-panel\s*\{[^}]*backdrop-filter: none;/su.test(rule)), "the transcript card cancels the dock's blur");
});

test("New Session uses the dedicated PI mascot", () => {
  const source = readFileSync(new URL("./home.ts", import.meta.url), "utf8");

  assert.match(source, /src="\/pi-logo-3d\.png"/);
  assert.doesNotMatch(source, /src="\/apple-touch-icon\.png"/);
});

test("New Session exposes real model and effort controls without a permission fiction", () => {
  const source = readFileSync(new URL("./home.ts", import.meta.url), "utf8");

  assert.match(source, /launchModels: readonly RuntimeModel\[\]/);
  assert.match(source, /onSelectLaunchModel/);
  assert.match(source, /onSelectLaunchThinking/);
  assert.match(source, /class="agent-chat__composer-controls new-session-page__launch-controls chat-controls__model-settings"/);
  assert.match(source, /model: modelValue\(props\.launchModel\)/);
  assert.match(source, /thinking: props\.launchThinking/);
  assert.doesNotMatch(source, /Default \(Full Access\)/);
  assert.doesNotMatch(source, /new-session-page__permission/);
  assert.doesNotMatch(source, /<select[^>]*new-session-page__runtime/);
});

test("New Session opens the same model and reasoning picker the chat's chip does", async () => {
  const source = readFileSync(new URL("./home.ts", import.meta.url), "utf8");
  const launch = source.slice(source.indexOf("function renderLaunchForm"), source.indexOf("/* ── transcript"));
  // One picker, not a model chip beside a separate effort chip: the reasoning panel is inside the same popover.
  assert.match(launch, /renderModelPicker\(\{/);
  assert.match(launch, /reasoning: \{\s*label: "Thinking",\s*level: props\.launchThinking,/);
  assert.doesNotMatch(launch, /renderEffortSelector\(/);

  const html = await renderWorkerSession("idle", {
    session: undefined, workers: [], directorySuggestions: [], groups: [], draft: "Run on Opus",
    launchModels: [OPUS], launchModel: OPUS, launchThinking: "low", launchFast: true, launchAutonomous: "off",
  });
  assert.match(html, /aria-label=Model: Opus · Thinking: Low, fast data-testid="model-picker-trigger"/u, "one chip names the model and the reasoning the session will start on");
  assert.match(html, /class="chat-pane__model-effort-word">Low</u);
  assert.match(html, /aria-label="Reasoning"> <div class="chat-controls__reasoning-panel">/u, "and the panel is in the same popover");
  assert.match(html, /aria-label="Speed"/u);
  assert.doesNotMatch(html, /aria-label="Autonomy"/u, "the form's own switch carries the mode, so the popover does not repeat it");
  assert.equal(html.match(/data-testid="model-picker"/gu)?.length, 1, "New Session draws one picker");
  assert.doesNotMatch(html, /chat-controls__effort-picker/u, "and no separate effort trigger beside it");
});

test("New Session draws the mode it will start on as one two-way switch, and a click on it sets the mode the session starts on", async () => {
  const { renderHome } = await import("./home.ts");
  const styles = readStyles("../styles/openclaw-launch.css");
  const form = (overrides: Record<string, unknown> = {}) => renderWorkerSession("idle", { session: undefined, groups: [], workers: [], directorySuggestions: [], launchModels: [OPUS], launchModel: OPUS, ...overrides });
  const modes = [["off", "Off"], ["autonomous", "Autonomous"]] as const;
  const rendered = await Promise.all(modes.map(([mode]) => form({ launchAutonomous: mode })));
  const autonomous = rendered[1]!;

  // The mode is on the form as a switch of its own, before the model chip: the operator reads it without opening a panel.
  for (const [index, [mode, label]] of modes.entries()) {
    const html = rendered[index]!;
    assert.match(html, /<div class="new-session-page__autonomy-switch" role="group" aria-label="Choose autonomy mode" data-testid="new-session-autonomy-switch">/u, "one group, not a menu");
    assert.ok(html.indexOf('data-testid="new-session-autonomy-switch"') < html.indexOf('data-testid="new-session-composer-shell"'), "in the form's own chip row");
    assert.ok(html.indexOf('aria-label="Choose session group"') < html.indexOf('data-testid="new-session-autonomy-switch"'), "after the group picker");
    // Two options, all on the form, each naming its own mode and pressed only where it is the one the session starts
    // on, and each explaining itself on hover and focus through HUI's own tooltip.
    for (const [value, text] of modes) {
      const pressed = value === mode;
      assert.ok(html.includes(`class="new-session-page__autonomy-option" data-autonomy-option=${value} aria-pressed=${pressed} ?disabled= data-hui-tooltip=${AUTONOMY_DESCRIPTIONS[value]} @click=>${text}</button>`), `${mode} draws ${value} as ${pressed ? "pressed" : "unpressed"}: ${label}`);
    }
    // No sentence is printed under the switch: a line there made the chip row taller than its other picks and pushed
    // the checkout pick onto a line of its own.
    assert.doesNotMatch(html, /new-session-page__autonomy-hint/u, `${mode} prints no sentence under the switch`);
  }
  assert.doesNotMatch(autonomous, /<details[^>]*new-session-page__autonomy/u, "the switch opens nothing");
  const starting = await form({ launchAutonomous: "autonomous", launching: true });
  const switchMarkup = starting.slice(starting.indexOf('data-testid="new-session-autonomy-switch"'), starting.indexOf("</div>", starting.indexOf('data-testid="new-session-autonomy-switch"')));
  assert.equal(switchMarkup.match(/\?disabled=true/gu)?.length, 2, "every mode is disabled while the form is starting");
  // Each option keeps its own words as its name: no second label is invented for them.
  assert.doesNotMatch(switchMarkup, /autonomy-option[^>]*aria-label/u, "an option is named by its own word");

  // One click reports the choice and the mode already on sticks nothing: there is no menu to close and no chip to refocus.
  const choose = async (mode: string) => {
    const launched: string[] = [];
    const view = renderHome(await workerSession("idle", {
      session: undefined, groups: [], workers: [], directorySuggestions: [], launchModels: [OPUS], launchModel: OPUS,
      launchAutonomous: mode, onSelectLaunchAutonomous: (picked: string) => launched.push(picked),
    }) as unknown as import("./home.ts").HomeProps);
    const click = clickHandler(view, "data-autonomy-option=");
    assert.equal(typeof click, "function", "each option binds its own click handler");
    click!({} as unknown as MouseEvent);
    return launched;
  };
  assert.deepEqual(await choose("autonomous"), ["off"], "the first option switches the mode in one click");
  assert.deepEqual(await choose("off"), [], "the mode already on is not a change");

  // The pressed option is a raised neutral pill, and Autonomous takes the reasoning panel's text colour.
  assert.match(styles, /\.new-session-page__autonomy-switch \{[^}]*display: inline-flex;[^}]*border: 1px solid var\(--border\);[^}]*border-radius: 999px;\s*background: var\(--bg\);/su);
  assert.match(styles, /\.new-session-page__autonomy-option \{[^}]*height: 22px;[^}]*font-size: 11.5px;[^}]*cursor: pointer;/su);
  assert.match(styles, /\.new-session-page__autonomy-option\[aria-pressed="true"\] \{[^}]*border-color: var\(--border-strong\);\s*background: var\(--card\);\s*color: var\(--text-strong\);[^}]*font-weight: 600;/su);
  assert.match(styles, /\.new-session-page__autonomy-option\[aria-pressed="true"\]\[data-autonomy-option="autonomous"\] \{ color: var\(--warn\); \}/u);
  assert.doesNotMatch(styles, /new-session-page__autonomy-dot/u);
  // The phone's own sizing keeps the options tappable under a column of chips.
  assert.match(styles, /@media \(max-width: 560px\) \{\s*\.new-session-page__autonomy-option \{ min-height: 28px; padding: 0 11px; font-size: 12.5px; \}/u);
  // The pill is one item in the chip row, with nothing wrapped around it or printed under it, so the row keeps the
  // height of its other picks; on the phone's card it takes the whole row with an even column per option.
  const shellStyles = readStyles("../styles/openclaw-shell.css");
  assert.doesNotMatch(shellStyles, /new-session-page__autonomy/u, "nothing in the shell wraps the switch or prints under it");
  assert.match(styles, /\.new-session-page__triggers \.new-session-page__autonomy-switch \{ grid-area: 3 \/ 1 \/ 4 \/ 3; display: grid; grid-auto-flow: column; grid-auto-columns: minmax\(0, 1fr\); width: 100%; \}/u, "the phone's card gives every option an even cut of the row");
});

test("the checkout pick names a worktree in one word, and every long name in the chip row ellipsises at its cap", async () => {
  const styles = readStyles("../styles/openclaw-launch.css");
  const gitCheckout = { available: true, headBranch: "release/1.0", defaultBranch: "main", branches: ["main", "release/1.0"] };
  const form = (overrides: Record<string, unknown> = {}) => renderWorkerSession("idle", {
    session: undefined, groups: [], workers: [], directorySuggestions: [], launchModels: [OPUS], launchModel: OPUS,
    gitCheckout, workspaceBaseRef: "release/1.0", ...overrides,
  });

  // A worktree's trigger reads the mode alone: the ref it branches from stays in the popover's From field and in the
  // accessible name, so a long branch never stretches the row.
  const worktree = await form({ workspaceWorktree: true });
  assert.ok(worktree.includes("aria-label=Checkout: Worktree from release/1.0"), "the accessible name keeps the ref it branches from");
  assert.ok(worktree.includes('<span class="new-session-page__trigger-label">Worktree</span>'), "the pill says Worktree alone");
  assert.ok(!worktree.includes("New worktree from"), "no sentence under or inside the pill");
  // The current checkout names the branch it switches to, and its accessible name is that branch.
  const current = await form({ workspaceWorktree: false });
  assert.ok(current.includes("aria-label=Checkout: release/1.0"));
  assert.ok(current.includes('<span class="new-session-page__trigger-label">release/1.0</span>'));

  // Every name in the row gives way to the controls beside it: the worker's name and the checkout ref use the trigger
  // label's own ellipsis, the group's value keeps its cap, and the path clips inside its own field.
  const worker = await form({ launchWorkers: [{ id: "w", name: "a-worker-with-a-very-long-name", state: "connected" }], launchWorker: "w" });
  assert.ok(worker.includes('<span class="new-session-page__trigger-label" data-launch-worker>a-worker-with-a-very-long-name</span>'), "the worker's name is a capped label");
  assert.match(styles, /\.new-session-page__triggers \.new-session-page__trigger-label \{ max-width: 10rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; \}/u);
  assert.match(styles, /\.new-session-page__group-value \{ max-width: 10rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; \}/u);
  assert.match(styles, /\.new-session-page__directory-picker > input \{ width: 100%; min-width: 0; text-overflow: ellipsis; \}/u);
});

test("each activity stretch draws one activity trail whose steps wait for the reader", () => {
  const source = readFileSync(new URL("./home.ts", import.meta.url), "utf8");
  const card = readFileSync(new URL("./chat/reasoning-summary.ts", import.meta.url), "utf8");
  const styles = readStyles("../styles/openclaw-chat.css");
  const cardStyles = readFileSync(new URL("../styles/chat-reasoning-summary.css", import.meta.url), "utf8");

  // One trail per stretch: the reasoning and the calls it shares a row with live in the same fold, keyed by the
  // stretch's first transcript position and never by its row id, so a live row id settling to a history id keeps the
  // trail's open fold and step bodies open.
  assert.match(source, /const expansionId = firstIndex >= 0\s*\n\s*\? `\$\{props\.session\?\.id \?\? "session"\}:\$\{firstIndex\}`\s*\n\s*: `\$\{props\.session\?\.id \?\? "session"\}:\$\{row\.id\}`;/u);
  assert.doesNotMatch(source, /:reasoning/u);
  assert.match(source, /<div class="chat-group tool chat-group--activity chat-group--with-footer" data-chat-row-key=\$\{row\.id\}>/u);
  assert.match(source, /renderReasoningSummary\(summary, \{/u);
  assert.match(source, /onToggle: \(key, open\) => props\.onActivityExpanded\(key, open\)/u);
  assert.doesNotMatch(source, /activityGroupClosedKey|renderToolCallGroup|renderActivityTrailItems|scrollTrailToEnd/u);
  assert.doesNotMatch(source, /\?open=\$\{props\.streaming/u);
  // The trail is one WAI-ARIA disclosure: its plain button carries the live working line or the settled sentence and
  // nothing hangs under it while it stays closed; its opened body opens with the proved chips row above the Steps
  // list that opens each step's own body.
  assert.match(card, /<div class="chat-activity-group chat-activity-trail" data-testid="activity-trail-group"/u);
  assert.match(card, /<button type="button" class="chat-inline-disclosure chat-activity-group__summary chat-activity-trail__head /u);
  assert.match(card, /data-testid="activity-trail"\s*\n\s*aria-expanded=\$\{String\(open\)\} aria-controls=\$\{panelId\} @click=\$\{\(\) => options\.onToggle\(foldKey, !open\)\}/u);
  assert.match(card, /\$\{chips\.length\s*\n\s*\? html`<div class="chat-activity-trail__chips" data-testid="activity-trail-chips">\$\{chips\}<\/div>`\s*\n\s*: nothing\}/u,
    "the chip row opens the opened body, never the disclosure button, so no click inside it toggles the fold");
  assert.doesNotMatch(card, /<details|<summary/u, "no nested interactive summary owns the trail");
  // Opening the fold reveals the attributed Models list — each model's header row above its directly visible mini step
  // bar and facts — right above the capped Steps region, all inside the trail's own body.
  assert.match(card, /\$\{open && \(chips\.length \|\| hasModels \|\| hasSteps\)\s*\n\s*\? html`<div class="chat-activity-group__body" id=\$\{panelId\}>/u);
  assert.match(card, /\$\{hasModels\s*\n\s*\? html`<ul class="chat-reasoning-summary__models" aria-label="Models">/u);
  assert.match(card, /<div class="chat-reasoning-summary__model">[\s\S]*?chat-reasoning-summary__effort[\s\S]*?model\.running \? model\.roleVerb : model\.roleDone/u,
    "a model row reads its role verb while live and its past-tense word once settled");
  assert.match(card, /<div class="chat-reasoning-summary__mini-bar" role="img" aria-label=\$\{`\$\{model\.name\} steps`\}>/u);
  assert.match(card, /<p class="chat-reasoning-summary__model-facts">\$\{facts\.map\(\(fact\) => html`<span>\$\{fact\}<\/span>`\)\}<\/p>/u);
  assert.match(card, /\$\{hasSteps\s*\n\s*\? html`<div class="chat-reasoning-summary__steps" role="group" aria-label="Steps" tabindex="0" \$\{ref\(scrollStepsToEnd\)\}>/u);
  assert.ok(card.indexOf('aria-label="Models"') < card.indexOf('aria-label="Steps"'),
    "the Models list sits above the Steps region inside the opened body");
  assert.doesNotMatch(card, /reasoningModelKey|data-rs-highlight/u,
    "the model row carries no nested toggle and no highlight tokens");
  assert.match(card, /renderReferenceChips\(summary\.sources, CHIP_LIMIT\)/u, "the trail draws its chips straight from the summary's proved sources");
  assert.doesNotMatch(card, /reasoningMarkPixels|BAR_SEGMENT_LIMIT|No sources/u, "no kind bar, kinds grid or empty sources footer");
  assert.ok(styles.includes(".chat-activity-trail {"), "the chat sheet imports the trail's stylesheet");
  // One capped scroll region opens at its newest work and keeps its own scroll chaining.
  assert.match(cardStyles, /\.chat-reasoning-summary__steps \{[^}]*max-height: min\(420px, 58vh\);[^}]*overflow-y: auto;[^}]*overscroll-behavior: contain;/su);
  assert.match(cardStyles, /\.chat-reasoning-summary__steps:focus-visible \{[^}]*outline: 2px solid var\(--accent\);/su);
  assert.doesNotMatch(cardStyles, /backdrop-filter/u, "no blurred layer sits behind the trail");
  assert.doesNotMatch(card, /\btitle=/u, "the trail uses HUI tooltips, never native titles");
  // The disclosure is a plain button with its own focus ring, and its chevron turns off the trail's own open mark.
  assert.match(cardStyles, /button\.chat-activity-trail__head \{[^}]*border: 0;[^}]*background: transparent;[^}]*color: inherit;[^}]*font: inherit;[^}]*text-align: left;[^}]*width: 100%;/su);
  assert.match(cardStyles, /button\.chat-activity-trail__head:focus-visible \{[^}]*outline: 2px solid var\(--accent\);[^}]*outline-offset: 2px;/su);
  assert.match(cardStyles, /\.chat-activity-trail:not\(\[data-open\]\) \.chat-activity-group__icon \{ transform: rotate\(-90deg\); \}/u);
  // A phone's line drops the repeated kind counts instead of scrolling sideways, and the failed pill never merges into
  // the clock it sits beside.
  assert.match(cardStyles, /@container chat-activity-trail \(max-width: 430px\) \{\s*\.chat-activity-trail__counts \{ display: none; \}/su);
  assert.match(cardStyles, /\.chat-activity-trail__failed \{[^}]*border-radius: var\(--radius-full\);[^}]*font-weight: 600;/su);
  // The model row is borderless chrome-free text aligned with the step rows below it, with its proportional colored
  // mini step bar and facts line.
  const modelItemRule = cardStyles.match(/\.chat-reasoning-summary__model-item \{([^}]*)\}/su)?.[1] ?? "";
  assert.notStrictEqual(modelItemRule, "", "the model row has its own rule");
  assert.match(modelItemRule, /min-width: 0;[^}]*padding: 4px 6px;/su,
    "the model row lines up with the step rows' inline padding");
  assert.doesNotMatch(modelItemRule, /border|background|border-radius/u,
    "the model row draws no card border, radius or background box");
  assert.match(cardStyles, /\.chat-reasoning-summary__mini-bar \{[^}]*display: flex;[^}]*gap: 2px;[^}]*height: 5px;[^}]*border-radius: var\(--radius-full\);/su);
  assert.match(cardStyles, /\.chat-reasoning-summary__mini-segment \{[^}]*flex: var\(--rs-grow, 1\) 1 0;[^}]*min-width: 4px;[^}]*background: var\(--rs-kind-color, var\(--muted\)\);/su);
  assert.match(cardStyles, /@container chat-activity-trail \(max-width: 340px\) \{\s*\.chat-reasoning-summary__role \{ display: none; \}/su);
  assert.match(cardStyles, /@media \(prefers-reduced-motion: reduce\)/u);
  assert.match(cardStyles, /@media \(pointer: coarse\)/u);
  // The trail's label carries the activity group's own specificity, so the pinned tool-card sheet's
  // `.chat-group--activity .chat-activity-group__label { color: inherit; }` cannot swallow its ink or its shimmer.
  assert.match(cardStyles, /\.chat-group--activity \.chat-activity-trail__label \{/u);
  assert.match(cardStyles, /@media \(prefers-reduced-motion: no-preference\) \{\s*\.chat-group--activity \.chat-activity-trail__label--live,\s*\.chat-reasoning-summary__role--live \{/su);
  const liveMotionBlock = cardStyles.slice(cardStyles.indexOf("@media (prefers-reduced-motion: no-preference)"));
  assert.match(liveMotionBlock, /\.chat-reasoning-summary__role--live \{/u, "a live model's role word carries the trail's shimmer");
  const reducedMotionBlock = cardStyles.slice(cardStyles.indexOf("@media (prefers-reduced-motion: reduce)"));
  assert.match(reducedMotionBlock, /\.chat-group--activity \.chat-activity-trail__label--live,\s*\.chat-reasoning-summary__role--live \{/u,
    "reduced motion turns the live label and the live model's role word shimmer off");
});

test("a settled trail reads what the stretch did with its measured clock, names failed calls and shows no invented clock", async () => {
  const call = (id: string, name: string, extra: Record<string, unknown> = {}) =>
    ({ kind: "tool", id, name, status: "succeeded", metrics: { durationMs: 1_000 }, ...extra });
  const measured = await renderWorkerSession("idle", { transcript: [
    { kind: "message", id: "u", role: "user", text: "go" },
    { kind: "thinking", id: "th", text: "plan", metrics: { durationMs: 2_000 } },
    call("r1", "read", { args: { path: "a.ts" }, metrics: { durationMs: 3_800 } }),
    call("b1", "bash", { args: { command: "npm test" }, metrics: { durationMs: 1_200 } }),
    { kind: "message", id: "a", role: "assistant", text: "Done" },
  ] });
  assert.match(measured, /chat-activity-trail__label>Worked for 7\.0s · 1 read, 1 run, 1 thought<\/span>/u);
  assert.match(measured, /data-testid="activity-trail-group"/u);
  assert.match(measured, /data-testid="activity-trail"/u);
  assert.match(measured, /role="status" aria-live="polite">Worked for 7\.0s, 1 read, 1 run, 1 thought, 3 steps<\/span>/u);
  assert.doesNotMatch(measured, /chat-reasoning-summary__step-toggle/u, "the closed trail draws no step rows");
  assert.equal(measured.split('data-testid="activity-trail-group"').length - 1, 1, "one trail element marks each stretch");

  // A failure is named on the summary line itself, never only inside the steps.
  const failed = await renderWorkerSession("idle", { transcript: [
    { kind: "message", id: "u", role: "user", text: "go" },
    call("f1", "read", { failed: true }),
  ] });
  assert.match(failed, /class="chat-activity-trail__failed"><span class="chat-activity-trail__failed-mark" aria-hidden="true">[\s\S]*?<\/span>failed<\/span>/u);
  const twoFailed = await renderWorkerSession("idle", { transcript: [
    { kind: "message", id: "u", role: "user", text: "go" },
    call("f1", "read", { failed: true }),
    call("f2", "edit", { status: "failed" }),
  ] });
  assert.match(twoFailed, /<\/span>2 failed<\/span>/u);

  // Nothing measured is no clock at all: the trail counts the tools it used and draws no clock.
  const unmeasured = await renderWorkerSession("idle", { transcript: [
    { kind: "message", id: "u", role: "user", text: "go" },
    { kind: "tool", id: "t1", name: "read", status: "succeeded", args: { path: "a.ts" } },
  ] });
  assert.match(unmeasured, /chat-activity-trail__label>Used 1 tool · 1 read<\/span>/u);
  assert.doesNotMatch(unmeasured, /chat-activity-trail__total/u);
  const reasoning = await renderWorkerSession("idle", { transcript: [
    { kind: "message", id: "u", role: "user", text: "go" },
    { kind: "thinking", id: "th", text: "plan" },
  ] });
  assert.match(reasoning, /chat-activity-trail__label>Reasoning<\/span>/u);
  assert.doesNotMatch(reasoning, /chat-activity-trail__failed/u, "a stretch that failed nothing draws no failed pill");
});

test("the live trail carries the working status on its own line, naming the call it is on", async () => {
  const html = await renderWorkerSession("running", { streaming: true, turnStartedAt: Date.now() - 5_000, transcript: [
    { kind: "message", id: "u", role: "user", text: "go" },
    { kind: "thinking", id: "th1", text: "plan", metrics: { timestamp: 1_000, completedAt: 2_000 } },
    { kind: "tool", id: "t1", name: "bash", status: "succeeded", metrics: { timestamp: 1_000, completedAt: 13_000 } },
    { kind: "message", id: "a1", role: "assistant", text: "Halfway there." },
    { kind: "tool", id: "t2", name: "bash", status: "running", args: { command: "sleep 5" } },
  ] });
  assert.equal(html.split('data-testid="activity-trail-group"').length - 1, 2, "one trail per stretch, never one for both");
  assert.equal(html.split("chat-activity-trail__head--live").length - 1, 1, "only the newest stretch is live");
  assert.match(html, /chat-activity-trail__label>Worked for 13s · 1 run, 1 thought<\/span>/u,
    "the settled stretch reads what it measured, never the wall clock");
  assert.match(html, /chat-activity-trail__head chat-activity-trail__head--live/u);
  assert.match(html, /chat-activity-trail__working" role="status" aria-live="polite" aria-label=Agent activity: Running command…><hui-working-label \.label=Running command…><\/hui-working-label><\/span>/u);
  assert.match(html, /chat-activity-trail__detail"><span class="chat-activity-trail__sep" aria-hidden="true">·<\/span>Running sleep 5<\/span>/u);
  assert.match(html, /chat-activity-trail__total"><span class="chat-activity-trail__sep" aria-hidden="true">·<\/span>5\.\ds<\/span>/u,
    "the live line counts from the turn's own start");
  // One breathing mark and one working label on the whole screen: the status the chat used to draw on a row of its
  // own is now on the trail's line, so no second working row repeats it.
  assert.equal(html.split('class="chat-working-indicator__mark"').length - 1, 1, "the breathing mark is drawn once");
  assert.equal(html.split("<hui-working-label ").length - 1, 1, "the rolling working label is drawn once");
  assert.doesNotMatch(html, /chat-group--working/u, "no second working row repeats the status the trail already says");

  // Reasoning alone live says what it is doing and keeps the clock it measured.
  const thinkingLive = await renderWorkerSession("running", { streaming: true, transcript: [
    { kind: "message", id: "u", role: "user", text: "go" },
    { kind: "thinking", id: "th", text: "plan", metrics: { timestamp: Date.now() - 4_000 } },
  ] });
  assert.match(thinkingLive, /aria-label=Agent activity: Thinking…><hui-working-label \.label=Thinking…>/u);
  assert.match(thinkingLive, /chat-activity-trail__total"><span class="chat-activity-trail__sep" aria-hidden="true">·<\/span>\d\.\ds<\/span>/u);
  assert.doesNotMatch(thinkingLive, /chat-activity-trail__detail/u, "nothing but the working status is on that line");
  assert.doesNotMatch(thinkingLive, /chat-group--working/u);

  // The phrase beside the working status is the newest running call's; a call that already settled does not speak.
  const newest = await renderWorkerSession("running", { streaming: true, transcript: [
    { kind: "message", id: "u", role: "user", text: "go" },
    { kind: "tool", id: "t1", name: "read", status: "succeeded", args: { path: "a.ts" }, metrics: { timestamp: Date.now() - 5_000, completedAt: Date.now() - 3_000 } },
    { kind: "tool", id: "t2", name: "edit", status: "running", args: { path: "b.ts" } },
  ] });
  assert.match(newest, /aria-label=Agent activity: Editing files…>/u);
  assert.match(newest, /chat-activity-trail__detail"><span class="chat-activity-trail__sep" aria-hidden="true">·<\/span>Editing b\.ts<\/span>/u);

  // Parallel calls: a settled call after a still-running one never hides the call the turn is waiting on.
  const parallel = await renderWorkerSession("running", { streaming: true, transcript: [
    { kind: "message", id: "u", role: "user", text: "go" },
    { kind: "tool", id: "t1", name: "read", status: "running", args: { path: "a.ts" } },
    { kind: "tool", id: "t2", name: "bash", status: "succeeded", args: { command: "echo done" }, metrics: { timestamp: 1_000, completedAt: 2_000 } },
  ] });
  assert.match(parallel, /chat-activity-trail__detail"><span class="chat-activity-trail__sep" aria-hidden="true">·<\/span>Reading a\.ts<\/span>/u);

  // A later turn running never makes an earlier settled stretch count, and its writing phase keeps the indicator row:
  // no trail says the response is being written.
  const settledOnly = await renderWorkerSession("running", { streaming: true, turnStartedAt: Date.now() - 5_000, transcript: [
    { kind: "message", id: "u", role: "user", text: "go" },
    { kind: "tool", id: "t1", name: "read", status: "succeeded", args: { path: "a.ts" }, metrics: { timestamp: 1_000, completedAt: 4_000 } },
    { kind: "message", id: "a1", role: "assistant", text: "Reading done, working on the rest." },
  ] });
  assert.match(settledOnly, /chat-activity-trail__label>Worked for 3\.0s · 1 read<\/span>/u);
  assert.doesNotMatch(settledOnly, /chat-activity-trail__head--live/u, "a stretch whose messages follow it settled");
  assert.match(settledOnly, /class="chat-group assistant chat-group--working"/u, "writing keeps its own indicator row");
  assert.match(settledOnly, /hui-working-label \.label=Writing response…>/u);

  // A memory phase keeps the indicator too: nothing in the trail says the bot is summarizing its memory.
  const memory = { messages: 0, built: 1, pending: 2, viewBytes: 0, viewLines: 0, waiting: true, usage: { calls: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 } };
  const summarizing = await renderWorkerSession("running", {
    streaming: true,
    bot: { bot: { ...ADA, memory }, panelOpen: false, panelId: "panel", onTogglePanel: () => {} },
    transcript: [
      { kind: "message", id: "u", role: "user", text: "go" },
      { kind: "thinking", id: "th", text: "plan", metrics: { timestamp: Date.now() - 2_000 } },
    ],
  });
  assert.match(summarizing, /class="chat-group assistant chat-group--working"/u, "a memory phase keeps its own indicator row");
  assert.match(summarizing, /hui-working-label \.label=Summarizing memory… 1 of 3 summaries>/u);
  assert.match(summarizing, /chat-activity-trail__label--live>Thinking…<\/span>/u, "the trail still says what it is doing");

  // Before any activity row exists the indicator is the only line saying the turn is working.
  const starting = await renderWorkerSession("running", {
    streaming: true,
    transcript: [{ kind: "message", id: "u", role: "user", text: "go" }],
  });
  assert.match(starting, /class="chat-group assistant chat-group--working"/u);
  assert.match(starting, /hui-working-label \.label=Working…>/u);
});

test("the working indicator keeps its own row when the newest activity row is not drawn as a live trail", async () => {
  const media = { id: "12345678-1234-4123-8123-123456789abc", name: "notes.md", kind: "file", mimeType: "application/octet-stream", size: 7, url: "/__hui/media/12345678-1234-4123-8123-123456789abc/notes.md" };
  const cases: { name: string; item: Record<string, unknown> }[] = [
    { name: "presented media", item: { kind: "tool", id: "m1", name: "present_media", status: "succeeded", details: { media: [media] } } },
    { name: "a widget", item: { kind: "tool", id: "w1", name: "show_widget", status: "running", args: { title: "Widget", widget_code: "<div>x</div>" } } },
    {
      name: "a questionnaire summary",
      item: {
        kind: "tool", id: "q1", name: "ask_user_question", status: "succeeded",
        args: { questions: [{ header: "Auth", question: "Which?", options: [{ label: "OAuth", description: "" }] }] },
        details: { cancelled: true, answers: [] },
      },
    },
    { name: "a handoff", item: { kind: "tool", id: "h1", name: "message_bot", status: "succeeded", args: { to: "@grace", message: "hi" } } },
    { name: "a settled stretch", item: { kind: "tool", id: "t1", name: "read", status: "succeeded", args: { path: "a.ts" }, metrics: { completedAt: 5_000 } } },
  ];
  for (const { name, item } of cases) {
    const html = await renderWorkerSession("running", {
      streaming: true,
      transcript: [{ kind: "message", id: "u", role: "user", text: "go" }, item],
    });
    assert.match(html, /class="chat-working-indicator"/u, `${name}: the working indicator keeps its own row`);
    assert.doesNotMatch(html, /chat-activity-trail__head--live/u, `${name}: the newest row draws no live trail`);
  }

  // One helper decides both the per-row live flag and whether the newest row absorbed the working status.
  const source = readFileSync(new URL("./home.ts", import.meta.url), "utf8");
  assert.match(source, /function isLiveTrailRow\(row: ChatProjectionRow, isLast: boolean, streaming: boolean\): boolean/u);
  assert.equal(source.split("isLiveTrailRow(").length - 1, 3, "the per-row live flag and the last-row check share one helper");
});

test("the trail's fold opens the transcript's own reasoning and tool bodies in transcript order", async () => {
  const transcript = [
    { kind: "message", id: "u", role: "user", text: "go" },
    { kind: "thinking", id: "th", text: "Inspecting the fixture." },
    { kind: "tool", id: "t1", name: "read", status: "succeeded", args: { path: "/repo/fixture.txt" }, output: "a\nb\nc\n", metrics: { durationMs: 12_000 } },
    { kind: "tool", id: "t2", name: "bash", status: "succeeded", args: { command: "gh pr view 580" }, output: "https://github.com/DaniFdz/HUI/pull/580 session:8f14e45f-ceea-467a-9b1d-000000000001", metrics: { durationMs: 1_000 } },
    { kind: "tool", id: "t3", name: "bash", status: "running", args: { command: "echo later" }, metrics: { durationMs: 0 } },
    { kind: "message", id: "a", role: "assistant", text: "Done" },
  ];
  const closed = await renderWorkerSession("idle", { transcript });
  assert.doesNotMatch(closed, /chat-reasoning-summary__step-toggle/u, "a closed trail draws no step rows");
  assert.doesNotMatch(closed, /chat-reasoning-summary__step-body/u);
  assert.doesNotMatch(closed, /tool-call-group/u, "the old tool card group is gone from a closed stretch");
  // A closed trail draws no chip under its summary line: the references its calls proved wait inside the fold.
  assert.doesNotMatch(closed, /activity-trail-chips|tool-call-chip/u, "a closed trail is its one summary line");
  assert.doesNotMatch(closed, /No sources/u);

  const stepsOpen = await renderWorkerSession("idle", { transcript, expandedActivityIds: new Set(["s:1"]) });
  assert.equal(stepsOpen.split("tool-call-chip--").length - 1, 3, "three proved references open the opened fold");
  assert.match(stepsOpen, /<hui-file-ref data-path=\/repo\/fixture\.txt>\/repo\/fixture\.txt<\/hui-file-ref>/u);
  assert.match(stepsOpen, /href=https:\/\/github\.com\/DaniFdz\/HUI\/pull\/580 target="_blank" rel="noopener">PR #580<\/a>/u);
  assert.match(stepsOpen, /<hui-session-ref class="tool-call-chip tool-call-chip--session" data-query=8f14e45f-ceea-467a-9b1d-000000000001><\/hui-session-ref>/u);
  assert.ok(stepsOpen.indexOf("activity-trail-chips") < stepsOpen.indexOf('aria-label="Steps"'),
    "the chips row opens the body above the Steps region");
  assert.match(stepsOpen, /role="group" aria-label="Steps" tabindex="0"/u);
  const labels = [...stepsOpen.matchAll(/class="?chat-reasoning-summary__step-label"?>([^<]*)</gu)].map((match) => match[1]);
  assert.deepEqual(labels, ["Inspecting the fixture.", "Read fixture.txt", "Ran gh pr view 580", "Running echo later"], "every step is a row in transcript order");
  assert.match(stepsOpen, /class="?chat-reasoning-summary__step-time"?>12s<\/span>/u);
  assert.doesNotMatch(stepsOpen, /chat-tool-msg-body/u, "no step's body is drawn until its row opens");
  assert.doesNotMatch(stepsOpen, /class="chat-activity-message"/u, "the reasoning body waits for its row");

  const open = await renderWorkerSession("idle", {
    transcript,
    expandedActivityIds: new Set(["s:1", "s:1:step:0", "s:1:step:1"]),
  });
  assert.match(open, /class="chat-activity-message"><p>Inspecting the fixture\.<\/p>/u);
  assert.ok(open.indexOf("Inspecting the fixture.") < open.indexOf("Read fixture.txt"));
  assert.match(open, /class="chat-tool-msg-body"/u);
  assert.doesNotMatch(open, /hui-session-ref[^>]*>session:/u, "the chip writes its own words, never a Lit child expression");
});

test("an open trail and step body survive a live row id settling to its history id", async () => {
  const live = [
    { kind: "message", id: "u", role: "user", text: "go" },
    { kind: "thinking", id: "streaming-thinking", text: "Inspecting the fixture." },
    { kind: "tool", id: "t1", name: "read", status: "running", args: { path: "a.ts" } },
  ];
  const settled = [
    { kind: "message", id: "u", role: "user", text: "go" },
    { kind: "thinking", id: "history-1", text: "Inspecting the fixture.", metrics: { timestamp: 1_000, completedAt: 2_000 } },
    { kind: "tool", id: "history-2", name: "read", status: "succeeded", args: { path: "a.ts" }, output: "a\n", metrics: { timestamp: 2_000, completedAt: 3_000 } },
  ];
  // The page keeps the same open keys through the turn: what the reader opened while the row was live stays open once
  // the refreshed transcript renames its first item and the row id with it.
  const expandedActivityIds = new Set(["s:1", "s:1:step:0"]);
  const before = await renderWorkerSession("running", { streaming: true, transcript: live, expandedActivityIds });
  assert.match(before, /data-chat-row-key=streaming-thinking/u);
  assert.match(before, /role="group" aria-label="Steps" tabindex="0"/u);
  assert.match(before, /class="chat-activity-message"/u, "the reasoning body is open while the row is live");
  const after = await renderWorkerSession("idle", { transcript: settled, expandedActivityIds });
  assert.match(after, /data-chat-row-key=history-1/u, "the row's id changed at settle");
  assert.match(after, /role="group" aria-label="Steps" tabindex="0"/u, "the open Steps list stays open");
  assert.match(after, /class="chat-activity-message"><p>Inspecting the fixture\.<\/p>/u, "and the open step body with it");
});

test("a temp path earns no chip unless the conversation works there", async () => {
  const transcript = [
    { kind: "message", id: "u", role: "user", text: "go" },
    { kind: "tool", id: "t1", name: "read", status: "succeeded", args: { path: "/tmp/hui-fixture/scratch.log" }, output: "https://github.com/DaniFdz/HUI/pull/580\n" },
  ];
  const open = { expandedActivityIds: new Set(["s:1"]) };
  const closed = await renderWorkerSession("idle", { transcript });
  assert.doesNotMatch(closed, /tool-call-chip|hui-file-ref|pull\/580/u,
    "a closed trail draws none of the references its calls proved");
  const elsewhere = await renderWorkerSession("idle", { transcript, ...open });
  assert.doesNotMatch(elsewhere, /hui-file-ref/u, "a temp file the conversation does not work in earns no chip");
  assert.match(elsewhere, /href=https:\/\/github\.com\/DaniFdz\/HUI\/pull\/580/u, "the link the same call printed still does");
  // The session's own directory is what the rule reads, so one rooted in the temp tree keeps its file.
  const there = await renderWorkerSession("idle", { transcript, ...open, session: {
    id: "s", title: "Build", group: "", cwd: "/tmp/hui-fixture", displayCwd: "devbox:/tmp/hui-fixture", tool: "durable", status: "idle", worker: { id: "w", name: "devbox" },
  } });
  assert.match(there, /<hui-file-ref data-path=\/tmp\/hui-fixture\/scratch\.log>/u);
});

test("a closed trail draws no row, no reasoning body and no call body; each waits for its own open", async () => {
  const transcript = [
    { kind: "message", id: "u", role: "user", text: "go" },
    { kind: "thinking", id: "th", text: "Inspecting the fixture." },
    { kind: "tool", id: "t1", name: "bash", status: "succeeded", args: { command: "echo hi" }, output: "hi" },
  ];
  const closed = await renderWorkerSession("idle", { transcript });
  assert.doesNotMatch(closed, /chat-reasoning-summary__step-toggle/u);
  assert.doesNotMatch(closed, /chat-reasoning-summary__step-body/u);
  assert.doesNotMatch(closed, /chat-activity-message/u);
  assert.doesNotMatch(closed, /chat-tool-msg-body/u);
  assert.doesNotMatch(closed, /Inspecting the fixture\./u, "no reasoning text sits outside the steps");
  const stepsOpen = await renderWorkerSession("idle", { transcript, expandedActivityIds: new Set(["s:1"]) });
  assert.match(stepsOpen, /chat-reasoning-summary__step-label">Inspecting the fixture\.<\/span>/u);
  assert.match(stepsOpen, /chat-reasoning-summary__step-label">Ran echo hi<\/span>/u);
  assert.doesNotMatch(stepsOpen, /chat-activity-message/u, "the reasoning body waits for its row");
  assert.doesNotMatch(stepsOpen, /class="chat-tool-msg-body"/u, "the call's own body waits for its row");
  const rowOpen = await renderWorkerSession("idle", {
    transcript,
    expandedActivityIds: new Set(["s:1", "s:1:step:0", "s:1:step:1"]),
  });
  assert.match(rowOpen, /class="chat-activity-message"/u);
  assert.match(rowOpen, /class="chat-tool-msg-body"/u);
  assert.match(rowOpen, /chat-tool-term__out/u);
});

/** The value bound to one attribute of the trail's own root disclosure, reached through the transcript's templates. */
function trailBinding(view: unknown, attribute: string): unknown {
  if (Array.isArray(view)) {
    for (const item of view) {
      const found = trailBinding(item, attribute);
      if (found !== undefined) return found;
    }
    return undefined;
  }
  if (!view || typeof view !== "object") return undefined;
  if ("_$litDirective$" in view && "values" in view) {
    const values = (view as { values: unknown[] }).values;
    const [items, , draw] = values;
    if (Array.isArray(items) && typeof draw === "function") {
      return trailBinding(items.map((item, index) => (draw as (item: unknown, index: number) => unknown)(item, index)), attribute);
    }
    return trailBinding(values, attribute);
  }
  if (!("strings" in view) || !("values" in view)) return undefined;
  const { strings, values } = view as { strings: readonly string[]; values: unknown[] };
  if (strings.some((part) => part.includes('data-testid="activity-trail-group"'))) {
    const at = strings.findIndex((part) => part.endsWith(`${attribute}=`));
    return at >= 0 ? values[at] : undefined;
  }
  for (const value of values) {
    const found = trailBinding(value, attribute);
    if (found !== undefined) return found;
  }
  return undefined;
}

test("the trail's own fold is the one control that opens its steps, under the stretch's own key", async () => {
  const { renderHome } = await import("./home.ts");
  const cardSource = readFileSync(new URL("./chat/reasoning-summary.ts", import.meta.url), "utf8");
  const calls: [string, boolean][] = [];
  const view = renderHome(await workerSession("idle", {
    transcript: [
      { kind: "message", id: "u", role: "user", text: "go" },
      { kind: "tool", id: "t1", name: "bash", status: "succeeded", args: { command: "gh pr view 580" }, output: "https://github.com/DaniFdz/HUI/pull/580" },
    ],
    onActivityExpanded: (key: string, open: boolean) => calls.push([key, open]),
  }) as unknown as import("./home.ts").HomeProps);
  const toggle = trailBinding(view, "@click") as () => void;
  assert.equal(typeof toggle, "function", "the disclosure button binds its own toggle handler");
  assert.equal(typeof trailBinding(view, "@keydown"), "function", "and its own Escape handler");
  // The button reports the state the reader opened it to, under the stretch's own key.
  toggle();
  assert.deepEqual(calls, [["s:1", true]], "clicking the closed disclosure opens the fold under the stretch's own key");
  const openedView = renderHome(await workerSession("idle", {
    transcript: [
      { kind: "message", id: "u", role: "user", text: "go" },
      { kind: "tool", id: "t1", name: "bash", status: "succeeded", args: { command: "gh pr view 580" }, output: "https://github.com/DaniFdz/HUI/pull/580" },
    ],
    expandedActivityIds: new Set(["s:1"]),
    onActivityExpanded: (key: string, open: boolean) => calls.push([key, open]),
  }) as unknown as import("./home.ts").HomeProps);
  (trailBinding(openedView, "@click") as () => void)();
  assert.deepEqual(calls, [["s:1", true], ["s:1", false]], "clicking the open disclosure closes it again");
  // A proved reference is a chip that opens the opened body, never a second fold, a chip under the closed line or a
  // source list.
  assert.match(cardSource, /renderReferenceChips\(summary\.sources, CHIP_LIMIT\)/u);
  assert.match(cardSource, /\$\{chips\.length\s*\n\s*\? html`<div class="chat-activity-trail__chips" data-testid="activity-trail-chips">\$\{chips\}<\/div>`/u,
    "the chip row is drawn only inside the opened body as a clean sibling of the disclosure button");
  assert.doesNotMatch(cardSource, /chat-activity-trail__chips" data-testid="activity-trail-chips" @click=/u, "the chip row needs no click hack to keep its clicks off the button");
  const toolCard = readFileSync(new URL("./chat/tool-call-group.ts", import.meta.url), "utf8");
  assert.match(toolCard, /class="tool-call-chip tool-call-chip--file"/u);
  // The card's old hover highlight and arrow-key grids are gone with the grids they walked.
  assert.doesNotMatch(cardSource, /data-rs-highlight|reasoningMoveIndex|applyReasoningHighlight/u);
});

test("two activity rows that share a tool id open their steps independently", async () => {
  const transcript = [
    { kind: "message", id: "u1", role: "user", text: "one" },
    { kind: "tool", id: "x", name: "bash", status: "succeeded", args: { command: "echo one" }, output: "one" },
    { kind: "message", id: "a1", role: "assistant", text: "done one" },
    { kind: "message", id: "u2", role: "user", text: "two" },
    { kind: "tool", id: "x", name: "bash", status: "succeeded", args: { command: "echo two" }, output: "two" },
    { kind: "message", id: "a2", role: "assistant", text: "done two" },
  ];
  const firstOpen = await renderWorkerSession("idle", { transcript, expandedActivityIds: new Set(["s:1"]) });
  assert.equal(firstOpen.split('class="chat-reasoning-summary__step-toggle"').length - 1, 1, "only the first row's steps open");
  assert.match(firstOpen, /step-label"?>Ran echo one<\/span>/u);
  assert.doesNotMatch(firstOpen, /step-label"?>Ran echo two<\/span>/u);
  const secondOpen = await renderWorkerSession("idle", { transcript, expandedActivityIds: new Set(["s:4"]) });
  assert.equal(secondOpen.split('class="chat-reasoning-summary__step-toggle"').length - 1, 1, "only the second row's steps open");
  assert.match(secondOpen, /step-label"?>Ran echo two<\/span>/u);
  assert.doesNotMatch(secondOpen, /step-label"?>Ran echo one<\/span>/u);
  const bothOpen = await renderWorkerSession("idle", { transcript, expandedActivityIds: new Set(["s:1", "s:4"]) });
  assert.equal(bothOpen.split('class="chat-reasoning-summary__step-toggle"').length - 1, 2, "their keys differ, so both stay open independently");
});

test("thinking renders as plain intermediate text inside the steps, never with a reasoning label", () => {
  const source = readFileSync(new URL("./chat/reasoning-summary.ts", import.meta.url), "utf8");
  const body = source.slice(source.indexOf("function stepBody("), source.indexOf("function renderStepRow("));
  assert.match(body, /class="chat-activity-message">\$\{renderMarkdown\(item\.text\)\}/u);
  assert.match(body, /item\.kind === "error"/u);
  assert.match(body, /class="chat-run-error" role="alert"/u);
  assert.doesNotMatch(source, /_Reasoning:_/u);
  assert.doesNotMatch(source, /class="chat-thinking"/u);
  assert.doesNotMatch(readFileSync(new URL("./home.ts", import.meta.url), "utf8"), /_Reasoning:_|class="chat-thinking"/u);
});

test("the primary runtime working state is contextual and child activity remains explicit", () => {
  const source = readFileSync(new URL("./home.ts", import.meta.url), "utf8");
  const runStatus = readFileSync(new URL("./chat/run-status.ts", import.meta.url), "utf8");

  assert.match(source, /renderWorkingIndicator\(props\)/);
  assert.match(source, /<hui-working-label \.label=\$\{status\.label\}><\/hui-working-label>/u);
  assert.match(source, /role="status"/);
  assert.doesNotMatch(source, /hui-run-elapsed/);
  assert.match(source, /class="chat-subagents__row/);
  assert.doesNotMatch(source, /subagentClawIcon/);
  assert.match(runStatus, /\.onOpen=\$\{\(sessionId: string\) => props\.onSelectSubagent\(sessionId\)\}/u, "each helper card hands the child to the app's selector");
});

test("text inputs do not inherit the global focus halo", () => {
  const appStyles = readFileSync(new URL("../styles/app.css", import.meta.url), "utf8");
  const workspaceStyles = readStyles("../styles/openclaw-workspaces.css") + readStyles("../styles/openclaw-launch.css");

  assert.doesNotMatch(appStyles, /:where\(input, textarea, select\):focus-visible\s*\{[^}]*box-shadow:\s*var\(--focus-ring\)/s);
  assert.match(readStyles("../styles/openclaw-chat.css"), /\.agent-chat__composer-combobox > \.cm-editor\.cm-focused\s*\{\s*box-shadow: none;/);
  assert.match(readStyles("../styles/openclaw-reference/components.css"), /\.data-table-search input:focus-visible\s*\{\s*border-color: var\(--border-strong\);\s*box-shadow: var\(--focus-ring\);/);
  assert.doesNotMatch(workspaceStyles, /\.sessions-toolbar__search input:focus\s*\{/);
  assert.doesNotMatch(workspaceStyles, /\.settings-shell \.settings-sidebar__search-input:focus\s*\{[^}]*var\(--focus-ring\)/s);
});

test("recent chats on New Session reopen an existing session", () => {
  const source = readFileSync(new URL("./home.ts", import.meta.url), "utf8");

  assert.match(source, /class="agent-chat__recent new-session-page__recent-row"/);
  assert.match(source, /props\.onSelectSession\(session\)/);
  assert.match(readStyles("../styles/openclaw-chat.css"), /\.agent-chat__recent\s*\{[^}]*padding: 8px 12px;/s);
});

test("recent chats list top-level sessions only, never subagents", async () => {
  const at = "2026-10-20T00:00:00Z";
  const row = (id: string, parentId?: string) => ({ id, title: id, group: "", cwd: "/repo", tool: "durable", status: "idle", createdAt: at, updatedAt: at, ...(parentId ? { parentId } : {}) });
  const html = await renderWorkerSession("idle", { session: undefined, workers: [], directorySuggestions: [], launchModels: [], groups: [{ label: "", sessions: [row("Parent"), row("Helper", "Parent"), row("Grandchild", "Helper")] }] });
  assert.match(html, /aria-label=Open Parent/u);
  assert.doesNotMatch(html, /Open (Helper|Grandchild)/u);
});

test("session actions live in the sidebar instead of the chat header", () => {
  const homeSource = readFileSync(new URL("./home.ts", import.meta.url), "utf8");
  const shellSource = readFileSync(new URL("./shell.ts", import.meta.url), "utf8");

  assert.doesNotMatch(homeSource, /chat-pane__desktop-actions/);
  assert.doesNotMatch(homeSource, /chat-pane__mobile-actions/);
  assert.doesNotMatch(homeSource, /aria-label="Session actions"/);
  assert.match(shellSource, /<hui-menu-item value="rename"[\s\S]*?Rename/);
  assert.match(shellSource, /<hui-menu-item value="delete"[\s\S]*?Delete/);
  // New sessions start from each group's +; the sidebar header has no New session button.
  assert.match(shellSource, /aria-label=\$\{`New session in /);
});

test("the chat header offers no view or split controls, only the pane's close", () => {
  const source = readFileSync(new URL("./home.ts", import.meta.url), "utf8");
  const header = source.slice(source.indexOf("function renderHeader"), source.indexOf("const projections"));

  for (const removed of ["Open split view", "Split right", "Split down", "Pane actions", "Open terminal", "Open browser view"]) {
    assert.doesNotMatch(header, new RegExp(`aria-label="${removed}"`, "u"), `${removed} left the chat header`);
  }
  assert.doesNotMatch(header, /props\.onSplitPane|props\.onOpenTerminal|props\.onOpenBrowser|props\.terminalOpening/u);
  assert.doesNotMatch(header, /icons\.(columns2|panelBottomOpen|squareTerminal)/u);
  assert.match(header, /aria-label="Close session pane"/);
  assert.match(header, /@click=\$\{props\.onClosePane\}/);
});

test("session rename mirrors the Control UI single title field without a group editor", () => {
  const source = readFileSync(new URL("./home.ts", import.meta.url), "utf8");
  const editor = source.slice(source.indexOf("function renderSessionEditor"), source.indexOf("function renderDeleteConfirmation"));
  assert.match(editor, /class="chat-pane__session-title-input"/);
  assert.match(editor, /event\.key === "Enter"/);
  assert.match(editor, /event\.key === "Escape"/);
  assert.match(editor, /@blur=/);
  assert.doesNotMatch(editor, /name="group"|<button|<form/);
  assert.match(source, /onRename: \(title: string\) => void;/);
});

test("composer notices render above the queue and the composer", () => {
  const source = readFileSync(new URL("./home.ts", import.meta.url), "utf8");
  const order = ["${renderRunError(", "agent-chat__interrupted-recovery\" role", "${renderQueue(", "<form class=\"agent-chat__input"]
    .map((marker) => source.indexOf(marker));
  assert.ok(order.every((index, i) => index > 0 && (i === 0 || index > order[i - 1]!)), String(order));
});

/** A Lit template's markup, with bound values written out. */
function markup(value: unknown): string {
  if (Array.isArray(value)) return value.map(markup).join("");
  if (value && typeof value === "object" && "strings" in value && "values" in value) {
    const template = value as { strings: readonly string[]; values: unknown[] };
    return template.strings.map((part, i) => part + markup(template.values[i])).join("");
  }
  // A directive's arguments, such as the HTML `unsafeHTML` renders, or each item `repeat` renders.
  if (value && typeof value === "object" && "_$litDirective$" in value && "values" in value) {
    const values = (value as { values: unknown[] }).values;
    const [items, , template] = values;
    if (Array.isArray(items) && typeof template === "function") return markup(items.map((item, index) => (template as (item: unknown, index: number) => unknown)(item, index)));
    return markup(values);
  }
  return ["string", "number", "boolean"].includes(typeof value) ? String(value) : "";
}

/** An open worker session's props; handlers are inert and unlisted props absent. */
async function workerSession(status: string, overrides: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  const props: Record<string, unknown> = {
    session: { id: "s", title: "Build", group: "", cwd: "/repo", displayCwd: "devbox:/repo", tool: "durable", status, worker: { id: "w", name: "devbox" } },
    transcript: [{ kind: "message", role: "user", text: "long task" }], subagents: [], draft: "keep this draft", attachments: [],
    connection: "live", connectionNote: "", queue: { steering: [], followUp: [] }, models: [], expandedActivityIds: new Set(),
    childSessions: [], runStatusPanelOpen: false,
    goalPanel: { editing: false, error: "" },
    progressRefresh: { pending: false, error: undefined }, onRecomputeProgress: () => {},
    chatPreferences: { sendShortcut: "enter", githubEmbeds: false, datadogEmbeds: false, toolMarks: {}, toolIcons: {} },
    commandMenu: { open: false, commands: [], activeIndex: 0, paths: [] }, localPathMenu: { open: false, paths: [], activeIndex: 0 },
    findSession: (id: string) => ((overrides["groups"] ?? []) as { sessions: { id: string }[] }[]).flatMap((group) => group.sessions).find((session) => session.id === id),
    ...overrides,
  };
  return new Proxy(props, { get: (target, key) => key in target ? target[key as string] : typeof key === "string" && key.startsWith("on") ? () => {} : undefined });
}

/** An open worker session's markup; handlers are inert and unlisted props absent. */
async function renderWorkerSession(status: string, overrides: Record<string, unknown> = {}): Promise<string> {
  const { renderHome } = await import("./home.ts");
  return markup(renderHome(await workerSession(status, overrides) as unknown as import("./home.ts").HomeProps)).replace(/\s+/gu, " ");
}

/** The handler bound to `@click` on the innermost rendered template whose own markup holds `marker`. */
function clickHandler(value: unknown, marker: string): ((event: MouseEvent) => void) | undefined {
  if (Array.isArray(value)) return value.map((item) => clickHandler(item, marker)).find(Boolean);
  if (!value || typeof value !== "object") return undefined;
  // A directive's arguments, such as the rows a transcript `repeat` renders: the markup it draws is searched too.
  if ("_$litDirective$" in value && "values" in value) {
    const values = (value as { values: unknown[] }).values;
    const [items, , template] = values;
    if (Array.isArray(items) && typeof template === "function") {
      return clickHandler(items.map((item, index) => (template as (item: unknown, index: number) => unknown)(item, index)), marker);
    }
    return clickHandler(values, marker);
  }
  if (!("strings" in value) || !("values" in value)) return undefined;
  const { strings, values } = value as { strings: readonly string[]; values: unknown[] };
  const child = values.map((item) => clickHandler(item, marker)).find(Boolean);
  if (child) return child;
  if (!strings.join("").includes(marker)) return undefined;
  const at = strings.findIndex((part) => part.endsWith("@click="));
  return at >= 0 ? values[at] as (event: MouseEvent) => void : undefined;
}

/** The handler bound to `@submit` in the first rendered template whose own markup holds `marker`. */
function submitHandler(value: unknown, marker: string): ((event: unknown) => void) | undefined {
  if (Array.isArray(value)) return value.map((item) => submitHandler(item, marker)).find(Boolean);
  if (!value || typeof value !== "object" || !("strings" in value) || !("values" in value)) return undefined;
  const { strings, values } = value as { strings: readonly string[]; values: unknown[] };
  if (strings.join("").includes(marker)) {
    const at = strings.findIndex((part) => part.endsWith("@submit="));
    if (at >= 0) return values[at] as (event: unknown) => void;
  }
  return values.map((item) => submitHandler(item, marker)).find(Boolean);
}

/** The New Session form's submit handler, rendered with the picks a launch reads when it starts. */
async function launchSubmit(overrides: Record<string, unknown> = {}): Promise<(event: unknown) => void> {
  const { renderNewSession } = await import("./home.ts");
  const props: Record<string, unknown> = {
    groups: [], draft: "", launching: false, attachments: [], directorySuggestions: [], launchWorkers: [], launchModels: [],
    chatPreferences: { sendShortcut: "enter" }, commandMenu: { open: false, commands: [], activeIndex: 0, paths: [] },
    localPathMenu: { open: false, paths: [], activeIndex: 0 },
    ...overrides,
  };
  const inert = new Proxy(props, { get: (target, key) => key in target ? target[key as string] : typeof key === "string" && key.startsWith("on") ? () => {} : undefined });
  const handler = submitHandler(renderNewSession(inert as unknown as import("./home.ts").HomeProps), 'class="launch new-session-page__draft"');
  assert.equal(typeof handler, "function", "the launch form binds a submit handler");
  return handler!;
}

test("a submit while the folder is being inspected still hands the launch to the app", async () => {
  // The folder's checkout is inspected as it is typed, and Start session stays enabled meanwhile. Dropping the submit
  // in that window lost the session the user asked for; the form hands the launch over and the app waits for the answer.
  const launches: { intent: unknown; form: unknown }[] = [];
  const submit = await launchSubmit({
    draft: "/",
    gitCheckoutLoading: true,
    onLaunch: (intent: unknown, form: unknown) => launches.push({ intent, form }),
  });
  class Field { value: string; constructor(value: string) { this.value = value; } }
  class Submit { value: string; constructor(value: string) { this.value = value; } }
  const fields: Record<string, Field> = { cwd: new Field(" /repo "), prompt: new Field(" / "), group: new Field(" ") };
  class Form { elements = { namedItem: (name: string) => fields[name] ?? null }; }
  vi.stubGlobal("HTMLFormElement", Form);
  vi.stubGlobal("HTMLInputElement", Field);
  vi.stubGlobal("HTMLTextAreaElement", Field);
  vi.stubGlobal("HTMLButtonElement", Submit);
  const form = new Form();
  let prevented = false;
  submit({ preventDefault: () => { prevented = true; }, currentTarget: form, submitter: new Submit("commands") });
  assert.equal(prevented, true, "the form's own submission is always cancelled");
  assert.deepEqual(launches, [{ intent: { cwd: "/repo", commandDraft: "/" }, form }]);
});

const OPUS = { provider: "gw", id: "anthropic/claude-opus-5-5", name: "Opus", thinkingLevels: ["low", "medium", "high", "xhigh", "max"], fast: true };
/** The chip's own words: the model it names and the level it runs at, in one accessible name. */
const chipLabel = (model: string, level: string, extra = "") => `aria-label=Model: ${model} · Thinking: ${level}${extra}`;

test("the chat's model chip reads the level its session runs at, and offers the model's own levels", async () => {
  const html = await renderWorkerSession("idle", { models: [OPUS], currentModel: OPUS, thinking: "max", fast: true });
  assert.match(html, new RegExp(chipLabel("Opus", "Maximum", ", fast"), "u"));
  assert.match(html, /class="chat-pane__model-effort-word">Maximum</u, "the chip reads the level beside its gauge");
  assert.match(html, /class="chat-controls__effort-gauge [^"]*" style=--effort-fill: 1 data-effort-boost=max/u, "the gauge fills to the level");
  assert.match(html, /class="chat-controls__effort-fast-badge"/u, "and carries the bolt fast mode adds");
  assert.equal(html.split('class="chat-controls__reasoning-dot"').length - 1, 5);
  assert.match(html, /max=4 step="1" largeStep=1 \.value=4/u);
  assert.match(html, /aria-checked=false[^>]*>Standard<\/button>.*aria-checked=true[^>]*>Fast<\/button>/u);

  // A level the model lacks shows what PI sends instead; no Speed while the runtime cannot change it.
  const older = { ...OPUS, thinkingLevels: ["off", "minimal", "low", "medium", "high"] };
  const clamped = await renderWorkerSession("idle", { models: [older], currentModel: older, thinking: "max" });
  assert.match(clamped, new RegExp(chipLabel("Opus", "High"), "u"));
  // Ultra is a mode above the levels, not where a higher saved level fits: the model's highest level is.
  const durableAged = await renderWorkerSession("idle", { models: [older], currentModel: { ...older, thinkingLevels: [...older.thinkingLevels, "ultra"] }, thinking: "xhigh" });
  assert.match(durableAged, new RegExp(chipLabel("Opus", "High"), "u"));
  assert.doesNotMatch(clamped, /chat-controls__speed-panel/u);
  assert.doesNotMatch(await renderWorkerSession("idle", { models: [{ ...OPUS, fast: undefined }], currentModel: { ...OPUS, fast: undefined }, thinking: "high", fast: false }), /chat-controls__speed-panel/u);
});

test("Autonomy sits under Speed with Off or Autonomous, names the mode on the chip, and needs a session that carries it", async () => {
  const on = await renderWorkerSession("idle", { models: [OPUS], currentModel: OPUS, thinking: "high", fast: true, autonomousMode: "autonomous" });
  assert.match(on, new RegExp(chipLabel("Opus", "High", ", fast, autonomous"), "u"));
  assert.match(on, /aria-label="Speed".*<span class="chat-controls__effort-heading">Autonomy<\/span> <div class="chat-controls__speed-options" role="radiogroup" aria-label="Autonomy">/u);
  // The mode is on the panel as two choices, and the one the session runs in is the one checked.
  assert.match(on, /aria-checked=false[^>]*>Off<\/button>.*aria-checked=true[^>]*>Autonomous<\/button>/u);

  const off = await renderWorkerSession("idle", { models: [OPUS], currentModel: OPUS, thinking: "high", autonomousMode: "off" });
  assert.match(off, new RegExp(chipLabel("Opus", "High"), "u"));
  assert.match(off, /aria-checked=true[^>]*>Off<\/button>.*aria-checked=false[^>]*>Autonomous<\/button>/u);

  // A session that cannot carry the mode draws no Autonomy control at all.
  assert.doesNotMatch(await renderWorkerSession("idle", { models: [OPUS], currentModel: OPUS, thinking: "high" }), /Autonomy/u);
});

test("a running turn leaves the model, the effort and the speed switchable while Autonomy stays disabled", async () => {
  const live = { opening: false, models: [OPUS], currentModel: OPUS, thinking: "high", fast: true, autonomousMode: "off" as const };
  const chip = (html: string) => html.slice(html.indexOf('data-testid="chat-model-chip"'), html.indexOf('data-testid="chat-context-chip"'));
  const busy = chip(await renderWorkerSession("running", { ...live, streaming: true }));
  assert.match(busy, /role="option" aria-selected=true data-model-search=[^>]*\?disabled=false/u, "a model is switchable while the turn runs");
  assert.match(busy, /label="Thinking effort"[^>]*\?disabled=false/u, "so is the effort");
  assert.match(busy, /aria-label="Speed">[^<]*<button[^>]*\?disabled=false[^>]*>Standard<\/button><button[^>]*\?disabled=false/u, "and the speed");
  assert.match(busy, /aria-label="Autonomy">[^<]*<button[^>]*\?disabled=true/u, "while Autonomy waits for the turn to end");

  const idle = chip(await renderWorkerSession("idle", live));
  const idleAutonomy = idle.slice(idle.indexOf('aria-label="Autonomy"'));
  assert.doesNotMatch(idleAutonomy, /\?disabled=true/u, "and Autonomy is switchable again once the turn ends");
});

test("the context ring opens the last model request with its speed, TTFT, prefill, decode and cache apart", async () => {
  const metric = {
    at: 1, provider: "llama-local", model: "qwen", status: "ok" as const,
    inputTokens: 100, outputTokens: 20, cacheReadTokens: 300, cacheWriteTokens: 100,
    ttftMs: 1_200, generationMs: 900, durationMs: 2_100, tokensPerSecond: 22.2, promptTokensPerSecond: 83.3,
  };
  const html = await renderWorkerSession("idle", { modelMetric: metric });
  assert.match(html, /<div class="context-usage__section-label">Last model request<\/div>/u, "the request detail lives in the context popover");
  assert.match(html, /<dt>Speed<\/dt><dd>22\.2 tok\/s<\/dd>/u);
  assert.match(html, /<dt>TTFT<\/dt><dd>1\.20 s<\/dd>/u);
  assert.match(html, /<dt>Prefill<\/dt><dd>83\.3 tok\/s prompt \(est\.\)<\/dd>/u);
  assert.match(html, /<dt>Cache<\/dt><dd>60\.0% hit · 300 read · 100 written<\/dd>/u);
  assert.match(html, /<dt>Tokens<\/dt><dd>100 in \/ 20 out<\/dd>/u);
  assert.match(html, /<dt>Duration<\/dt><dd>2\.10 s<\/dd>/u);
  assert.match(html, /<dt>Status<\/dt><dd>OK<\/dd>/u);
  assert.match(html, /class="chat-metrics__note">Measured by HUI from request start to first token and completion\./u, "the prefill estimate says what it includes");
  assert.match(html, /class="context-usage__popover chat-composer__context-popover" popover="manual" aria-label="Context usage"/u);
  // The composer's bottom bar no longer carries a speed chip of its own: it holds attach, the ring, dictate and the action.
  assert.doesNotMatch(html, /chat-metrics__summary|chat-metrics__speed/u);
  const styles = readStyles("../styles/openclaw-chat.css") + readStyles("../styles/chat-metrics.css");
  assert.match(styles, /\.chat-composer__context-popover \{[^}]*max-height: min\(70dvh, var\(--auto-size-available-height/u, "the popover scrolls inside the viewport, so Compact now stays reachable");
  assert.match(styles, /\.chat-composer__context-popover \{[^}]*overflow-y: auto;/su);
  assert.doesNotMatch(await renderWorkerSession("idle"), /Last model request/u, "no request measured, no section");
  // A request HUI saw no first token of says only that it measured nothing: "—", never "— prompt (est.)".
  const unmeasured = await renderWorkerSession("idle", { modelMetric: { ...metric, ttftMs: undefined, promptTokensPerSecond: undefined } });
  assert.match(unmeasured, /<dt>Prefill<\/dt><dd>—<\/dd>/u);
});

test("a finished turn's metrics carry its decode speed and time to first token", async () => {
  const html = await renderWorkerSession("idle", {
    transcript: [{ kind: "message", role: "assistant", text: "Done.", metrics: { durationMs: 3_000, outputTokens: 20, ttftMs: 840, tokensPerSecond: 22.2 } }],
  });
  assert.match(html, /<summary>Completed in 3s · 20 output tokens · 22\.2 tok\/s · 0\.84s TTFT<\/summary>/u, "the summary line keeps its order and adds both readings");
  assert.match(html, /<dt>Decode speed<\/dt><dd>22\.2 tok\/s<\/dd>/u);
  assert.match(html, /<dt>Time to first token<\/dt><dd>0\.84s<\/dd>/u);
  // A row written before HUI timed the first token or the decode rate keeps exactly the rows it had.
  const older = await renderWorkerSession("idle", {
    transcript: [{ kind: "message", role: "assistant", text: "Done.", metrics: { durationMs: 3_000, outputTokens: 20 } }],
  });
  assert.doesNotMatch(older, /Decode speed|Time to first token/u);
  assert.match(older, /<summary>Completed in 3s · 20 output tokens<\/summary>/u);
});

test("Ultra is the stop above Maximum where the runtime offers it, and both glow", async () => {
  const opus = { ...OPUS, thinkingLevels: ["low", "medium", "high", "xhigh", "max", "ultra"] };
  const ultra = await renderWorkerSession("idle", { models: [opus], currentModel: opus, thinking: "ultra" });
  assert.match(ultra, /max=5 step="1" largeStep=1 .value=5 [^>]*data-effort-boost=ultra/u);
  assert.match(ultra, /class="chat-pane__model-effort-word">Ultra</u);
  assert.match(await renderWorkerSession("idle", { models: [opus], currentModel: opus, thinking: "max" }), /data-effort-boost=max/u);
  // A runtime without Ultra sends the model's highest level for it.
  const withoutUltra = { ...opus, thinkingLevels: opus.thinkingLevels.slice(0, -1) };
  const pi = await renderWorkerSession("idle", { models: [withoutUltra], currentModel: withoutUltra, thinking: "ultra" });
  assert.match(pi, /class="chat-pane__model-effort-word">Maximum</u);
});

const sendButton = (html: string) => html.match(/<button type="submit" class="chat-send-btn chat-send-btn--send" \?disabled=(\w+)/u)?.[1];

test("a worker session HUI is reconnecting to reads calm: one status under the composer, the draft kept and no failure", async () => {
  const html = await renderWorkerSession("reconnecting");
  assert.match(html, /durable on devbox · [^<]* · <span role="status" aria-label=Session status: Reconnecting to devbox…>Reconnecting to devbox…<\/span> </u);
  // The header's status label and text, then the one composer status: nowhere else.
  assert.equal(html.split("Reconnecting to devbox…").length, 4, "one status in the header, one under the composer");
  assert.match(html, /class="agent-chat__composer-underlaps" data-tone="warn"><div class="agent-chat__composer-status-band" role="status" data-testid="composer-status"> <span class="agent-chat__composer-status-icon" aria-hidden="true"><span class="session-run-spinner"><\/span><\/span> <span class="agent-chat__composer-status-text">Reconnecting to devbox…<\/span> <\/div><\/div>/u);
  assert.doesNotMatch(html, /transcript__note|draft preserved/u, "no second copy in the chat or under the composer");
  assert.doesNotMatch(html, /The runtime could not start|Retry session|chat-error|exited|no longer streaming|Stream stopped/u);
  assert.doesNotMatch(html, /reconnect-session/u, "HUI reconnects by itself; there is nothing to click");
  // The draft and the placeholder belong to the editor the host mounts; what the view still draws is the host itself,
  // and the send button is enabled only because props.draft holds the draft.
  assert.match(html, /class="agent-chat__composer-combobox" data-composer-editor/u);
  assert.equal(sendButton(html), "true", "sending waits for the worker");
});

test("a worker session HUI no longer retries says it is disconnected and offers Reconnect", async () => {
  const html = await renderWorkerSession("disconnected");
  assert.match(html, /· <span role="status" aria-label=Session status: Disconnected from devbox>Disconnected from devbox<\/span> </u);
  assert.match(html, /<span class="agent-chat__composer-status-text">Disconnected from devbox<\/span> <button type="button" class="btn btn--sm reconnect-session" @click=>Reconnect<\/button>/u);
  assert.doesNotMatch(html, /transcript__note|draft preserved|may still be running there/u);
  assert.doesNotMatch(html, /The runtime could not start|Retry session|chat-error|exited|no longer streaming|Stream stopped/u);
  assert.match(html, /class="agent-chat__composer-combobox" data-composer-editor/u);
  assert.equal(sendButton(html), "true");
});

test("a dropped stream says so once under the composer, and a stopped one keeps the runtime's own words", async () => {
  const reconnecting = await renderWorkerSession("idle", { session: { id: "s", title: "Build", group: "", cwd: "/repo", displayCwd: "devbox:/repo", tool: "durable", status: "idle" }, connection: "reconnecting" });
  assert.match(reconnecting, /<span class="agent-chat__composer-status-text">Reconnecting…<\/span>/u);
  assert.doesNotMatch(reconnecting, /transcript__note|draft preserved/u);
  const stopped = await renderWorkerSession("idle", { session: { id: "s", title: "Build", group: "", cwd: "/repo", displayCwd: "devbox:/repo", tool: "durable", status: "idle" }, connection: "stopped", connectionNote: "The runtime exited — this session is no longer streaming." });
  assert.match(stopped, /<span class="agent-chat__composer-status-text">The runtime exited — this session is no longer streaming\.<\/span>/u);
  assert.doesNotMatch(stopped, /session-run-spinner/u, "nothing is retrying, so nothing spins");
});

test("a saved offline copy keeps its transcript, spins and says when the live request retries", async () => {
  const saved = await renderWorkerSession("disconnected", { connection: "saved", connectionNote: "Reconnecting; your draft stays on this device.", savedCopy: { savedAt: "2026-10-01T10:00:00.000Z", truncated: true } });
  assert.match(saved, /<span class="agent-chat__composer-status-text">Reconnecting; your draft stays on this device\.<\/span>/u);
  assert.match(saved, /agent-chat__composer-status-icon[^>]*><span class="session-run-spinner">/u, "the cached copy says the live connection is still being sought");
  assert.doesNotMatch(saved, /reconnect-session/u, "there is no worker to reconnect");
  assert.match(saved, /<div class="chat-composer-neighbor-card chat-composer-neighbor-card--info chat-saved-copy-notice" role="status">/u, "the copy is a neighbor card above the composer, not text over the chat");
  assert.match(saved, /<strong>Saved conversation · [^<]+<\/strong>/u);
  assert.match(saved, /<span>Only recent messages are saved\.<\/span>/u, "the reading copy still says how much of it was kept");
  assert.match(saved, /<button type="button" class="btn btn--sm" @click=>Forget saved conversations<\/button>/u);
  assert.equal(saved.match(/Reconnecting; your draft stays on this device\./gu)?.length, 1, "the status lives once under the composer");
  assert.doesNotMatch(saved, /transcript__note--status/u, "nothing sits above the transcript");
  assert.match(saved, /<div class="chat-cached-tail" role="status" aria-label="The live conversation may have newer messages">/u, "a placeholder under the last saved row says more may follow");
  assert.ok(saved.indexOf("long task") < saved.indexOf("chat-cached-tail"), "the placeholder sits after the last cached row");
  const live = await renderWorkerSession("idle");
  assert.doesNotMatch(live, /chat-cached-tail/u, "a live conversation has no cached-tail placeholder");

});

test("watchers stay out of the thread while a session loads and return once it is live", async () => {
  const watchers = {
    watchers: [{ id: "w1", purpose: "Wait for CI", target: "", outcome: "", command: "sleep 60", logPath: "/tmp/w.log", state: "running", pid: 123, startedAt: new Date().toISOString(), lastLine: "waiting" }],
    pendingId: "", log: null, expanded: new Set<string>(), onToggle: () => {}, onStop: () => {}, onRestart: () => {}, onDismiss: () => {},
  };
  for (const [label, overrides] of [
    ["opening", { opening: true, transcript: [], watchers }],
    ["starting empty", { transcript: [], watchers }],
    ["starting with history", { watchers }],
  ] as const) {
    const html = await renderWorkerSession(label === "opening" ? "idle" : "starting", overrides as Record<string, unknown>);
    assert.doesNotMatch(html, /Background watchers|Wait for CI/u, `${label} keeps watchers out of the loading thread`);
  }
  const live = await renderWorkerSession("idle", { watchers });
  assert.match(live, /aria-label="Background watchers"/u);
  assert.match(live, /Wait for CI/u);
});

test("a long watcher list folds behind Watcher details", async () => {
  const at = new Date().toISOString();
  const watcher = (id: number) => ({ id: `w${id}`, purpose: `Watch ${id}`, target: "", outcome: "", command: "sleep 60", logPath: `/tmp/w${id}.log`, state: "running" as const, pid: 100 + id, startedAt: at, lastLine: "waiting" });
  const activity = (count: number) => ({ watchers: Array.from({ length: count }, (_, index) => watcher(index + 1)), pendingId: "", log: null, expanded: new Set<string>(), onToggle: () => {}, onStop: () => {}, onRestart: () => {}, onDismiss: () => {} });
  const many = await renderWorkerSession("idle", { watchers: activity(5) });
  assert.match(many, /class="chat-run-status__watchers-details"/u);
  assert.match(many, /Watcher details/u);
  assert.equal(many.match(/data-watcher-id=/gu)?.length, 5, "the rows are there behind the disclosure");
  const few = await renderWorkerSession("idle", { watchers: activity(2) });
  assert.doesNotMatch(few, /chat-run-status__watchers-details/u, "a few watchers stay open as rows");
});

test("a saved copy taken today says when, without repeating today's date", async () => {
  const savedAt = new Date().setHours(12, 0, 0, 0);
  const saved = await renderWorkerSession("disconnected", { connection: "saved", savedCopy: { savedAt, truncated: false } });
  const time = new Date(savedAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  assert.match(saved, new RegExp(`<strong>Saved conversation · ${time}</strong>`, "u"));
});

test("a reachable worker session shows neither notice, and a failed one keeps its error banner", async () => {
  const idle = await renderWorkerSession("idle", { onClosePane: undefined });
  assert.doesNotMatch(idle, /Reconnecting to|Disconnected from|reconnect-session/u);
  assert.equal(sendButton(idle), "false");
  // This plain durable chat's trailing corner carries the model chip and no action button: views and splits live in the
  // Work pane and the sidebar, and the context ring is the composer's. A bot chat (panel), a PI session (Continue) and
  // a split pane (Close) each add their own controls there, and none of the removed labels reach the page.
  const trailing = idle.slice(idle.indexOf('class="chat-pane__header-trailing"'), idle.indexOf("</header>"));
  assert.match(trailing, /data-testid="chat-model-chip"/u, "the header says which model it runs on");
  assert.doesNotMatch(trailing, /data-testid="chat-context-chip"/u, "the context ring is the composer's now");
  assert.equal(trailing.match(/<button/gu), null, "the header's corner holds no action button");
  for (const removed of ["Open terminal", "Open browser view", "Open split view", "Split right", "Split down", "Pane actions"]) {
    assert.doesNotMatch(idle, new RegExp(`aria-label="${removed}"`, "u"), `${removed} is gone from the chat`);
  }
  assert.match(await renderWorkerSession("error"), /The runtime could not start\./u);
});

test("a file alone is a prompt: the send button opens for it and the stop button stays out of its way", async () => {
  const file = { name: "notes.txt", kind: "file", mimeType: "text/plain", dataBase64: "" };
  const idleFile = await renderWorkerSession("idle", { draft: "", attachments: [file] });
  assert.equal(sendButton(idleFile), "false", "a file alone may be sent");
  // A file waiting to be sent is content worth sending, so a busy session offers Send rather than Stop.
  const streamingFile = await renderWorkerSession("running", { streaming: true, draft: "", attachments: [file] });
  assert.doesNotMatch(streamingFile, /chat-send-btn--stop/u);
  assert.equal(sendButton(streamingFile), "false");
  // Nothing typed and nothing attached: the idle composer stays disabled and the busy one offers Stop.
  const idleEmpty = await renderWorkerSession("idle", { draft: "", attachments: [] });
  assert.equal(sendButton(idleEmpty), "true");
  const streamingEmpty = await renderWorkerSession("running", { streaming: true, draft: "", attachments: [] });
  assert.match(streamingEmpty, /chat-send-btn--stop/u);
  assert.equal(sendButton(streamingEmpty), undefined, "the stop button replaces the busy session's Send");
});

test("the attachment rail draws one chip and one remove target per attached file", async () => {
  const files = [
    { kind: "file" as const, name: "notes.txt", mimeType: "text/plain", dataBase64: "" },
    { kind: "file" as const, name: "brief.pdf", mimeType: "application/pdf", dataBase64: "" },
  ];
  const html = await renderWorkerSession("idle", { draft: "", attachments: files });
  assert.match(html, /<ul class="chat-attachments-preview" aria-label="Attached files"/u, "the rail is the list of attached files");
  const rail = html.slice(html.indexOf('class="chat-attachments-preview"'));
  const list = rail.slice(0, rail.indexOf("</ul>"));
  assert.equal(list.match(/<li class="chat-attachment-thumb/gu)?.length, 2, "one chip per attachment");
  assert.equal(list.match(/class="chat-attachment-remove"/gu)?.length, 2, "one remove button per chip");
  for (const file of files) assert.match(list, new RegExp(`aria-label=Remove ${file.name.replace(".", "\\.")}`, "u"), "each chip names the file it removes");
  const names = [...list.matchAll(/class="chat-attachment-file__name">([^<]*)</gu)].map((match) => match[1]);
  assert.deepEqual(names, files.map((file) => file.name), "each chip shows its file's name");
});

test("the composer's bottom bar holds attach, the context ring, the microphone and one primary slot, and nothing else", async () => {
  const html = await renderWorkerSession("idle", { models: [OPUS], currentModel: OPUS, thinking: "high", dictation: dictationProps().props });
  const footer = html.slice(html.indexOf('class="agent-chat__composer-footer"'), html.indexOf("</form>"));
  assert.match(footer, /class="agent-chat__composer-lead agent-chat__composer-meta"> <details class="agent-chat__attach-picker/u, "attach leads the bar");
  assert.match(footer, /class="agent-chat__composer-actions">\s*<div class="agent-chat__composer-context" data-testid="chat-context-chip"/u, "the context ring opens the action row");
  assert.ok(footer.indexOf('data-testid="chat-context-chip"') < footer.indexOf('class="agent-chat__dictate"'), "the ring sits before the microphone");
  // The model and its effort stay in the header: the bar draws neither them nor a metrics chip of its own.
  assert.doesNotMatch(footer, /chat-controls__model-picker|chat-controls__effort|chat-metrics/u);
  assert.equal(footer.match(/data-testid="composer-primary-action"/gu)?.length, 1, "one primary slot");
  assert.equal(footer.match(/<button[^>]*class="chat-send-btn/gu)?.length, 1, "and exactly one action button in it");
  // The ring is the composer's: the header keeps the model chip and, once a run is afoot, the status pill after it.
  assert.doesNotMatch(headerOf(html), /data-testid="chat-context-chip"/u, "the ring left the header");
  const busy = headerOf(await renderWorkerSession("running", { streaming: true }));
  assert.ok(busy.indexOf('data-testid="chat-model-chip"') < busy.indexOf('data-testid="run-status-trigger"'), "the model chip leads the run status pill");
  assert.doesNotMatch(busy, /data-testid="chat-context-chip"/u);
});

test("the composer's one primary slot swaps Stop, Send and the conversation's live call", async () => {
  const live = { liveVoice: { state: "idle" as const, press: () => {} } };
  // Empty and idle with a call to place: the call takes the slot, and the disabled Send it replaced is not drawn beside it.
  const empty = await renderWorkerSession("idle", { draft: "", ...live });
  assert.match(empty, /data-testid="composer-primary-action" data-state=live> <span class="agent-chat__live-voice"/u);
  assert.match(empty, /data-testid="live-voice-button" data-state=idle aria-label=Start a live call/u);
  assert.doesNotMatch(empty, /chat-send-btn--send/u, "no disabled Send beside the call");
  assert.match((await renderWorkerSession("idle", { draft: "", liveVoice: { state: "live" as const, press: () => {} } })), /agent-chat__input-btn--live-on" data-testid="live-voice-button" data-state=live aria-label=Return to the live call/u);

  // Typing hands the slot to Send, which the call gives back when the draft is sent and the composer is empty again.
  const typed = await renderWorkerSession("idle", { draft: "keep this draft", ...live });
  assert.match(typed, /data-testid="composer-primary-action" data-state=send>/u);
  assert.match(typed, /class="chat-send-btn chat-send-btn--send" \?disabled=false/u);
  assert.doesNotMatch(typed, /live-voice-button/u, "one primary action at a time");
  // A file is a prompt of its own, so it takes the slot too.
  const file = await renderWorkerSession("idle", { draft: "", attachments: [{ name: "notes.txt", kind: "file", mimeType: "text/plain", dataBase64: "" }], ...live });
  assert.match(file, /data-testid="composer-primary-action" data-state=send>/u);
  assert.doesNotMatch(file, /live-voice-button/u);

  // A run with nothing drafted interrupts: Stop.
  const running = await renderWorkerSession("running", { draft: "", streaming: true, ...live });
  assert.match(running, /data-testid="composer-primary-action" data-state=stop>/u);
  assert.match(running, /chat-send-btn chat-send-btn--stop" \?disabled=false @click= aria-label="Stop"/u);
  assert.doesNotMatch(running, /live-voice-button/u);
  // A run that has something drafted steers it and offers the enqueue menu.
  const steering = await renderWorkerSession("running", { streaming: true, ...live });
  assert.match(steering, /data-testid="composer-primary-action" data-state=send>/u);
  assert.match(steering, /aria-label=Steer message; touch and hold to enqueue/u);
  assert.match(steering, /role="menu" aria-label="Send mode"> <button type="button" role="menuitem" @click=>Enqueue<\/button>/u);
  assert.doesNotMatch(steering, /chat-send-btn--stop/u);

  // A conversation that cannot be called keeps the disabled Send where the call would have been.
  const quiet = await renderWorkerSession("idle", { draft: "" });
  assert.match(quiet, /data-testid="composer-primary-action" data-state=idle>/u);
  assert.match(quiet, /class="chat-send-btn chat-send-btn--send" \?disabled=true/u);
  assert.doesNotMatch(quiet, /live-voice-button/u);
});

test("a conversation still downloading shows its skeleton, and one that failed to load offers a retry instead of an empty chat", async () => {
  const loading = await renderWorkerSession("idle", { transcript: [], opening: true });
  assert.match(loading, /<div class="chat-skeleton" role="status" aria-live="polite" data-testid="conversation-skeleton">/u);
  assert.match(loading, /<span>Loading the conversation…<\/span>/u);
  assert.match(loading, /class="skeleton skeleton-line/u);
  assert.doesNotMatch(loading, /Start a conversation|agent-chat__empty/u, "the skeleton keeps the conversation's column with no empty-state height");
  const retrying = await renderWorkerSession("idle", { transcript: [], opening: true, connectionNote: "HUI did not answer. Trying again in 10 seconds…" });
  assert.match(retrying, /<p class="chat-skeleton__note">HUI did not answer\. Trying again in 10 seconds…<\/p>/u, "a retried open says when it tries again");

  const failed = await renderWorkerSession("idle", { transcript: [], openError: "HUI did not answer within 5 s. Check the connection and try again." });
  assert.match(failed, /<div class="agent-chat__empty" role="alert"> <strong>Could not load this conversation<\/strong> <span>HUI did not answer within 5 s\. Check the connection and try again\.<\/span> <button type="button" class="btn btn--sm retry-session" @click=>Try again<\/button>/u);
  assert.doesNotMatch(failed, /Start a conversation|Send a message below/u, "a failed load never reads as an empty session");
});

test("a starting session shows its skeleton, and a resumed one keeps its transcript instead of a Starting pi line", async () => {
  const empty = await renderWorkerSession("starting", { transcript: [] });
  assert.match(empty, /<div class="chat-skeleton" role="status" aria-live="polite" data-testid="conversation-skeleton">/u);
  assert.match(empty, /<span>Preparing the session…<\/span>/u);
  assert.doesNotMatch(empty, /Starting pi/u);

  const resumed = await renderWorkerSession("starting");
  assert.match(resumed, /<div class="chat-starting" role="status"> <span class="hui-orbit" aria-hidden="true"><i><\/i><i><\/i><i><\/i><\/span> <span>Preparing the session…<\/span>/u);
  assert.match(resumed, /long task/u, "a resumed conversation keeps its history while the runtime starts");
  assert.doesNotMatch(resumed, /Starting pi|data-testid="conversation-skeleton"/u);
});

test("the Run status popover counts the latest batch of helpers and folds a batch that all succeeded", async () => {
  const startedAt = new Date(Date.now() - 60_000).toISOString();
  const endedAt = new Date(Date.now() - 10_000).toISOString();
  const task = (taskId: string, status: string, extra: Record<string, unknown> = {}) =>
    ({ taskId, sessionId: `s-${taskId}`, parentSessionId: "s", title: `Check ${taskId}`, status, startedAt, updatedAt: endedAt, ...extra });

  const active = await renderWorkerSession("idle", { subagents: [
    task("a", "running"), task("b", "starting"), task("c", "queued"), task("d", "failed", { endedAt, error: "Provider refused" }),
  ] });
  assert.match(active, /<span class="chat-run-status__section-title" id=[^>]*>Helpers<\/span> <span class="chat-run-status__meta">1 of 4<\/span>/u);
  assert.match(active, /<p class="chat-run-status__counts">2 running · 1 queued · 1 failed or stopped<\/p>/u);
  assert.equal(active.match(/class="chat-run-status__marker" data-state=/gu)?.length, 4);
  assert.match(active, /class="chat-run-status__monitors"/u);
  assert.equal(active.match(/<hui-subagent-monitor /gu)?.length, 4, "one Agent Monitor card per helper");
  assert.match(active, /<hui-subagent-monitor \.task= \.now=\d+ \.startFolded=true \.onOpen= >/u, "each card is handed its own helper, one clock and the app's selector, starting folded");
  assert.doesNotMatch(active, /class="chat-run-status__helper chat-run-status__helper--/u, "the old helper row is gone from the Helpers section");
  assert.doesNotMatch(active, /Child runs finished/u);

  const finished = await renderWorkerSession("idle", { streaming: true, subagents: [
    task("a", "completed", { endedAt }), task("b", "cancelled", { endedAt }),
  ] });
  assert.match(finished, /1 completed · 1 failed or stopped/u);
  assert.match(finished, /Child runs finished\. The parent is processing their results\./u);
  assert.equal(finished.match(/<hui-subagent-monitor /gu)?.length, 2);

  const many = await renderWorkerSession("idle", { subagents: Array.from({ length: 7 }, (_, index) => task(`m${index}`, "running")) });
  assert.match(many, /class="chat-run-status__children"/u);
  assert.match(many, /Child details/u);
  assert.equal(many.match(/<hui-subagent-monitor /gu)?.length, 7, "the cards are there behind the disclosure");
  assert.equal(many.match(/\.startFolded=true/gu)?.length, 7, "a batch over six starts each card folded");
  assert.doesNotMatch(active, /chat-run-status__children/u, "a small batch shows its cards directly");
  assert.equal(active.match(/\.startFolded=true/gu)?.length, 4, "a small batch starts every card folded too");

  const succeeded = await renderWorkerSession("idle", { subagents: [task("a", "completed", { endedAt }), task("b", "completed", { endedAt })] });
  assert.match(succeeded, /class="chat-run-status__success"/u);
  assert.match(succeeded, /<span class="chat-run-status__meta">2 completed<\/span>/u);
  assert.doesNotMatch(succeeded, /class="chat-run-status__marker"/u);
  assert.match(succeeded, /Child runs finished\. Check the conversation for the final response\./u);
  assert.equal(succeeded.match(/<hui-subagent-monitor /gu)?.length, 2, "a folded successful batch still holds its two cards");
  assert.equal(succeeded.match(/\.startFolded=true/gu)?.length, 2, "and its cards start folded when its disclosure opens");
});

test("messages HUI delivered from bots, sessions and routines show their sender on the left, never as yours", async () => {
  const grace = { id: "b-grace", handle: "grace", name: "Grace", avatar: { color: "#2fc49a" } };
  const fix = { id: "s-fix", title: "Implement retry fix", group: "", cwd: "/repo", tool: "durable", status: "idle" };
  const helper = { ...fix, id: "s-helper", title: "Context lane", parentId: "grace-chat" };
  const sessions = [fix, helper];
  const findSession = (id: string) => sessions.find((session) => session.id === id);
  const html = await renderWorkerSession("idle", { bots: [grace], groups: [{ name: "", sessions: [fix] }], findSession, transcript: [
    { kind: "message", id: "u", role: "user", text: "@grace babysit PR #7" },
    { kind: "tool", id: "m", name: "message_bot", status: "succeeded", args: { to: "@grace", message: "Babysit PR #7. Keep 3 retries." }, output: "Queued for @grace." },
    { kind: "message", id: "a", role: "assistant", text: "Handed to Grace." },
    { kind: "message", id: "g", role: "user", text: "[from @grace · hop 2] PR #7 review needs your decision." },
    { kind: "message", id: "x", role: "user", text: "[from @ghost] Still here." },
    { kind: "message", id: "s", role: "user", text: "[from agent: Implement retry fix · reply-to agent:s-fix] Please babysit PR #7." },
    { kind: "message", id: "h", role: "user", text: "[Inter-session message from Context lane (s-helper)]\nAlert history attached." },
    { kind: "message", id: "r", role: "user", text: "[routine: Daily standup] Summarize yesterday." },
    { kind: "message", id: "w", role: "user", text: "[from grace · relayed from Dani's Slack instruction] PR #167221 is mine." },
  ] });
  const row = (id: string) => html.slice(html.indexOf(`data-chat-row-key=${id}`), html.indexOf("data-chat-row-key=", html.indexOf(`data-chat-row-key=${id}`) + 1));

  const bot = row("g");
  assert.match(html, /class="chat-group user [^"]*chat-group--peer[^"]*" data-testid="message-row" data-chat-row-key=g style=--chat-sender-color: #2fc49a>/u);
  assert.match(bot, /<span class="chat-sender-avatar" aria-hidden="true"><span class="bot-avatar bot-avatar--sm bot-avatar--face"/u);
  assert.match(bot, /<div class="chat-text"[^>]*>.*PR #7 review needs your decision\./u);
  assert.match(bot, /<a class="chat-sender-name chat-sender-link" href=\/bots\/b-grace @click=>Grace<\/a>/u);
  assert.match(bot, /aria-label=Copy message/u);
  assert.doesNotMatch(bot, /\[from @grace|>You<|chat-group-rewind/u);

  assert.match(row("x"), /<span class="chat-sender-icon">G<\/span>.*<span class="chat-sender-name">@ghost<\/span>/u, "a bot HUI doesn't know: its handle, no guessed face");
  assert.match(row("s"), /<span class="chat-sender-icon"><svg.*<a class="chat-sender-name chat-sender-link" href=\/sessions\/s-fix @click=>Implement retry fix<\/a>/u);
  assert.match(row("h"), /<a class="chat-sender-name chat-sender-link" href=\/sessions\/s-helper @click=>Context lane<\/a>/u, "a bot's subagent, which no session list shows, still links");
  const child = await renderWorkerSession("idle", {
    session: { ...helper, status: "idle" },
    findSession: (id: string) => id === "grace-chat" ? { ...fix, id: "grace-chat", title: "Grace", bot: { id: "b-grace", handle: "grace", name: "Grace" } } : undefined,
    transcript: [{ kind: "message", id: "t", role: "user", text: "[Subagent Task]\nCheck the alert history." }],
  });
  assert.match(child, /<a class="chat-sender-name chat-sender-link" href=\/bots\/b-grace @click=>Grace<\/a>/u, "a bot subagent's parent is its bot's chat in the Bots tab");
  assert.match(row("r"), /<div class="chat-text chat-text--plain"[^>]*>Summarize yesterday\.<\/div>.*<span class="chat-sender-name">Daily standup<\/span><span class="chat-message-source" title=Routine>Routine<\/span>/u);
  assert.match(row("u"), /<span class="chat-sender-name">You<\/span>/u);
  assert.match(html, /class="chat-group user [^"]*chat-group--peer[^"]*" data-testid="message-row" data-chat-row-key=w /u, "a header a bot wrote before HUI tagged the brief still reads as its message");
  assert.match(row("w"), /<p>PR #167221 is mine\.<\/p>.*>Grace<\/a>/u);
  assert.doesNotMatch(row("w"), /\[from grace|>You</u);

  const handoff = row("m");
  assert.match(handoff, /<details class="chat-tool-msg-collapse chat-handoff" data-status=succeeded style=--chat-sender-color: #2fc49a/u);
  assert.match(handoff, /<span class="chat-tool-msg-summary__label">Sent to <strong>Grace<\/strong><\/span> <span class="chat-tool-msg-summary__preview">Babysit PR #7\. Keep 3 retries\.<\/span>/u);
  assert.doesNotMatch(handoff, /Ran 1 command/u);
});

test("link previews and cards render on the latest user message and the latest reply only", async () => {
  const slack = "https://acme.slack.com/archives/C01234567/p1723456789012345";
  const html = await renderWorkerSession("idle", {
    chatPreferences: { sendShortcut: "enter", githubEmbeds: true, datadogEmbeds: true, toolMarks: {}, toolIcons: {} },
    transcript: [
      { kind: "message", id: "u1", role: "user", text: slack },
      { kind: "message", id: "a1", role: "assistant", text: "https://x.com/openai/status/123456789" },
      { kind: "message", id: "u2", role: "user", text: "Review https://github.com/acme/web/pull/12" },
      { kind: "message", id: "u3", role: "user", text: "and https://github.com/acme/web/pull/14" },
      { kind: "message", id: "a2", role: "assistant", text: `Opened https://github.com/acme/web/pull/13\n\n${slack}` },
      { kind: "message", id: "u4", role: "user", text: slack, failed: true },
      { kind: "message", id: "u5", role: "user", text: slack, pending: true },
    ],
  });
  const message = (id: string) => html.slice(html.indexOf(`data-message-id=${id}`), html.indexOf("data-message-id=", html.indexOf(`data-message-id=${id}`) + 1));
  const previews = /<hui-github-embeds .*<hui-datadog-embeds /u;
  const cards = /<hui-(?:github-embeds|datadog-embeds|slack-link|tweet-embed)/u;

  // The operator's own prompt is Markdown, so a bare link reads as one; the card is still the latest message's.
  assert.match(message("u1"), /<p><a href="https:\/\/acme\.slack\.com\/archives\/C01234567\/p1723456789012345"[^>]*class="markdown-bare-url"/u, "an older Slack link stays a link");
  assert.match(message("a1"), /<p><a href="https:\/\/x\.com\/openai\/status\/123456789"/u, "an older X post stays a link");
  for (const old of ["u1", "a1", "u2"]) assert.doesNotMatch(message(old), cards);
  assert.match(message("u3"), previews, "the last message of its group, and the latest one sent");
  assert.match(message("a2"), previews);
  assert.match(message("a2"), /<hui-slack-link data-url="https:\/\/acme\.slack\.com/u);
  for (const unsent of ["u4", "u5"]) assert.doesNotMatch(message(unsent), cards, "a message not sent (yet) leaves the cards to the one before it");
});

test("what an agent sends shows its target: a bot by handle or name, the calling agent's session, or why it wasn't sent", async () => {
  const grace = { id: "b-grace", handle: "grace", name: "Grace", avatar: { color: "#2fc49a" } };
  const groups = [{ name: "", sessions: [{ id: "s-fix", title: "Implement retry fix", group: "", cwd: "/repo", tool: "durable", status: "idle" }] }];
  const call = (id: string, to: string | undefined, status: string, output?: string) =>
    ({ kind: "tool", id, name: "message_bot", status, args: to === undefined ? {} : { to, message: "Keep the limit?" }, ...(output ? { output } : {}) });
  const html = await renderWorkerSession("idle", { bots: [grace], groups, transcript: [
    { kind: "message", id: "u", role: "user", text: "go" },
    call("by-name", "Grace", "succeeded"),
    call("agent", "agent:s-fix", "succeeded"),
    call("gone", "agent:s-gone", "succeeded"),
    call("refused", "@ghost", "failed", "No bot is called \"@ghost\"."),
    call("pending", undefined, "running"),
  ] });
  const label = (id: string) => html.slice(html.indexOf(`data-chat-row-key=${id}`)).match(/<span class="chat-tool-msg-summary__label">(.*?)<\/span>/u)?.[1];
  assert.equal(label("by-name"), "Sent to <strong>Grace</strong>");
  assert.equal(label("agent"), "Sent to <strong>Implement retry fix</strong>");
  assert.equal(label("gone"), "Sent to <strong>the calling agent</strong>");
  assert.equal(label("refused"), "Not sent to <strong>@ghost</strong>");
  assert.match(html, /data-status=failed[^]*<p class="chat-run-error" role="alert">No bot is called "@ghost"\.<\/p>/u);
  // No target yet (its arguments still on their way): an ordinary tool row, never "Sending to @".
  const pending = html.slice(html.indexOf("data-chat-row-key=pending"));
  assert.doesNotMatch(pending, /chat-handoff/u);
  assert.match(pending, /chat-reasoning-summary/u);
});

test("an unanswered questionnaire reads as expired with what it asked, never as declined", async () => {
  const asked = { questions: [{ header: "Auth", question: "Which auth method?", options: [{ label: "OAuth (Recommended)", description: "" }, { label: "API key", description: "" }] }] };
  const call = (id: string, details: Record<string, unknown>, args: unknown = asked) => ({ kind: "tool", id, name: "ask_user_question", status: "succeeded", args, details });
  const timedOut = { cancelled: true, answers: [], timedOut: true, timeoutMinutes: 10 };
  const html = await renderWorkerSession("idle", { transcript: [
    { kind: "message", id: "u", role: "user", text: "go" },
    call("expired", timedOut),
    // A lone question outside a list, which PI's argument conversion wraps before the gateway checks the call.
    call("lone", timedOut, { questions: asked.questions[0] }),
    call("declined", { cancelled: true, answers: [] }),
  ] });
  const row = (id: string) => html.slice(html.indexOf(`data-chat-row-key=${id}`), html.indexOf("data-chat-row-key=", html.indexOf(`data-chat-row-key=${id}`) + 1));
  const expired = row("expired");
  assert.match(expired, /<div class=chat-question-summary chat-question-summary--expired role="note" aria-label=Unanswered questions>/u);
  assert.match(expired, /<strong>Expired<\/strong><span>No answer within 10 minutes\. The agent continued without your answer; reply in the chat to decide\.<\/span>/u);
  assert.match(expired, /<strong>Auth<\/strong><span>Which auth method\? <span class="chat-question-summary__options">OAuth \(Recommended\), API key<\/span><\/span>/u);
  assert.doesNotMatch(expired, /declined|<form|<button/u);
  assert.match(row("lone"), /<strong>Auth<\/strong><span>Which auth method\? <span class="chat-question-summary__options">OAuth \(Recommended\), API key<\/span>/u);
  assert.match(row("declined"), /You declined to answer\./u);
});

test("a long conversation renders its latest rows and offers the earlier ones; a closed trail renders no steps", async () => {
  const { TRANSCRIPT_WINDOW_ROWS } = await import("../lib/chat-projection.ts");
  const transcript = Array.from({ length: TRANSCRIPT_WINDOW_ROWS + 10 }, (_, index) => [
    { kind: "message", id: `u${index}`, role: "user", text: `Step ${index}` },
    { kind: "tool", id: `t${index}`, name: "bash", status: "succeeded", args: { command: `echo step-${index}` }, output: `step-${index}` },
    { kind: "message", id: `a${index}`, role: "assistant", text: `Done ${index}` },
  ]).flat();
  const earlier: number[] = [];
  const latest = await renderWorkerSession("idle", { transcript, onShowEarlier: (start: number) => earlier.push(start) });
  const rows = latest.split("data-chat-row-key=").length - 1;
  assert.equal(rows, TRANSCRIPT_WINDOW_ROWS);
  assert.doesNotMatch(latest, /Step 0</u);
  assert.match(latest, /Done 59</u);
  assert.match(latest, /class="chat-history-boundary__action" @click=>Show earlier messages</u);
  assert.match(latest, /chat-activity-trail__label>Used 1 tool · 1 run<\/span>/u);
  assert.doesNotMatch(latest, /chat-reasoning-summary__step-toggle/u, "a closed trail renders no step rows");
  const all = await renderWorkerSession("idle", { transcript, transcriptWindowStart: 0 });
  assert.match(all, /Step 0</u);
  assert.doesNotMatch(all, /Show earlier messages/u);
  const lastTurn = TRANSCRIPT_WINDOW_ROWS + 9;
  const lastActivity = `s:${lastTurn * 3 + 1}`;
  const open = await renderWorkerSession("idle", { transcript, expandedActivityIds: new Set([lastActivity]) });
  assert.match(open, /chat-reasoning-summary__step-label">Ran echo step-59<\/span>/u, "an opened steps list names each call");
  assert.doesNotMatch(open, /class="chat-tool-msg-body"/u, "a call's body waits for its own row to open");
  const rowOpen = await renderWorkerSession("idle", { transcript, expandedActivityIds: new Set([lastActivity, `${lastActivity}:step:0`]) });
  assert.match(rowOpen, /class="chat-tool-msg-body"/u);
  assert.match(rowOpen, /chat-tool-term__out/u);
});

test("an opened tool call scrolls inside its own well in the step, and no inner block adds a second vertical scrollbar", () => {
  const styles = readStyles("../styles/openclaw-chat.css").replace(/\/\*[\s\S]*?\*\//gu, "");
  /** One selector with every `:is(a, b)` group expanded, so a grouped rule answers each selector it names. */
  const expandIs = (selector: string): string[] => {
    const normalized = selector.replace(/\s+/gu, " ").trim();
    const match = /^(.*?):is\(([^()]*)\)(.*)$/u.exec(normalized);
    if (!match) return [normalized];
    return (match[2] ?? "").split(",").flatMap((part) => expandIs(`${match[1] ?? ""}${part}${match[3] ?? ""}`));
  };
  /** Every selector a rule prelude names, split at top-level commas. */
  const selectorsOf = (prelude: string): string[] => {
    const parts: string[] = [];
    let depth = 0;
    let current = "";
    for (const character of prelude) {
      if (character === "(") depth += 1;
      if (character === ")") depth -= 1;
      if (character === "," && depth === 0) {
        parts.push(current);
        current = "";
      } else current += character;
    }
    parts.push(current);
    return parts.flatMap(expandIs);
  };
  /** Every declaration of every rule whose selector list holds `selector` whole, so a grouped or @media rule counts too. */
  const declarationsOf = (selector: string): string[] => {
    const rule = /(?<=^|[{};])\s*([^{};]+?)\s*\{([^{}]*)\}/gu;
    return [...styles.matchAll(rule)]
      .map((match) => ({ prelude: match[1] ?? "", body: match[2] ?? "" }))
      .filter(({ prelude }) => selectorsOf(prelude).includes(selector))
      .flatMap(({ body }) => body.split(";").map((line) => line.trim()).filter(Boolean));
  };
  const declares = (selector: string, declaration: RegExp) => declarationsOf(selector).some((line) => declaration.test(line));
  const step = ".chat-reasoning-summary__step-body";
  const body = `${step} .chat-tool-msg-body`;
  const card = `${body} > .chat-tool-card`;
  const out = `${step} .chat-tool-term__out`;
  const block = `${step} .chat-tool-card__block-content`;
  const calls = `${step} .chat-tool-codemode__calls`;

  // The well is the one scroll container of the opened call: it scrolls its own overflow, capped like the old row's.
  assert.ok(declares(body, /^overflow(?:-y)?:\s*auto$/u), "the opened call's well scrolls vertically");
  assert.ok(!declares(body, /^overflow(?:-y)?:\s*hidden$/u), "the well never clips what it cannot scroll");
  assert.ok(declares(body, /^max-height:\s*min\(520px, 60vh\)$/u), "a call stays capped while it scrolls");
  // The well resets the base card frame into the inset the old tool row gave it.
  for (const [declaration, label] of [
    [/^margin:\s*0$/u, "margin"],
    [/^padding:\s*2px 0 0$/u, "padding"],
    [/^border:\s*0$/u, "border"],
    [/^border-radius:\s*0$/u, "radius"],
  ] as const) assert.ok(declares(body, declaration), `the well's ${label} resets the base card frame`);
  // The card inside the well is one quiet, contained frame.
  assert.ok(declares(card, /^padding:\s*2px 0$/u), "the card keeps its quiet padding");
  assert.ok(declares(card, /^border:\s*1px solid var\(--border\)$/u), "the card keeps its border");
  assert.ok(declares(card, /^border-radius:\s*var\(--radius-md\)$/u), "the card keeps its radius");
  assert.ok(declares(card, /^overflow:\s*hidden$/u), "the card clips its own corners");
  assert.ok(declares(card, /^background:\s*color-mix\(in srgb, var\(--bg-elevated\) 55%, transparent\)$/u), "the card keeps its tint");

  // Horizontal containment stays: an unbroken line scrolls sideways inside its block, never widening the card or the page.
  for (const selector of [body, card, out, block]) assert.ok(declares(selector, /^max-width:\s*100%$/u), `${selector} keeps max-width: 100%`);
  for (const selector of [body, card, out]) assert.ok(declares(selector, /^min-width:\s*0$/u), `${selector} keeps min-width: 0`);
  assert.ok(declares(out, /^overflow-x:\s*auto$/u), "a long output line scrolls sideways in its own pre");
  assert.ok(declares(out, /^overflow-y:\s*hidden$/u), "a terminal output pre never adds a vertical scrollbar");
  assert.ok(declares(block, /^overflow-x:\s*auto$/u), "a long block line scrolls sideways in its own pre");

  // The inner blocks release their own caps, so the well holds one scrollbar and the whole tail is reachable through it.
  // Each one's complete max-height list is read: any later rule that put a cap back would add a declaration here.
  for (const selector of [out, block, calls]) {
    assert.deepEqual(
      declarationsOf(selector).filter((line) => line.startsWith("max-height:")),
      ["max-height: none"],
      `${selector} leaves the whole body to the well`,
    );
  }

  // A narrow viewport pulls the well left so the call still fits its card.
  assert.match(styles, /@media \(max-width: 460px\) \{\s*\.chat-reasoning-summary__step-body \{ padding-left: 12px; \}/u,
    "a narrow card gives the step body back its left room");
  // The generic tool card's code block is never a second vertical scroller: closed it clips at its cap with the fade mask,
  // open it releases the cap so the well scrolls the whole body, and no rule gives it its own vertical scrollbar.
  const code = ".tool-code__content";
  const codeClosed = ".tool-code:not(.is-open) .tool-code__content";
  const codeShort = ".tool-code.is-short:not(.is-open) .tool-code__content";
  const codeOpen = ".tool-code.is-open .tool-code__content";
  for (const selector of [code, codeClosed, codeShort, codeOpen]) {
    assert.ok(!declares(selector, /^overflow(?:-y)?:\s*(?:auto|scroll)$/u), `${selector} never adds a vertical scrollbar inside the well`);
    assert.ok(!declares(selector, /^overflow:\s*(?:auto|scroll)(?:\s+(?:auto|scroll))?$/u), `${selector} adds no inner scroll container`);
  }
  assert.deepEqual(
    declarationsOf(codeClosed).filter((line) => line.startsWith("max-height:")),
    ["max-height: 220px"],
    "a closed block clips at its cap",
  );
  assert.deepEqual(
    declarationsOf(codeOpen).filter((line) => line.startsWith("max-height:")),
    ["max-height: none"],
    "an opened block releases its cap to the well",
  );
  assert.ok(declares(codeOpen, /^overflow:\s*visible$/u), "an opened block keeps no inner scroll container");

});

test("suggested tasks are folded rows at the transcript's live edge, not an overlay", async () => {
  const picker = { id: "s1", title: "Fix the picker", problem: "It differs.", fix: "", cwd: "/repo/web", createdAt: "2026-09-26T00:00:00.000Z" };
  const terminal = { id: "s2", title: "Drop the native select", problem: "It ignores the theme.", fix: "Use the HUI picker.", cwd: "/repo/cli", createdAt: "2026-09-26T01:00:00.000Z" };
  const suggestions = (suggestions: readonly unknown[], expanded = new Set<string>()) => ({ suggestions, pendingId: "", copiedId: "", expanded, jiraConfigured: false });
  const html = await renderWorkerSession("idle", { taskSuggestions: suggestions([terminal, picker]) });
  assert.doesNotMatch(html, /chat-gutter-stack/u);
  const inner = html.slice(html.indexOf('class="chat-thread-inner"'), html.indexOf('class="chat-scroll-to-bottom-wrap"'));
  assert.equal(inner.split('class="chat-suggestion"').length - 1, 2, "both rows sit inside the transcript's own column");
  assert.ok(inner.indexOf("Fix the picker") < inner.indexOf("Drop the native select"), "rows read oldest first");
  assert.match(html, /class="btn btn--ghost btn--icon chat-icon-btn chat-suggestions-toggle"/u, "the header's flag is its own button");
  assert.match(html, /aria-label=2 suggested tasks data-hui-tooltip=2 suggested tasks/u, "it names how many are pending");
  assert.match(html, /class="chat-suggestions-toggle__badge" aria-hidden="true">2<\/span>/u);

  const one = await renderWorkerSession("idle", { taskSuggestions: suggestions([picker]) });
  assert.match(one, /aria-label=1 suggested task data-hui-tooltip=1 suggested task/u);
  assert.match(one, /class="chat-suggestions-toggle__badge" aria-hidden="true">1<\/span>/u);
  assert.doesNotMatch(await renderWorkerSession("idle"), /chat-suggestions-toggle/u, "no badge without suggestions");
});

test("a suggestion request in flight holds every row's actions, and Copy alone stays live", async () => {
  const picker = { id: "s1", title: "Fix the picker", problem: "It differs.", fix: "", cwd: "/repo/web", createdAt: "2026-09-26T00:00:00.000Z" };
  const terminal = { id: "s2", title: "Drop the native select", problem: "It ignores the theme.", fix: "", cwd: "/repo/cli", createdAt: "2026-09-26T01:00:00.000Z" };
  /** The row whose request is not in flight, from its own opening tag to that row's close. */
  const other = (html: string) => {
    const start = html.indexOf("data-suggestion-id=s2");
    assert.notEqual(start, -1, "the row that is not held is drawn");
    return html.slice(start, html.indexOf("</details>", start));
  };
  const render = async (pendingId: string) => other(await renderWorkerSession("idle", {
    taskSuggestions: { suggestions: [terminal, picker], pendingId, copiedId: "", expanded: new Set(["suggestion:s1", "suggestion:s2"]), jiraConfigured: true },
  }));

  const held = await render("s1");
  for (const control of [
    /class="task-suggestion__start task-suggestion__start--primary task-suggestion__start--run" \?disabled=true/u,
    /class="task-suggestion__start task-suggestion__jira" \?disabled=true/u,
    /aria-label="More start options" data-hui-tooltip="More start options" \?disabled=true/u,
    /aria-label="Dismiss suggestion" data-hui-tooltip="Dismiss suggestion" \?disabled=true/u,
  ]) assert.match(held, control, control.source);
  assert.equal(held.split("?disabled=true").length - 1, 4, "no other control of the row is disabled, Copy task included");
  assert.doesNotMatch(held, /Starting…/u, "the spinner stays on the row whose request is in flight");
  assert.equal((await render("")).split("?disabled=true").length - 1, 0, "a row is live again once no request is pending");
});

test("a folded suggested task draws none of its Markdown", async () => {
  const suggestion = { id: "s1", title: "Fix the picker", problem: "It **differs** from the docs.", fix: "Use the HUI picker.", cwd: "/repo/web", createdAt: "2026-09-26T00:00:00.000Z" };
  const props = (expanded: ReadonlySet<string>) => ({ suggestions: [suggestion], pendingId: "", copiedId: "", expanded, jiraConfigured: false });
  const folded = await renderWorkerSession("idle", { taskSuggestions: props(new Set()) });
  assert.match(folded, /class="chat-suggestion__row"/u);
  // The transcript's own rows draw `chat-text`; only the suggested task's own markup is read here.
  const foldedRow = folded.slice(folded.indexOf('data-testid="suggested-task"'));
  assert.doesNotMatch(foldedRow, /class="chat-text"/u);
  assert.doesNotMatch(foldedRow, /Problem<\/h4>/u);
  assert.doesNotMatch(folded, /<strong>differs<\/strong>/u);
  const opened = await renderWorkerSession("idle", { taskSuggestions: props(new Set(["suggestion:s1"])) });
  assert.match(opened, /Problem<\/h4>/u);
  assert.match(opened, /<strong>differs<\/strong>/u);
  assert.match(opened, /Use the HUI picker\./u);
});

test("subagent and watcher cards blur nothing behind them, so a long chat keeps painting as it scrolls", () => {
  const styles = readStyles("../styles/openclaw-chat.css").replace(/\/\*[\s\S]*?\*\//gu, "");
  const cardRules = styles.match(/(?<=^|[{}])[^{}]*\.chat-subagents[^{}]*\{[^}]*\}/gu) ?? [];
  assert.ok(cardRules.length > 0);
  for (const rule of cardRules) assert.doesNotMatch(rule, /backdrop-filter/u, rule.trim());
});

test("the attachment rail is as wide as the composer, so overflowing chips are clipped at the card's own edge", () => {
  const styles = readStyles("../styles/openclaw-chat.css").replace(/\/\*[\s\S]*?\*\//gu, "");
  const rulesFor = (selector: string) => styles.match(new RegExp(`(?<=^|[{}])[^{}]*${selector}[^{}]*\\{[^}]*\\}`, "gu")) ?? [];
  // Every declaration of one property, in source order, so the last one is the value the cascade ends on.
  const declared = (rules: readonly string[], property: string) => rules.flatMap((rule) =>
    [...rule.matchAll(new RegExp(`(?<![-\\w])${property}\\s*:\\s*([^;]+)`, "gu"))].map((match) => match[1]!.trim()));
  const named = (rules: readonly string[], selector: string) => rules.filter((rule) => rule.slice(0, rule.indexOf("{")).trim() === selector);
  const railRules = rulesFor("\\.chat-attachments-preview");
  // The cascade holds the pinned sheet's rail rule and its phone block, then HUI's adaptation in `openclaw-chat.css`, so a
  // guard that read only the first would stay green while a later rule widened the rail again.
  assert.ok(railRules.length > 1, `every rule for the rail, not only the first: found ${railRules.length}`);
  // The rail is a scrollport, so the width the cascade ends on is where its overflowing chips are clipped: a box wider
  // than the composer paints them over the card's border.
  assert.equal(declared(railRules, "width").at(-1), "100%", "the rail ends up exactly as wide as the composer");
  assert.equal(declared(railRules, "margin-inline-end").at(-1), "0", "and no negative inline margin pulls its edge back out");
  assert.ok(declared(railRules, "width").includes("calc(100% + var(--chat-attachment-hit-slop))"),
    "the pinned sheet keeps widening the rail, so HUI's own rule is what contains it and the snapshot stays verbatim");
  assert.ok(declared(railRules, "overflow-x").includes("auto"), "the box that clips its overflow is the one that scrolls it");
  // The trailing padding is what keeps the 44x44 remove target's 18px overhang inside the rail's own border.
  assert.ok(railRules.some((rule) => /padding-inline:[^;]*var\(--chat-composer-editor-inset-inline\)\s*\+\s*var\(--chat-attachment-hit-slop\)/u.test(rule)),
    "the sheet's trailing padding keeps the remove target inside the rail's edge");
  // The sheet pads the composer card's inline end to cancel that overhang: HUI's landscape override drops the padding it
  // no longer needs, and keeps the room the remove target's upward overhang takes.
  const card = ".agent-chat__input:has(.chat-attachments-preview)";
  const cardRules = named(rulesFor("\\.agent-chat__input:has\\(\\.chat-attachments-preview\\)"), card);
  assert.deepEqual(declared(cardRules, "padding-inline-end"), ["var(--chat-attachment-hit-slop)", "0"],
    "the sheet still pads the card's inline end, and the override after it drops that padding alone");
  assert.deepEqual(declared(cardRules, "padding-block-start"), ["var(--chat-attachment-hit-slop)"],
    "the block-start padding the rail's upward overhang needs is untouched");
  const dropped = /\.agent-chat__input:has\(\.chat-attachments-preview\)\s*\{[^}]*padding-inline-end:\s*0;[^}]*\}/u.exec(styles);
  assert.ok(dropped, "the landscape override drops the card's inline-end padding");
  const media = styles.lastIndexOf("@media", dropped.index);
  assert.equal(styles.slice(media, styles.indexOf("{", media)).trim(),
    "@media (max-width: 932px) and (max-height: 500px) and (orientation: landscape)", "and it lives in the query the sheet's padding lives in");
  // The sheet fades exactly the editor's inline inset, which is narrower than one chip gap, so a chip boundary landing on
  // the clip edge leaves the band painting the gap: the rail looks finished while chips sit hidden past the edge. HUI
  // declares its own trailing band and keeps the sheet's mask shapes, widening it where a phone rail shows only about two
  // chips. Both widths are multiples of the same token, so this guard compares the multipliers rather than one hardcoded
  // pixel value, and it reads every band the sheet declares rather than only the one the cascade ends on.
  const insetBlockTimes = (value: string | undefined) => value === undefined ? Number.NaN
    : Number(new RegExp("^calc\\(var\\(--chat-composer-editor-inset-block\\)\\s*\\*\\s*(\\d+(?:\\.\\d+)?)\\)$", "u").exec(value)?.[1]);
  const gapTimes = insetBlockTimes(declared(railRules, "gap").at(0));
  assert.ok(Number.isFinite(gapTimes), `the sheet's chip gap is a multiple of the block inset: ${declared(railRules, "gap").join(", ")}`);
  // Every band in the sheet, each with the media query it sits in (empty at the top level): a phone band and the desktop
  // one are both read off the stylesheet's own text, and neither number is written here.
  const bands: { fade: string; times: number; media: string }[] = [];
  const open: { depth: number; query: string }[] = [];
  let depth = 0;
  const declarations = /@media([^{]*)\{|([{}])|(?<![-\w])--chat-attachment-fade\s*:\s*([^;}]+)/gu;
  for (const match of styles.matchAll(declarations)) {
    const [, query, brace, value] = match;
    if (query !== undefined) { depth += 1; open.push({ depth, query: `@media${query}`.replace(/\s+/gu, " ").trim() }); }
    else if (brace === "{") depth += 1;
    else if (brace === "}") { depth -= 1; while (open.at(-1) && open.at(-1)!.depth > depth) open.pop(); }
    else if (value !== undefined) {
      const fade = value.trim();
      bands.push({ fade, times: insetBlockTimes(fade), media: open.at(-1)?.query ?? "" });
    }
  }
  assert.ok(bands.length > 1, `every band the sheet declares, not only the first: found ${bands.length}`);
  for (const band of bands) {
    assert.ok(Number.isFinite(band.times), `HUI's band is a multiple of the block inset: ${band.media} ${band.fade}`);
    assert.ok(band.times > gapTimes,
      `the band (${band.times}x the block inset${band.media ? ` in ${band.media}` : ""}) crosses a chip, not only the gap (${gapTimes}x)`);
  }
  const base = bands.filter((band) => band.media === "");
  const narrow = bands.filter((band) => band.media.includes("max-width: 768px"));
  assert.equal(base.length, 1, `one band for the desktop rail: ${base.map((band) => band.fade).join(", ")}`);
  assert.equal(narrow.length, 1, `and one the phone override declares: ${narrow.map((band) => band.media).join(", ")}`);
  assert.ok(narrow[0]!.times > base[0]!.times,
    `the band a phone gets (${narrow[0]!.times}x the block inset) is wider than the desktop one (${base[0]!.times}x)`);
  // One selector per mask state, read off the cascade so the pinned sheet's rule and HUI's override both show up.
  const masksFor = (atStart: string, atEnd: string) => {
    const selector = `.chat-attachments-preview[data-scrollable="true"][data-at-start="${atStart}"][data-at-end="${atEnd}"]`;
    return declared(named(rulesFor(selector.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")), selector), "mask-image")
      .map((value) => value.replace(/\s+/gu, " ").trim());
  };
  const band = "black calc(100% - var(--chat-attachment-fade)), transparent 100%";
  const offStart = masksFor("true", "false");
  assert.equal(offStart.length, 2, "the sheet's start-only fade, then HUI's override of it");
  assert.ok(offStart[0]!.includes("black calc(100% - var(--chat-composer-editor-inset-inline)), transparent 100%"),
    `the sheet still fades only its own inset: ${offStart[0]}`);
  assert.ok(offStart[1]!.includes(band), `the override widens the trailing stop alone: ${offStart[1]}`);
  assert.ok(offStart[1]!.startsWith("linear-gradient(to right, black 0, "), `and keeps the shape: ${offStart[1]}`);
  const twoSided = masksFor("false", "false");
  assert.equal(twoSided.length, 2, "the sheet's two-sided fade, then HUI's override of it");
  assert.ok(twoSided[1]!.includes("transparent 0, black var(--chat-composer-editor-inset-inline)"),
    `the leading fade stays the sheet's: ${twoSided[1]}`);
  assert.ok(twoSided[1]!.includes(band), `and only the trailing stop is HUI's band: ${twoSided[1]}`);
  const atEnd = masksFor("false", "true");
  assert.deepEqual(atEnd.length, 1, "the leading-only fade stays the sheet's rule, so HUI cannot drift from it");
  assert.ok(atEnd[0]!.includes("black 100%") && !atEnd[0]!.includes("chat-attachment-fade"),
    `an at-end rail fades nothing at its trailing edge: ${atEnd[0]}`);
});

test("the goal sits in the Run status popover with its status, objective and controls", async () => {
  const goal = { objective: "get CI green on PR 1", status: "active", createdAt: "2026-10-28T09:00:00.000Z", updatedAt: "2026-10-28T09:00:00.000Z", continuations: 0 };
  const session = { id: "s", title: "Build", group: "", cwd: "/repo", displayCwd: "/repo", tool: "durable", status: "idle", goal };
  const active = await renderWorkerSession("idle", { session });
  assert.match(active, /class="chat-run-status__trigger" data-tone=idle/u);
  assert.match(active, /aria-label=Run status: Pursuing goal/u);
  assert.doesNotMatch(active, /Run status: Pursuing goal, goal pursuing/u, "the name says the pursuing goal once");
  assert.match(active, /<span class="chat-run-status__label">Pursuing goal<\/span>/u);
  assert.match(active, /<span class="chat-run-status__section-title" id=[^>]*>Goal<\/span> <\/div>/u, "the Goal section head reads only its title");
  assert.doesNotMatch(active, /chat-run-status__meta" data-status=/u, "and prints no state the head already says");
  assert.match(active, /<p class="chat-run-status__objective">get CI green on PR 1<\/p>/u);
  assert.match(active, />Pause</u);
  assert.match(active, /aria-label="Edit goal objective"/u);
  assert.match(active, /aria-label="Clear goal"/u);
  assert.doesNotMatch(active, />Resume</u);
  assert.doesNotMatch(active, /agent-chat__goal-float|agent-chat__goal-detail/u, "the old composer pill is gone");

  const blocked = await renderWorkerSession("idle", { session: { ...session, goal: { ...goal, status: "blocked", note: "waiting on review" } } });
  assert.match(blocked, /class="chat-run-status__trigger" data-tone=blocked/u);
  assert.match(blocked, /aria-label=Run status: Goal blocked/u);
  assert.doesNotMatch(blocked, /Goal blocked, goal blocked/u, "the name says the blocked goal once");
  assert.match(blocked, /<p class="chat-run-status__note">waiting on review<\/p>/u);
  assert.match(blocked, />Resume</u);

  // A head that says another state leaves the goal's own word to its section.
  const working = await renderWorkerSession("running", { streaming: true, session: { ...session, status: "running", goal: { ...goal, status: "paused" } } });
  assert.match(working, /class="chat-run-status__trigger"[^>]*data-tone=running/u);
  assert.match(working, /<span class="chat-run-status__section-title" id=[^>]*>Goal<\/span> <span class="chat-run-status__meta" data-status=paused>Goal paused<\/span>/u);
  assert.match(working, /aria-label=Run status: Working, goal paused/u);

  const complete = await renderWorkerSession("idle", { session: { ...session, goal: { ...goal, status: "complete" } } });
  assert.match(complete, /class="chat-run-status__trigger" data-tone=done/u);
  assert.match(complete, /aria-label=Run status: Goal achieved/u);
  assert.doesNotMatch(complete, /Goal achieved, goal achieved/u, "the name says the achieved goal once");
  assert.match(complete, /<span class="chat-run-status__section-title" id=[^>]*>Goal<\/span> <\/div>/u, "the Goal section head reads only its title");
  assert.doesNotMatch(complete, />Resume<|>Pause</u);
  assert.match(complete, />Clear</u);

  const none = await renderWorkerSession("idle");
  assert.doesNotMatch(none, /chat-run-status__trigger/u);
});

test("a goal's measured attempts draw inside the open Run status panel, and only there", async () => {
  const goal = {
    objective: "make the build fast",
    status: "active",
    createdAt: "2026-10-28T09:00:00.000Z",
    updatedAt: "2026-10-28T09:40:00.000Z",
    continuations: 0,
    metric: { label: "build time", unit: "s", direction: "lower" },
    attempts: [
      { n: 1, hypothesis: "cache the build", value: 20, decision: "baseline", at: "2026-10-28T09:10:00.000Z" },
      { n: 2, hypothesis: "run the steps in parallel and skip the flaky suite", value: 7, decision: "kept", at: "2026-10-28T09:20:00.000Z" },
      { n: 3, hypothesis: "drop the type check", value: 24, decision: "reverted", at: "2026-10-28T09:30:00.000Z" },
      { n: 4, hypothesis: "split the bundle", decision: "running", at: "2026-10-28T09:40:00.000Z" },
    ],
  };
  const session = { id: "s", title: "Build", group: "", cwd: "/repo", displayCwd: "/repo", tool: "durable", status: "idle", goal };
  const open = await renderWorkerSession("idle", { session, runStatusPanelOpen: true });

  // The metric line reads the baseline and the best settled run, with the change between them.
  assert.match(open, /<p class="chat-run-status__goal-metric" data-testid="goal-metric"><span class="chat-run-status__goal-metric-label">build time<\/span> <span class="chat-run-status__goal-metric-value">20s<\/span> <span class="chat-run-status__goal-arrow" aria-hidden="true">→<\/span> <span class="chat-run-status__goal-metric-value">7s<\/span> <span class="chat-run-status__goal-change"><span class="chat-run-status__goal-separator" aria-hidden="true">·<\/span> <span class="chat-run-status__goal-percent">−65\.0%<\/span><\/span><\/p>/u);
  const anchor = open.indexOf('data-testid="goal-metric"');
  assert.ok(anchor > open.indexOf('class="chat-run-status__objective"'), "the attempts follow the objective");
  assert.ok(anchor < open.indexOf('class="chat-run-status__set"'), "and sit before the line that says when the goal was set");

  // The table names what it measures and holds a column per fact, one row per attempt.
  assert.match(open, /<table class="chat-run-status__goal-table" data-testid="goal-attempts" aria-label=Measured build time attempts in s> <thead><tr> <th scope="col">Run<\/th> <th scope="col">Hypothesis<\/th> <th scope="col">Value<\/th> <th scope="col">Δ<\/th> <th scope="col">Decision<\/th> <\/tr><\/thead>/u, "the table's own name carries the unit the metric line prints");
  assert.equal(open.match(/<tr data-verdict=/gu)?.length, 4, "one row per attempt, the running one included");
  assert.deepEqual(open.match(/class="chat-run-status__goal-run">(\d+)</gu)?.map((cell) => /(\d+)/u.exec(cell)?.[1]), ["1", "2", "3", "4"], "each row carries its own run number");
  // A row prints bare numbers, because the metric line above it already carries the unit: a five-character unit never
  // reaches a numeric column and never widens the table past the section that holds it.
  assert.match(
    open,
    /<tr data-verdict=better> <td class="chat-run-status__goal-run">2<\/td> <th scope="row" class="chat-run-status__goal-hypothesis" tabindex="0" data-hui-tooltip=run the steps in parallel and skip the flaky suite>run the steps in parallel and skip the flaky suite<\/th> <td class="chat-run-status__goal-number">7<\/td> <td class="chat-run-status__goal-number">−13<\/td> <td class="chat-run-status__goal-decision">kept<\/td> <\/tr>/u,
    "a kept run below the baseline reads better, with its own delta and its decision word; the hypothesis is focusable, so its whole text is reachable without a pointer",
  );
  assert.match(open, /<tr data-verdict=worse> <td class="chat-run-status__goal-run">3<\/td>[^<]*<[^>]*>[^<]*<\/th> <td class="chat-run-status__goal-number">24<\/td> <td class="chat-run-status__goal-number">\+4<\/td> <td class="chat-run-status__goal-decision">reverted<\/td>/u, "a reverted run above the baseline reads worse");
  assert.match(open, /<tr data-verdict=none> <td class="chat-run-status__goal-run">4<\/td>[^<]*<[^>]*>[^<]*<\/th> <td class="chat-run-status__goal-number">—<\/td> <td class="chat-run-status__goal-number">—<\/td> <td class="chat-run-status__goal-decision">running<\/td>/u, "a run still going draws a dash instead of a number");

  // The trigger's own name carries the runs and the best change, after the goal's noun.
  assert.match(open, /aria-label=Run status: Pursuing goal, 4 runs, best −65%/u);

  // The same goal with the panel closed builds none of it: no metric line, no table, no rows.
  const closed = await renderWorkerSession("idle", { session, runStatusPanelOpen: false });
  assert.doesNotMatch(closed, /data-testid="goal-metric"|goal-attempts|goal-table|<tr data-verdict=/u, "a closed panel builds no attempt block");
  assert.match(closed, /<p class="chat-run-status__objective">make the build fast<\/p> <p class="chat-run-status__set">/u, "and the goal reads exactly as it did before");

  // Direction decides the verdict, not the size of the number: the same rows flip when higher is better.
  const higherGoal = { ...goal, metric: { label: "throughput", unit: "MB", direction: "higher" } };
  const higher = await renderWorkerSession("idle", { session: { ...session, goal: higherGoal }, runStatusPanelOpen: true });
  assert.match(higher, /<tr data-verdict=better> <td class="chat-run-status__goal-run">3<\/td>/u, "the highest run is the better one when higher is better");
  assert.match(higher, /<tr data-verdict=worse> <td class="chat-run-status__goal-run">2<\/td>/u, "and the lowest is the worse one");
  assert.match(higher, /class="chat-run-status__goal-metric-label">throughput<\/span> <span class="chat-run-status__goal-metric-value">20MB<\/span> <span class="chat-run-status__goal-arrow" aria-hidden="true">→<\/span> <span class="chat-run-status__goal-metric-value">24MB<\/span> <span class="chat-run-status__goal-change"><span class="chat-run-status__goal-separator" aria-hidden="true">·<\/span> <span class="chat-run-status__goal-percent">\+20\.0%<\/span><\/span>/u);

  // A goal with no metric or no attempts draws no attempt block, open or closed, and keeps the name it had.
  const plain = { ...goal, metric: undefined, attempts: undefined };
  const plainOpen = await renderWorkerSession("idle", { session: { ...session, goal: plain }, runStatusPanelOpen: true });
  const plainClosed = await renderWorkerSession("idle", { session: { ...session, goal: plain }, runStatusPanelOpen: false });
  for (const html of [plainOpen, plainClosed]) {
    assert.doesNotMatch(html, /goal-metric|goal-attempts|goal-table|chat-run-status__goal-attempts/u, "no metric and no attempts, nothing to draw");
    assert.match(html, /<p class="chat-run-status__objective">make the build fast<\/p> <p class="chat-run-status__set">/u, "the goal reads as today");
    assert.match(html, /aria-label=Run status: Pursuing goal[>" ]/u, "and the name keeps the goal's own word alone");
    assert.doesNotMatch(html, /\bruns\b|\bbest\b/u, "no count and no best to name");
  }
});

test("the goal editor reads the whole objective and keeps a refused save", async () => {
  const objective = "Keep the release branch green through the migration, including the flaky integration suite.".repeat(3);
  const goal = { objective, status: "paused", note: "Paused after 10 automatic turns.", createdAt: "2026-10-28T09:00:00.000Z", updatedAt: "2026-10-28T09:00:00.000Z", continuations: 10 };
  const session = { id: "s", title: "Build", group: "", cwd: "/repo", displayCwd: "/repo", tool: "durable", status: "idle", goal };
  const open = await renderWorkerSession("idle", { session });
  assert.ok(open.includes(`class="chat-run-status__objective">${objective}<`), "the popover holds the whole objective");
  assert.match(open, /class="chat-run-status__note">Paused after 10 automatic turns\./u);
  assert.match(open, /class="chat-run-status__set">Set [^<]+ · 10 automatic turns</u);
  assert.doesNotMatch(open, /name="objective"/u, "the objective reads before it edits");

  const editing = await renderWorkerSession("idle", { session, goalPanel: { editing: true, error: "Finish or stop the active turn before starting a goal." } });
  assert.match(editing, /class="goal-edit"/u);
  assert.match(editing, /name="objective" rows="3" aria-label="Goal objective"/u);
  assert.match(editing, /class="goal-edit__error" role="alert">Finish or stop the active turn before starting a goal\./u);
  assert.match(editing, />Save goal</u);
  assert.match(editing, />Cancel</u);

  assert.match(editing, /Saving starts the goal again with this objective and sends it as the next turn\.<\/p>/u,
    "a goal with nothing measured keeps the plain hint");

  const busy = await renderWorkerSession("running", { session: { ...session, status: "running" }, streaming: true, goalPanel: { editing: true, error: "" } });
  assert.match(busy, /Finish or stop the active turn before changing the objective\./u);
  assert.match(busy, /<button type="submit" class="btn btn--sm primary" \?disabled=true>Save goal</u);

  // A goal that measures something says what saving does to its runs: the replacement goal starts unmeasured.
  const measuredGoal = {
    ...goal,
    metric: { label: "build time", unit: "s", direction: "lower" },
    attempts: [{ n: 1, hypothesis: "cache the build", value: 20, decision: "baseline", at: "2026-10-28T09:10:00.000Z" }],
  };
  const measuredEdit = await renderWorkerSession("idle", {
    session: { ...session, goal: measuredGoal }, goalPanel: { editing: true, error: "" },
  });
  assert.match(measuredEdit,
    /Saving starts the goal again with this objective and sends it as the next turn\. Its measured runs are cleared\.<\/p>/u);
});

test("a turn that invoked a skill names it, instead of showing PI's wrapper for the model", async () => {
  const prompt = [
    '<skill name="cost-investigation" location="/opt/hui/skills/cost-investigation/SKILL.md">',
    "References are relative to /opt/hui/skills/cost-investigation.",
    "",
    "# Cost investigation",
    "",
    "Name the cheaper mechanism.",
    "</skill>",
    "",
    "# Why was this expensive?",
    "",
    "It cost $1.25.",
  ].join("\n");
  const html = await renderWorkerSession("idle", { transcript: [{ kind: "message", role: "user", text: prompt }] });
  assert.match(html, /class="chat-skill-invoked"[^>]*data-hui-tooltip=\/opt\/hui\/skills\/cost-investigation\/SKILL\.md/u);
  assert.match(html, /<span class="chat-skill-invoked__label">Skill<\/span> <code>cost-investigation<\/code>/u);
  assert.match(html, /Name the cheaper mechanism\./u, "the method stays readable in the turn");
  assert.match(html, /<h1>Why was this expensive\?<\/h1>/u, "the turn's own Markdown renders");
  assert.ok(!html.includes("&lt;skill name=") && !html.includes("<skill name="), "the wrapper PI writes for the model is not shown");
  assert.ok(!html.includes("References are relative to"));
});

test("a presented file from the working directory offers to open in Files", async () => {
  const id = "12345678-1234-4123-8123-123456789abc";
  const media = { id, name: "notes.md", kind: "file", mimeType: "application/octet-stream", size: 7, url: `/__hui/media/${id}/notes.md` };
  const transcript = (details: unknown) => [{ kind: "tool", id: "media", name: "present_media", status: "succeeded", details }];

  const shown = await renderWorkerSession("idle", { fileLinks: true, transcript: transcript({ media: [{ ...media, path: "docs/notes.md" }] }) });
  assert.match(shown, /<hui-file-ref class="chat-assistant-attachment-card__action chat-presented-media__reveal" data-path=docs\/notes\.md>/u);
  assert.match(shown, /aria-label=Download notes\.md/u);

  const outside = await renderWorkerSession("idle", { fileLinks: true, transcript: transcript({ media: [media] }) });
  assert.doesNotMatch(outside, /chat-presented-media__reveal/u, "a file outside the working directory has nothing in Files to open");

  assert.match(readStyles("../styles/openclaw-chat.css"), /hui-file-ref\.chat-presented-media__reveal:not\(\.is-linked\) \{ display: none; \}/u);
});

test("a session reference in a reply is a chip, and an inline code span stays code", async () => {
  const html = await renderWorkerSession("idle", {
    transcript: [{ kind: "message", role: "assistant", text: "Open session:195c3659 and `session:195c3659`." }],
  });
  assert.match(html, /<hui-session-ref data-query="195c3659">session:195c3659<\/hui-session-ref>/u, "the reference becomes the chip its parser emitted");
  assert.match(html, /<code>session:195c3659<\/code>/u, "the code span is never a chip");
  assert.equal(html.match(/<hui-session-ref /gu)?.length ?? 0, 1, "only the prose reference is drawn");
});

test("a message's action row offers the phone's Share sheet only where a shell answers", async () => {
  const transcript = [
    { kind: "message", id: "u", role: "user", text: "Ship the release" },
    { kind: "message", id: "a", role: "assistant", text: "Shipped." },
    { kind: "message", id: "b", role: "user", text: "[from @grace] PR #7 needs you." },
  ];

  // A browser: no injected bridge, so `nativeShell()` answers nothing and the row is what it drew before the sheet.
  vi.stubGlobal("window", undefined);
  const web = await renderWorkerSession("idle", { transcript });
  assert.match(web, /aria-label="Reply to message"/u, "the web keeps the actions it has");
  assert.match(web, /aria-label=Copy prompt/u);
  assert.doesNotMatch(web, /chat-group-share|Share prompt|Share response|Share message/u);
  // Capacitor's own browser build injects a bridge that is not a shell either.
  vi.stubGlobal("window", { location: { href: "https://gateway.test/sessions/s" }, Capacitor: { isNativePlatform: () => false, getPlatform: () => "web", Plugins: {} } });
  assert.doesNotMatch(await renderWorkerSession("idle", { transcript }), /chat-group-share/u);

  // The app: Capacitor's bridge, on a page the gateway served.
  vi.stubGlobal("window", {
    location: { href: "https://gateway.test/sessions/s" },
    Capacitor: { isNativePlatform: () => true, getPlatform: () => "android", Plugins: {} },
  });
  const phone = await renderWorkerSession("idle", { transcript });
  const row = (id: string) => phone.slice(phone.indexOf(`data-chat-row-key=${id}`), phone.indexOf("data-chat-row-key=", phone.indexOf(`data-chat-row-key=${id}`) + 1));
  assert.match(row("u"), /class="chat-copy-btn chat-group-share" aria-label=Share prompt/u, "the operator's own words");
  assert.match(row("a"), /class="chat-copy-btn chat-group-share" aria-label=Share response/u, "and the reply's");
  assert.match(row("b"), /class="chat-copy-btn chat-group-share" aria-label=Share message/u, "a sender's message, named as Copy names it");
  // HUI's own tooltip card, never the browser's `title`.
  assert.match(row("a"), /role="tooltip">Share</u);
  assert.doesNotMatch(phone, /title="Share/u);
  // Beside Copy and Reply, in the one footer row, so the phone draws one action row and not two.
  assert.match(row("a"), /aria-label="Reply to message"[^>]*>.*aria-label=Copy response.*aria-label=Share response/u);
});

type Dictation = import("./home.ts").DictationProps;

/** A dictation prop group whose callbacks record what the view called. */
function dictationProps(state: Partial<Dictation["state"]> = {}): { props: Dictation; calls: string[] } {
  const calls: string[] = [];
  const props: Dictation = {
    state: { phase: "idle", error: undefined, latched: false, enabled: true, reason: undefined, preview: "", ...state },
    press: () => { calls.push("press"); }, release: () => { calls.push("release"); },
    toggle: () => { calls.push("toggle"); }, cancel: () => { calls.push("cancel"); },
  };
  return { props, calls };
}

/** Every value a template binds, nested templates, arrays and directives included, in the order they are bound. */
function boundValues(value: unknown): unknown[] {
  if (Array.isArray(value)) return value.flatMap(boundValues);
  if (!value || typeof value !== "object") return [];
  if ("_$litDirective$" in value && "values" in value) return boundValues((value as { values: unknown[] }).values);
  if (!("strings" in value) || !("values" in value)) return [];
  const { strings, values } = value as { strings: readonly string[]; values: unknown[] };
  return values.flatMap((item, index) => [{ before: strings[index] ?? "", item }, ...boundValues(item)]);
}

/** The listener bound to an event of the one template that draws the button. */
function listener(view: unknown, event: string): (event: Record<string, unknown>) => void {
  const bound = boundValues(view).find((entry): entry is { before: string; item: (event: Record<string, unknown>) => void } =>
    typeof entry === "object" && entry !== null && "before" in entry && String((entry as { before: string }).before).endsWith(`@${event}=`));
  assert.ok(bound, `a listener for ${event}`);
  return bound.item;
}

test("the microphone says what it will do in every state, and why when it cannot", async () => {
  const { renderDictateButton } = await import("./home.ts");
  const draw = (state: Partial<Dictation["state"]>, locked = false) => markup(renderDictateButton(dictationProps(state).props, locked)).replace(/\s+/gu, " ");

  const idle = draw({});
  assert.match(idle, /aria-label=Dictate /u);
  assert.match(idle, /data-testid="dictate-button" data-state=idle/u);
  assert.match(idle, /type="button"/u);
  assert.doesNotMatch(idle, /title=/u, "HUI's tooltip, never the browser's");

  const requesting = draw({ phase: "requesting" });
  assert.match(requesting, /aria-label=Stop dictation/u, "a press that is still asking for the microphone can already be undone");
  const recording = draw({ phase: "recording" });
  assert.match(recording, /aria-label=Stop dictation/u);
  assert.match(recording, /data-state=recording/u);
  assert.match(recording, /agent-chat__input-btn--recording/u);
  assert.match(recording, /\?disabled=false/u, "the microphone that is recording can be pressed to stop");

  const transcribing = draw({ phase: "transcribing", enabled: false, reason: "Dictation is turning your recording into text." });
  assert.match(transcribing, /aria-label=Transcribing/u);
  assert.match(transcribing, /\?disabled=true/u);
  assert.match(transcribing, /<span class="btn__spinner"><\/span>/u);
  assert.match(transcribing, /data-hui-tooltip=Dictation is turning your recording into text\./u);

  const unavailable = draw({ enabled: false, reason: "A call is using the microphone." });
  assert.match(unavailable, /aria-label=Dictate /u);
  assert.match(unavailable, /\?disabled=true/u);
  assert.match(unavailable, /<span class="agent-chat__dictate" data-hui-tooltip=A call is using the microphone\.>/u, "the reason sits on a wrapper, because a disabled button gets no hover");
  assert.doesNotMatch(unavailable, /title=/u);

  assert.match(draw({}, true), /\?disabled=true/u, "a send in flight locks it");
  assert.match(draw({ phase: "recording" }, true), /\?disabled=false/u, "but a recording can still be stopped");
  assert.equal(markup(renderDictateButton(undefined)), "", "nothing is drawn where nothing can record");
});

test("holding the microphone records, a key toggles it, and a click after either does not act twice", async () => {
  const { renderDictateButton } = await import("./home.ts");
  const { props, calls } = dictationProps();
  const view = renderDictateButton(props);
  const target = { setPointerCapture: (id: number) => { calls.push(`capture:${id}`); } };
  const event = (extra: Record<string, unknown> = {}) => ({ currentTarget: target, preventDefault: () => { calls.push("default-prevented"); }, ...extra });

  listener(view, "pointerdown")(event({ button: 0, pointerId: 7 }));
  assert.deepEqual(calls.splice(0), ["capture:7", "press"], "the hold starts and the pointer is captured, so sliding off the button keeps it");
  listener(view, "pointerup")(event());
  assert.deepEqual(calls.splice(0), ["release"]);
  listener(view, "click")(event());
  assert.deepEqual(calls.splice(0), ["default-prevented"], "the click that ends a press is its echo");
  listener(view, "pointerdown")(event({ button: 0, pointerId: 7 }));
  listener(view, "pointercancel")(event());
  assert.deepEqual(calls.splice(0), ["capture:7", "press", "release"], "a cancelled pointer lets go too");
  listener(view, "click")(event());
  calls.length = 0;

  listener(view, "pointerdown")(event({ button: 2, pointerId: 7 }));
  assert.deepEqual(calls.splice(0), [], "a secondary mouse button does nothing");

  listener(view, "keydown")(event({ key: " ", repeat: false }));
  assert.deepEqual(calls.splice(0), ["default-prevented", "toggle"], "Space toggles and does not scroll or click");
  listener(view, "keydown")(event({ key: " ", repeat: true }));
  assert.deepEqual(calls.splice(0), ["default-prevented"], "a held key toggles once");
  listener(view, "keyup")(event({ key: " " }));
  assert.deepEqual(calls.splice(0), ["default-prevented"]);
  listener(view, "click")(event());
  assert.deepEqual(calls.splice(0), ["default-prevented"], "the click Space or Enter raises is its echo");
  listener(view, "keydown")(event({ key: "Enter", repeat: false }));
  assert.deepEqual(calls.splice(0), ["default-prevented", "toggle"]);
  listener(view, "click")(event());
  calls.length = 0;
  listener(view, "keydown")(event({ key: "a" }));
  assert.deepEqual(calls.splice(0), [], "other keys are the browser's");

  listener(view, "click")(event());
  assert.deepEqual(calls.splice(0), ["default-prevented", "toggle"], "a bare click, which is how assistive technology activates it, toggles");
});

test("both composers draw the microphone before their send button, with the status line and Escape", async () => {
  const { props, calls } = dictationProps({ phase: "recording" });
  const chat = await renderWorkerSession("idle", { dictation: props });
  assert.ok(chat.indexOf('data-testid="dictate-button"') > 0 && chat.indexOf('data-testid="dictate-button"') < chat.indexOf('aria-label=Send message'), "the chat's microphone is right before Send");
  assert.match(chat, /role="status" data-testid="dictation-status" data-tone=info \?data-empty=false>Recording… release to transcribe</u);
  const launch = await renderWorkerSession("idle", {
    session: undefined, workers: [], directorySuggestions: [], launchModels: [], groups: [], dictation: props,
  });
  assert.ok(launch.indexOf('data-testid="dictate-button"') > 0 && launch.indexOf('data-testid="dictate-button"') < launch.indexOf('aria-label="Start session"'), "New Session's microphone is right before Start");
  assert.match(launch, /data-testid="dictation-status"/u);
  assert.doesNotMatch(await renderWorkerSession("idle", {}), /dictate-button|dictation-status/u, "no microphone where nothing is wired");

  const status = (state: Partial<Dictation["state"]>) => renderWorkerSession("idle", { dictation: dictationProps(state).props });
  assert.match(await status({ phase: "recording", latched: true }), />Recording… press again to transcribe</u);
  assert.match(await status({ phase: "requesting" }), />Opening the microphone…</u);
  assert.match(await status({ phase: "transcribing", enabled: false }), />Transcribing…</u);
  assert.match(await status({ phase: "error", error: "No speech was heard. Try again." }), /data-tone=error \?data-empty=false>No speech was heard\. Try again\.</u);
  assert.match(await status({}), /data-testid="dictation-status" data-tone=info \?data-empty=true></u, "idle draws an empty line, so a screen reader hears the first one");
  const preview = await status({ phase: "recording", preview: "hello there, this is provisional" });
  assert.match(preview, /data-testid="dictation-preview">hello there, this is provisional</u, "the words heard so far show above the composer while recording");
  assert.match(preview, /role="status"/u);

  // Escape in the composer cancels before the editor reads it, and only while dictation is doing something.
  const { renderHome } = await import("./home.ts");
  const view = renderHome(await workerSession("idle", { dictation: props }) as unknown as import("./home.ts").HomeProps);
  const escape = boundValues(view).map((entry) => (entry as { item: unknown }).item)
    .find((item): item is { capture: boolean; handleEvent: (event: Record<string, unknown>) => void } => typeof item === "object" && item !== null && "handleEvent" in item);
  assert.ok(escape?.capture, "a capturing keydown listener on the composer");
  const key = (name: string) => ({ key: name, preventDefault: () => { calls.push("default-prevented"); }, stopPropagation: () => { calls.push("stopped"); } });
  escape.handleEvent(key("a"));
  assert.deepEqual(calls.splice(0), []);
  escape.handleEvent(key("Escape"));
  assert.deepEqual(calls.splice(0), ["default-prevented", "stopped", "cancel"]);
  const idle = renderHome(await workerSession("idle", { dictation: dictationProps().props }) as unknown as import("./home.ts").HomeProps);
  const idleEscape = boundValues(idle).map((entry) => (entry as { item: unknown }).item)
    .find((item): item is { handleEvent: (event: Record<string, unknown>) => void } => typeof item === "object" && item !== null && "handleEvent" in item);
  idleEscape?.handleEvent(key("Escape"));
  assert.deepEqual(calls.splice(0), [], "an idle Escape is the editor's own");
});

/* ── the composer's rewrite button ──────────────────────────────────────── */

/** The rewrite's own markup, whitespace collapsed the way `renderWorkerSession` does it. */
function rewriteMarkup(value: unknown): string {
  return markup(value).replace(/\s+/gu, " ");
}

test("the rewrite button is a real button that names itself, rests while it works and says so out loud", async () => {
  const { renderRewriteDraftButton } = await import("../components/rewrite-draft-button.ts");
  const draw = (state: { phase: "idle" | "running" | "applied" | "failed"; error?: string }, options: { hasDraft: boolean; locked?: boolean }) =>
    rewriteMarkup(renderRewriteDraftButton(state, { ...options, onRewrite: () => {} }));

  assert.equal(draw({ phase: "idle" }, { hasDraft: false }), "", "a draft that trims to empty draws no button at all");

  const idle = draw({ phase: "idle" }, { hasDraft: true });
  assert.match(idle, /<span class="agent-chat__rewrite" data-hui-tooltip=Rewrite this prompt with the utility model>/u, "the wrapper carries HUI's tooltip");
  assert.match(idle, /<button type="button" class="agent-chat__input-btn agent-chat__input-btn--rewrite" data-testid="rewrite-draft-button" data-state=idle aria-label=Rewrite this prompt with the utility model/u);
  assert.match(idle, /aria-disabled=false aria-busy=false/u);
  assert.match(idle, /\?disabled=false/u);
  assert.doesNotMatch(idle, /title=/u, "HUI's tooltip, never the browser's");
  assert.match(idle, /<span class="sr-only" role="status" aria-live="polite"><\/span>/u, "the polite line is always drawn, so its first change is announced");
  assert.match(idle, /agent-chat__input-btn--rewrite"[^>]*> <svg /u, "an icon from the repo's own set, not a new drawing");

  const running = draw({ phase: "running" }, { hasDraft: true });
  assert.match(running, /data-state=running/u);
  assert.match(running, /\?disabled=true/u, "the element stays, resting while it works");
  assert.match(running, /aria-disabled=true/u);
  assert.match(running, /aria-busy=true/u);
  assert.match(running, /<span class="hui-orbit" aria-hidden="true" data-testid="rewrite-orbit"><i><\/i><i><\/i><i><\/i><\/span>/u);
  assert.match(running, /<span class="sr-only" role="status" aria-live="polite">Rewriting your prompt…<\/span>/u);
  assert.doesNotMatch(running, /<svg /u, "the orbit replaces the pencil in the same box");

  for (const locked of [draw({ phase: "idle" }, { hasDraft: true, locked: true }), draw({ phase: "failed", error: "no" }, { hasDraft: true, locked: true })]) {
    assert.match(locked, /\?disabled=true/u, "a send, a start or a booting chat rests the button");
    assert.match(locked, /aria-disabled=true/u);
  }
  assert.equal(await (async () => rewriteMarkup(renderRewriteDraftButton(undefined, { hasDraft: true })))(), "", "nothing is drawn where nothing is wired");
});

test("the rewrite's two cards are the composer's neighbour cards: Undo for a rewrite that landed, Retry and the message for one that failed", async () => {
  const { renderRewriteNotice } = await import("../components/rewrite-draft-button.ts");
  const calls: string[] = [];
  const handlers = { onUndo: () => calls.push("undo"), onRetry: () => calls.push("retry") };

  assert.equal(markup(renderRewriteNotice({ phase: "idle" }, handlers)), "", "no card while it is idle");
  assert.equal(markup(renderRewriteNotice({ phase: "running" }, handlers)), "", "no card while it works");

  const appliedView = renderRewriteNotice({ phase: "applied" }, handlers);
  const applied = rewriteMarkup(appliedView);
  assert.match(applied, /class="chat-composer-neighbor-card chat-composer-neighbor-card--info chat-composer-rewrite-notice"/u);
  assert.match(applied, /<strong>Prompt rewritten<\/strong>/u);
  assert.match(applied, /<button type="button" class="btn btn--sm chat-composer-rewrite-notice__action" @click=[^>]*>Undo<\/button>/u);
  listener(appliedView, "click")({});
  assert.deepEqual(calls.splice(0), ["undo"]);

  const failedView = renderRewriteNotice({ phase: "failed", error: "Choose a utility model in Settings → Models before rewriting a prompt." }, handlers);
  const failed = rewriteMarkup(failedView);
  assert.match(failed, /class="chat-composer-neighbor-card chat-composer-neighbor-card--danger chat-composer-rewrite-notice"/u);
  assert.match(failed, /role="alert"/u);
  assert.match(failed, /Choose a utility model in Settings → Models before rewriting a prompt\./u, "the gateway's sentence reaches the card verbatim");
  assert.match(failed, /<button type="button" class="btn btn--sm chat-composer-rewrite-notice__action" @click=[^>]*>Retry<\/button>/u);
  listener(failedView, "click")({});
  assert.deepEqual(calls.splice(0), ["retry"]);
});

test("both composers draw the rewrite button in their action row, and neither draws one the draft cannot use", async () => {
  const chat = await renderWorkerSession("idle", { promptRewrite: { phase: "idle" } });
  const button = chat.indexOf('data-testid="rewrite-draft-button"');
  assert.ok(button > 0, "the chat composer draws it");
  assert.match(chat, /data-hui-tooltip=Rewrite this prompt with the utility model/u);
  assert.ok(button < chat.indexOf("aria-label=Send message"), "it sits in the action row before the primary button");
  assert.doesNotMatch(chat, /chat-composer-rewrite-notice/u, "an idle rewrite draws no card");

  const launch = await renderWorkerSession("idle", {
    session: undefined, workers: [], directorySuggestions: [], launchModels: [], groups: [], promptRewrite: { phase: "idle" },
  });
  const launchButton = launch.indexOf('data-testid="rewrite-draft-button"');
  assert.ok(launchButton > 0, "New Session's own row draws it too");
  assert.ok(launchButton < launch.indexOf('aria-label="Start session"'), "right before Start");

  assert.doesNotMatch(await renderWorkerSession("idle", { draft: "   \n ", promptRewrite: { phase: "idle" } }), /rewrite-draft-button/u, "nothing to rewrite, no button");
  assert.doesNotMatch(await renderWorkerSession("idle"), /rewrite-draft-button/u, "and nothing where nothing is wired");
});

test("the chat shows a working rewrite, its Undo card and its failure card where the composer's other notices sit", async () => {
  const running = await renderWorkerSession("idle", { promptRewrite: { phase: "running" } });
  assert.match(running, /data-state=running/u);
  assert.match(running, /aria-busy=true/u);
  assert.match(running, /\?disabled=true/u, "a running rewrite cannot be asked twice");
  assert.match(running, /<span class="hui-orbit" aria-hidden="true" data-testid="rewrite-orbit"><i><\/i><i><\/i><i><\/i><\/span>/u, "the working rewrite draws the shared orbit inside its button");
  assert.match(running, /aria-live="polite">Rewriting your prompt…<\/span>/u);
  assert.doesNotMatch(running, /chat-composer-rewrite-notice/u, "a running rewrite draws no card yet");

  const applied = await renderWorkerSession("idle", { promptRewrite: { phase: "applied" } });
  assert.match(applied, /class="chat-composer-neighbor-card chat-composer-neighbor-card--info chat-composer-rewrite-notice"/u);
  assert.match(applied, />Prompt rewritten</u);
  assert.match(applied, />Undo<\/button>/u);
  assert.ok(applied.indexOf("chat-composer-rewrite-notice") < applied.indexOf("<form class=\"agent-chat__input"), "the card sits above the composer it belongs to");

  const REFUSAL = "Choose a utility model in Settings → Models before rewriting a prompt.";
  const failed = await renderWorkerSession("idle", { promptRewrite: { phase: "failed", error: REFUSAL } });
  assert.match(failed, /class="chat-composer-neighbor-card chat-composer-neighbor-card--danger chat-composer-rewrite-notice"/u);
  assert.match(failed, /role="alert"/u);
  assert.match(failed, /Choose a utility model in Settings → Models before rewriting a prompt\./u);
  assert.match(failed, />Retry<\/button>/u);

  const launch = await renderWorkerSession("idle", {
    session: undefined, workers: [], directorySuggestions: [], launchModels: [], groups: [], promptRewrite: { phase: "applied" },
  });
  assert.match(launch, />Prompt rewritten</u, "New Session's composer offers the same Undo");
});

/* ── Send to Factory ──────────────────────────────────────────────────────── */

const plain = (html: string): string => html.replaceAll('"', "");

test("the chat header omits Send to Factory (replaced by Start Factory task on followups)", async () => {
  const send = {
    enabled: true, phase: "idle", draft: { title: "", spec: "", group: "default", pipeline: "", pool: "" }, error: "", notice: undefined,
    onSend: () => {}, onRetry: () => {}, onUndo: () => {}, onDismissNotice: () => {},
  };
  const open = plain(await renderWorkerSession("idle", { factorySend: send }));
  const header = open.slice(open.indexOf("data-testid=chat-header"), open.indexOf("data-testid=transcript"));
  assert.doesNotMatch(header, /data-testid=send-to-factory-button/u, "Send to Factory moved off the chat header onto followups");
  assert.doesNotMatch(open, /send-to-factory-notice/u, "an idle send draws no notice");
});

test("the Send to Factory notice says which phase it is in and offers only the actions that phase has", async () => {
  const send = (phase: string, extra: Record<string, unknown> = {}) => ({
    enabled: true, phase, draft: { title: "Draft", spec: "Do it", group: "default", pipeline: "", pool: "" }, error: "", notice: undefined,
    onSend: () => {}, onRetry: () => {}, onUndo: () => {}, onDismissNotice: () => {}, ...extra,
  });
  const drafting = plain(await renderWorkerSession("idle", { factorySend: send("drafting") }));
  assert.match(drafting, /data-testid=send-to-factory-notice data-phase=drafting/u);
  assert.match(drafting, /Drafting the spec…/u);
  assert.match(drafting, /role=status aria-live=polite/u);

  const ready = plain(await renderWorkerSession("idle", { factorySend: send("ready") }));
  assert.match(ready, /Draft ready\. Review and launch it\./u);
  assert.match(ready, /data-testid=send-to-factory-undo/u, "Undo closes the dialog and writes nothing");
  assert.doesNotMatch(ready, /send-to-factory-retry/u);

  const launched = plain(await renderWorkerSession("idle", { factorySend: send("launched", { notice: { kind: "launched", message: "Lane started: Ship the inbox", undoLabel: "Undo", dismissLabel: "Dismiss" } }) }));
  assert.match(launched, /Lane started: Ship the inbox/u);
  assert.match(launched, /send-to-factory-undo/u);
  assert.match(launched, /send-to-factory-dismiss/u);

  const failed = plain(await renderWorkerSession("idle", { factorySend: send("failed", { error: "Could not draft: no transcript yet" }) }));
  assert.match(failed, /data-testid=send-to-factory-notice data-phase=failed/u);
  assert.match(failed, /role=alert aria-live=assertive/u, "a failure is announced as one");
  assert.match(failed, /Could not draft: no transcript yet/u);
  assert.match(failed, /data-testid=send-to-factory-retry[\s\S]{0,60}?>Retry</u);
});

test("two cards on different models each keep their own model object across renders", async () => {
  const { namedModelOf } = await import("./home.ts");
  const opus = { provider: "anthropic", id: "claude-opus-4-5", name: "Opus 4.5", thinkingLevels: ["low", "high"] };
  const sonnet = { provider: "anthropic", id: "claude-sonnet-4-5", name: "Sonnet 4.5", thinkingLevels: ["low", "high"] };
  const firstOpus = namedModelOf(opus);
  const firstSonnet = namedModelOf(sonnet);
  assert.deepEqual(firstOpus, { provider: "anthropic", name: "Opus 4.5" }, "only the provider and the name are handed on");
  assert.deepEqual(firstSonnet, { provider: "anthropic", name: "Sonnet 4.5" });
  // Interleaved renders, and a fresh snapshot object for the same model: the same identity comes back.
  for (let render = 0; render < 3; render += 1) {
    assert.equal(namedModelOf({ ...opus }), firstOpus, "the same model keeps its object even from a new snapshot");
    assert.equal(namedModelOf({ ...sonnet }), firstSonnet);
  }
  assert.notEqual(firstOpus, firstSonnet, "two different models never share an object");
  assert.equal(namedModelOf(undefined), undefined);
  // The cache is bounded: naming more models than it holds never grows without end.
  for (let index = 0; index < 40; index += 1) namedModelOf({ provider: "fixture", id: `model-${index}`, name: `Model ${index}` });
  const newest = namedModelOf({ provider: "fixture", id: "model-39", name: "Model 39" });
  assert.equal(namedModelOf({ provider: "fixture", id: "model-39", name: "Model 39" }), newest, "the newest model keeps its identity");
  assert.notStrictEqual(namedModelOf(opus), firstOpus, "a model dropped from the bounded cache is rebuilt, not kept for ever");
});

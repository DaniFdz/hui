/**
 * The minimized call's strip (src/views/bot-voice.ts): the bot's face and the call's status on its first line, the
 * newest thing said on its second, drawn from a real `LiveCall` driven by a scripted platform — the same seam the call
 * itself is tested through (src/lib/voice/live-call.test.ts). The full call view keeps both sides' captions.
 */
import assert from "node:assert/strict";
import { test } from "vitest";

import { initialLiveCallState, LiveCall, type LiveCallPlatform, type LiveConnectionHandlers } from "../lib/voice/live-call.ts";
import { renderCallBar, renderCallView, type CallViewProps } from "./bot-voice.ts";

/* ── a platform that answers like ChatGPT's route, without audio ── */

/** A turn as GPT-Live's route sends it: the user's words, then the bot's. */
const USER_TURN = '{"type":"turn.created","turn":{"id":"turn_U1","role":"user","transcript":" What is on my calendar"}}';
const BOT_TURN = '{"type":"turn.created","turn":{"id":"turn_A1","role":"assistant","transcript":" Two things: the standup at nine."}}';

function platform() {
  let handlers: LiveConnectionHandlers | undefined;
  let voiceLevel = 0;
  let micLevel = 0;
  const timers = new Set<{ at: number; callback: () => void; every?: number }>();
  let now = 1_000;
  const live: LiveCallPlatform = {
    openMicrophone: async () => ({ setEnabled: () => undefined, level: () => micLevel, close: () => undefined }),
    connect: async (_microphone, connectionHandlers) => {
      handlers = connectionHandlers;
      return {
        callId: "call-1", voice: "cove",
        send: () => true,
        level: () => voiceLevel,
        setSpeakerMuted: () => undefined,
        close: () => undefined,
      };
    },
    delegate: () => new Promise<never>(() => undefined),
    waitTask: () => new Promise<never>(() => undefined),
    writeLines: async () => undefined,
    heartbeat: async () => undefined,
    end: async () => undefined,
    setTimer: (callback, ms) => { const timer = { at: now + ms, callback }; timers.add(timer); return () => timers.delete(timer); },
    setInterval: (callback, ms) => { const timer = { at: now + ms, callback, every: ms }; timers.add(timer); return () => timers.delete(timer); },
    now: () => now,
  };
  return {
    live,
    /** The samples the call takes on its next reading: the bot's voice playing, the microphone hearing speech. */
    hear: (level: number) => { micLevel = level; },
    speak: (level: number) => { voiceLevel = level; },
    advance: (ms: number) => {
      const until = now + ms;
      for (;;) {
        const next = [...timers].filter((timer) => timer.at <= until).sort((a, b) => a.at - b.at)[0];
        if (!next) break;
        now = next.at;
        if (next.every) next.at += next.every;
        else timers.delete(next);
        next.callback();
      }
      now = until;
    },
    open: () => handlers!.onOpen(),
    message: (raw: string) => handlers!.onMessage(raw),
  };
}

/* ── reading a lit template without a browser ── */

/** A template flattened to the markup it describes, its own child templates included. */
function markup(value: unknown): string {
  if (Array.isArray(value)) return value.map(markup).join("");
  if (value && typeof value === "object" && "strings" in value && "values" in value) {
    const template = value as { strings: readonly string[]; values: readonly unknown[] };
    return template.strings.map((part, index) => part + (index < template.values.length ? markup(template.values[index]) : "")).join("");
  }
  if (value === undefined || value === null) return "";
  return String(value);
}

const BOT = { id: "bot-1", name: "Juno", title: "Research bot", avatar: undefined } as unknown as CallViewProps["bot"];

function props(state: CallViewProps["state"], levels: { mic?: number; voice?: number } = {}): CallViewProps {
  return {
    bot: BOT, state, now: state.startedAt + 75_000, summarizing: false,
    micLevel: () => levels.mic ?? 0, voiceLevel: () => levels.voice ?? 0,
    onToggleMic: () => undefined, onToggleSpeaker: () => undefined, onMinimize: () => undefined,
    onExpand: () => undefined, onHangUp: () => undefined, onClose: () => undefined,
  };
}

const card = (state: CallViewProps["state"], levels?: { mic?: number; voice?: number }) => markup(renderCallView(props(state, levels)));

test("the strip keeps the bot's face, its status and the newest words said, while the chat stays under it", async () => {
  const fixture = platform();
  const call = new LiveCall(fixture.live, { botName: "Juno" });
  await call.start();
  fixture.open();

  // Nothing said yet: the first line carries the status, the second line says how to start.
  const quiet = markup(renderCallBar({ ...props(call.state), floating: false }));
  assert.match(quiet, /aria-label="?Call with Juno, minimized/u);
  assert.match(quiet, /class="bot-call-bar__pulse"/u, "the bar keeps its live dot");
  assert.match(quiet, /Juno/u, "the bot's name and, beside it, its face");
  assert.match(quiet, /hui-bot-face/u, "the strip draws the bot's face");
  assert.match(quiet, /<span class="bot-call-bar__status">Listening<\/span>/u);
  assert.match(quiet, /<time class="bot-call-bar__time">1:15<\/time>/u);
  assert.match(quiet, /<p class="bot-call-bar__caption" data-empty="?true"? aria-live="polite">Talk whenever you like; you can interrupt.<\/p>/u);

  // The bot speaks: its newest line is the strip's caption, in the same reading the full view keeps.
  fixture.message(BOT_TURN);
  fixture.speak(0.8);
  fixture.advance(50);
  assert.equal(call.state.phase, "speaking");
  const speaking = markup(renderCallBar({ ...props(call.state), floating: true }));
  assert.match(speaking, /<span class="bot-call-bar__status">Speaking<\/span>/u);
  assert.match(speaking, /<p class="bot-call-bar__caption" data-empty="?false"? aria-live="polite">Two things: the standup at nine.<\/p>/u);
  assert.match(speaking, /class="bot-call-bar bot-call-bar--floating"/u);
  assert.doesNotMatch(speaking, /Talk whenever you like/u, "the newest words replace the hint");

  // The operator talks over it: their own words become the newest caption.
  fixture.speak(0);
  fixture.advance(600);
  fixture.hear(0.8);
  fixture.advance(50);
  fixture.message(USER_TURN);
  assert.equal(call.state.phase, "hearing");
  const hearing = markup(renderCallBar({ ...props(call.state), floating: false }));
  assert.match(hearing, /<span class="bot-call-bar__status">Hearing you…<\/span>/u);
  assert.match(hearing, /<p class="bot-call-bar__caption" data-empty="?false"? aria-live="polite">What is on my calendar<\/p>/u);

  // The full view stays: both sides, each under its own name.
  const view = card(call.state);
  assert.match(view, /<span class="bot-call__speaker">You<\/span>/u);
  assert.match(view, /What is on my calendar/u);
  assert.match(view, /Two things: the standup at nine\./u);
});

test("the strip's caption falls back to the other side and stays empty before anything is said", () => {
  const strip = (over: Partial<CallViewProps["state"]>) => markup(renderCallBar({ ...props({ ...initialLiveCallState(1_000), ...over }), floating: false }));
  // The operator's last words stay readable while the call goes on thinking, until the bot answers.
  assert.match(strip({ phase: "thinking", you: "What is on my calendar", bot: "" }), /What is on my calendar/u);
  assert.match(strip({ phase: "listening", you: "", bot: "Anything else?" }), /Anything else\?/u);
  assert.match(strip({ phase: "connecting", you: "", bot: "" }), /Talk whenever you like; you can interrupt\./u);
  assert.match(strip({ phase: "failed", you: "", bot: "", error: "The microphone was refused." }), /The microphone was refused\./u, "a failed call says why");
  assert.doesNotMatch(strip({ phase: "failed", you: "", bot: "" }), /Talk whenever you like/u);
  // A call that failed offers no microphone to mute, only the way to hang it up.
  assert.doesNotMatch(strip({ phase: "failed", you: "", bot: "", error: "The microphone was refused." }), /Mute microphone/u);
  assert.match(strip({ phase: "failed", you: "", bot: "", error: "The microphone was refused." }), /Hang up/u);
  assert.match(strip({ phase: "listening" }), /Mute microphone/u);
});

test("the card heads the bot's call with its mark and name, counts the caller's turns, and measures the pause", async () => {
  const fixture = platform();
  const call = new LiveCall(fixture.live, { botName: "Juno" });
  await call.start();
  fixture.open();

  // Before a turn: the row says what this is, both sides' hints stand, and nothing has been measured.
  const quiet = card(call.state);
  assert.match(quiet, /<h2 class="bot-call__title">Juno<\/h2>/u, "the bot's name is the card's heading");
  assert.match(quiet, /<p class="bot-call__turn">\s*<span>Voice call<\/span>\s*<span class="bot-call__status"[^>]*>Listening<\/span>/u);
  assert.match(quiet, /role="status"[^>]*>Listening</u, "the status stays in text");
  assert.match(quiet, /aria-label="?Call time 1:15/u);
  assert.match(quiet, /Talk whenever you like; you can interrupt\./u);
  assert.match(quiet, /<hui-call-lanes /u);
  assert.doesNotMatch(quiet, /voice to voice/u, "no pause shows before one was measured");

  // The caller talks, stops, and the bot answers 550 ms later: the card counts the turn and shows the pause.
  fixture.message(USER_TURN);
  fixture.hear(0.8);
  fixture.advance(1_000);
  fixture.hear(0);
  fixture.advance(500);
  fixture.speak(0.8);
  fixture.advance(50);
  assert.equal(call.state.pauseMs, 550, "the pause is measured, not estimated");
  const answered = card(call.state, { voice: 0.8 });
  assert.match(answered, /<span>Turn 1<\/span>/u);
  assert.match(answered, /role="status"[^>]*>Speaking</u);
  assert.match(answered, /<span class="bot-call__latency-value">550 ms<\/span>[^]*voice to voice/u);
  assert.match(answered, /P50 550 ms/u, "a call with one pause has it for its median");
});

import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test, vi } from "vitest";
import type { HuiQuestion } from "./live-sessions.ts";
import type { SessionRecord } from "./sessions.ts";

// The registry path is read once, at import time, so the throwaway home has to be in place before the module is loaded.
process.env["XDG_CONFIG_HOME"] = await mkdtemp(join(tmpdir(), "hui-views-"));

const { boundedText, createSessionViews, questionView, runFailureMessage, transcriptRunFailed, withFactoryChiefMarker } = await import("./views.ts");
const { liveSessions } = await import("./live-sessions.ts");

afterEach(() => vi.restoreAllMocks());

const creator = { id: "bot-1", handle: "ada", name: "Ada" };
const otherBot = { id: "bot-2", handle: "grace", name: "Grace" };
const roster = [creator, otherBot];
const views = createSessionViews({
  bots: () => ({
    identity: (botId: string) => roster.find((bot) => bot.id === botId),
    byHandle: (handle: string) => roster.find((bot) => bot.handle === handle),
  }),
  botRegistry: { list: async () => [] },
  pullRequestStatuses: () => ({ view: (ref) => ref }),
  jiraIssues: () => [],
  watchers: () => ({ list: () => [] }),
});

const now = new Date(0).toISOString();
function record(id: string, patch: Partial<SessionRecord> = {}): SessionRecord {
  return { id, title: id, group: "", cwd: tmpdir(), tool: "pi", createdAt: now, updatedAt: now, ...patch };
}

/** HUI's own pending questions, handed to the one session the tests ask about. */
const pending: HuiQuestion[] = [];
liveSessions.setHuiQuestionProvider((id) => id === "waiting" ? pending : []);

test("a view marks the run a conversation ends with when its last entry is that failure", () => {
  assert.equal(transcriptRunFailed([]), false);
  assert.equal(transcriptRunFailed([
    { kind: "message", role: "user", text: "take the coverage" },
    { kind: "message", role: "assistant", text: "done" },
  ]), false);
  assert.equal(transcriptRunFailed([
    { kind: "message", role: "user", text: "take the coverage" },
    { kind: "error", message: "API key auth failed for provider ai-gw-logical" },
  ]), true, "a failed model call leaves its error behind the turn that asked for it");
  assert.equal(transcriptRunFailed([
    { kind: "error", message: "provider failed" },
    { kind: "compaction", summary: "what was said", tokensBefore: 900 },
  ]), true, "a compaction after the failure still ends the conversation with it");
  assert.equal(transcriptRunFailed([
    { kind: "error", message: "provider failed" },
    { kind: "message", role: "user", text: "try again" },
    { kind: "message", role: "assistant", text: "done" },
  ]), false, "the next turn that answers replaces the failure");
});

test("a waiting session carries its question id, method and title, without the message body", () => {
  pending.splice(0, pending.length, {
    id: "secret-1", method: "secret", title: "Paste the  API\nkey", message: "the card's body stays out of the list",
  });
  const view = views.toView(record("waiting"), "waiting");
  assert.deepEqual(view.question, { id: "secret-1", method: "secret", title: "Paste the API key" });
  assert.equal("failure" in view, false);
  pending.length = 0;
});

test("only a select question carries options", () => {
  assert.deepEqual(questionView({ id: "pick", method: "select", title: "Which branch?", options: ["main", "release/2"] }), {
    id: "pick", method: "select", title: "Which branch?", options: ["main", "release/2"],
  });
  assert.deepEqual(questionView({ id: "confirm", method: "confirm", title: "Proceed?", message: "body" }), {
    id: "confirm", method: "confirm", title: "Proceed?",
  }, "a method without choices carries no options, even an empty array");
});

test("a question's title and options are bounded, and whitespace runs collapse", () => {
  assert.equal(questionView({ id: "input", method: "input", title: "Pick\n\n  one\tthing" }).title, "Pick one thing");
  assert.equal(boundedText("x".repeat(200), 200), "x".repeat(200), "text at the cap is kept whole");
  assert.equal(boundedText("abc def ghi", 8), "abc def…", "a word ending at the cap is kept");
  assert.equal(boundedText("abcdefghij", 8), "abcdefg…", "a single word is cut at the cap");
  const view = questionView({
    id: "many",
    method: "select",
    title: `Which ${"branch ".repeat(60)}now?`,
    options: Array.from({ length: 12 }, (_, index) => `${index} ${"word ".repeat(40)}`),
  });
  assert.ok(view.title.length <= 200);
  assert.ok(view.title.endsWith("…"));
  assert.equal("options" in view, false, "a list holding an option over 120 characters sends none, so no button renames a choice");
});

test("a select's options are sent exactly as the runtime offered them, and a list holding a long one sends none", () => {
  const exact = ["main  and  release", "one\ntwo", "tab\there", "x".repeat(120)];
  assert.deepEqual(questionView({ id: "pick", method: "select", title: "Which branch?", options: exact }).options, exact,
    "double spaces, newlines, tabs and an option at the cap come back byte for byte");

  const nine = Array.from({ length: 9 }, (_, index) => `choice ${index}`);
  assert.deepEqual(questionView({ id: "nine", method: "select", title: "Which?", options: nine }).options, nine.slice(0, 8),
    "a short list is cut at eight options, each one whole");

  const long = questionView({ id: "long", method: "select", title: "Which?", options: ["short", "y".repeat(120) + "z"] });
  assert.deepEqual(long, { id: "long", method: "select", title: "Which?" }, "one 121-character option leaves the whole list out");

  assert.equal(questionView({ id: "title", method: "select", title: "x".repeat(240), options: [] }).title.length, 200,
    "the title stays bounded by cutting it to 200 characters");
  assert.equal(questionView({ id: "title", method: "input", title: "x".repeat(240) }).title, "x".repeat(199) + "…",
    "a cut title ends in an ellipsis");
  const failure = runFailureMessage([{ kind: "error", message: `provider failed ${"no ".repeat(200)}` }]);
  assert.ok(failure && failure.length <= 240 && failure.endsWith("…"), "and a failure keeps its own 240-character bound");
});

test("a failed run carries its last error message, bounded", () => {
  assert.equal(runFailureMessage([
    { kind: "message", role: "user", text: "go" },
    { kind: "error", message: "first failure" },
    { kind: "message", role: "assistant", text: "retrying" },
    { kind: "error", message: "last   failure" },
  ]), "last failure");
  const long = runFailureMessage([{ kind: "error", message: `provider   failed\n${"no ".repeat(200)}` }]);
  assert.ok(long);
  assert.ok(long.length <= 240);
  assert.ok(long.startsWith("provider failed"));
  assert.ok(long.endsWith("…"));
  assert.equal(runFailureMessage([{ kind: "message", role: "assistant", text: "done" }], "runtime reported it"), "runtime reported it",
    "a live run without an error entry in its transcript names its own failure");
});

test("a failed session view carries its failure, and a healthy one carries neither field", () => {
  vi.spyOn(liveSessions, "transcript").mockReturnValue([
    { kind: "message", role: "user", text: "go" },
    { kind: "error", message: "provider   said\nno" },
  ]);
  const failed = views.toView(record("failed"), "error");
  assert.equal(failed.runFailed, true);
  assert.equal(failed.failure, "provider said no");
  vi.restoreAllMocks();

  const healthy = views.toView(record("healthy"), "idle");
  assert.equal("question" in healthy, false);
  assert.equal("failure" in healthy, false);
  assert.equal("runFailed" in healthy, false);
});

test("a session view names the bot that started it, and only while that bot exists", () => {
  const made = views.toView(record("made", { lead: true, createdByBot: creator.id }), "idle");
  assert.deepEqual(made.createdBy, creator);
  assert.equal("bot" in made, false, "a session a bot started is not that bot's forever chat");

  const gone = views.toView(record("gone", { createdByBot: "deleted-bot" }), "idle");
  assert.equal("createdBy" in gone, false, "a creator bot outside the registry leaves an ordinary session");

  // The record holds both fields, as a bot may create its own forever chat: the bot field is what omits the creator,
  // so the same creator id on a record without one still reports it.
  const own = views.toView(record("own-chat", { bot: creator.id, createdByBot: creator.id }), "idle");
  assert.deepEqual(own.bot, creator);
  assert.equal("createdBy" in own, false, "a bot's own chat carries its bot, never a creator");
  const startedBySameBot = views.toView(record("started", { createdByBot: creator.id }), "idle");
  assert.deepEqual(startedBySameBot.createdBy, creator, "the same creator id without a bot field is still reported");
});

test("a lead with no createdByBot is credited from its first prompt's bot tag", () => {
  vi.spyOn(liveSessions, "transcript").mockReturnValue([
    { kind: "message", role: "user", text: "[from @ada] take over this pull request" },
    { kind: "message", role: "assistant", text: "on it" },
  ]);
  const legacy = views.toView(record("legacy-lead", { lead: true }), "idle");
  assert.deepEqual(legacy.createdBy, creator, "a lead that predates createdByBot is still credited, read from its transcript");
});

test("createdByBot wins over a tagged first message for a different bot", () => {
  vi.spyOn(liveSessions, "transcript").mockReturnValue([
    { kind: "message", role: "user", text: "[from @grace] take over this pull request" },
  ]);
  const view = views.toView(record("authoritative", { lead: true, createdByBot: creator.id }), "idle");
  assert.deepEqual(view.createdBy, creator, "the stored createdByBot is authoritative; the tag in the transcript never overrides it");
});

test("a bot's own chat never gets a derived creator, even with a tagged first message", () => {
  vi.spyOn(liveSessions, "transcript").mockReturnValue([
    { kind: "message", role: "user", text: "[from @grace] hello" },
  ]);
  const view = views.toView(record("own-chat-legacy", { lead: true, bot: creator.id }), "idle");
  assert.deepEqual(view.bot, creator);
  assert.equal("createdBy" in view, false, "the bot field, not the transcript tag, decides a bot's own chat");
});

test("an ordinary (non-lead) session is never credited from a tagged first message", () => {
  vi.spyOn(liveSessions, "transcript").mockReturnValue([
    { kind: "message", role: "user", text: "[from @ada] take over this pull request" },
  ]);
  const view = views.toView(record("not-a-lead"), "idle");
  assert.equal("createdBy" in view, false, "derivation only applies to a create_session lead");
});

test("a lead tagged with a handle outside the roster gets no derived creator", () => {
  vi.spyOn(liveSessions, "transcript").mockReturnValue([
    { kind: "message", role: "user", text: "[from @nobody] take over this pull request" },
  ]);
  const view = views.toView(record("unknown-handle", { lead: true }), "idle");
  assert.equal("createdBy" in view, false, "an unknown handle leaves an ordinary session, like a deleted createdByBot");
});

test("a lead whose first message carries no bot tag gets no derived creator", () => {
  vi.spyOn(liveSessions, "transcript").mockReturnValue([
    { kind: "message", role: "user", text: "Take over this pull request please." },
  ]);
  const plain = views.toView(record("plain-text", { lead: true }), "idle");
  assert.equal("createdBy" in plain, false, "plain operator text carries no tag");

  vi.spyOn(liveSessions, "transcript").mockReturnValue([
    { kind: "message", role: "user", text: "  [from @ada] a tag padded with leading whitespace does not match" },
  ]);
  const malformed = views.toView(record("malformed-tag", { lead: true }), "idle");
  assert.equal("createdBy" in malformed, false, "a malformed, whitespace-prefixed tag is not a match");
});

test("a goal with a full attempt log keeps its payload bounded", () => {
  const at = "2026-10-28T10:00:00.000Z";
  // The worst case the schema allows: the longest objective and note a goal may carry, the longest metric label and
  // unit, and fifty attempts each at its own text bounds. Nothing here is shrunk to keep the bound.
  const goal: NonNullable<SessionRecord["goal"]> = {
    objective: "o".repeat(2_000), status: "active",
    createdAt: at, updatedAt: at, continuations: 0, note: "g".repeat(2_000),
    metric: { label: "m".repeat(80), unit: "u".repeat(8), direction: "higher" },
    attempts: Array.from({ length: 50 }, (_, index) => ({
      n: index + 1, hypothesis: "h".repeat(200), value: 1_234.5678,
      decision: index === 0 ? "baseline" as const : "kept" as const, at, note: "n".repeat(200), commit: "c".repeat(40),
    })),
  };
  const view = views.toView(record("long-goal", { goal }), "idle");
  assert.equal(view.goal?.attempts?.length, 50, "the baseline plus the newest 49 attempts all reach the view");
  const bytes = Buffer.byteLength(JSON.stringify(view), "utf8");
  // Worst case measures 32,283 bytes; the bound rounds it up and leaves room for the machine's own paths.
  assert(bytes < 33_000, "a full attempt log still fits one session view");
});

test("a lane leader's view names its lane, and General Chief's conversation carries the Factory's own marker", () => {
  const lane = record("lane-leader", { factoryLane: "lane-7" });
  assert.equal(views.toView(lane, "idle").factoryLane, "lane-7", "a lane leader's view names the lane it leads");
  assert.equal("factoryLane" in views.toView(record("ordinary"), "idle"), false, "an ordinary session leads no lane");
  const chief = views.toView(record("chief"), "idle");
  assert.equal(withFactoryChiefMarker(chief, "chief").factoryChief, true, "the conversation the record names is marked");
  assert.equal("factoryChief" in withFactoryChiefMarker(chief, "another"), false, "no other conversation is marked");
  assert.equal("factoryChief" in withFactoryChiefMarker(chief, undefined), false, "a gateway with no Chief record marks none");
});

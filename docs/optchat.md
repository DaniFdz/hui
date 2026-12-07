# OptChat memory

[OptChat](https://gist.github.com/VictorTaelin/91837951a5ce5b38f341ec1ba1df6449)
is Victor Taelin's design for an endless chat whose history is its memory: every
message is kept, word for word, in an append-only log; a cheap model compresses
the log into a binary tree of one-line summaries; and every turn starts fresh
from a bounded **view** of the whole chat (recent messages one line each, older
ones many per line) followed by the new message. The agent opens a line with
`zoom(id, n)`, down to the original message, and asks `date(id)` for its time.
HUI also gives it `search_chat(query)`, which reads the whole log for the
messages that mention a word: the recipe's view can only be opened where it
already names a line, so this is the one navigation tool the recipe lacks.

HUI was built from the recipe's first revision (`f51fe5c`, 2026-10-04), whose
section numbers the "spec section" references here and in the code use. How the
view merges and batches, how it is kept across restarts, the compaction view, the
cache marks and the order messages are summarized in follow the corrected revision
[`3c190e0`](https://gist.github.com/VictorTaelin/91837951a5ce5b38f341ec1ba1df6449/3c190e06f34aba0c69f49042c526093269604935)
(2026-10-08), whose author reported that the first one's merge rule kept the
prompt cache from holding; see [The view](#the-view) and
[Prompt caching](#prompt-caching).

HUI implements it in two parts:

- **The engine**, `server/optchat/`: the log, the tree, the view, the compactor,
  the prompts and the browse page. It imports nothing from HUI or Pi Durable; the
  model call is injected, so the same code runs in the gateway, a worker or a
  test.
- **The Pi Durable integration**, `server/runtimes/durable-optchat.ts`: one memory
  per Durable conversation that enables it, kept current from the conversation's
  entries, and a fresh-turn request for each of its generations.

Bots use it: a bot's chat enables it in the commit that
creates its conversation, and `hui bot history`, `hui bot memory --zoom`/
`--html` and the `/__hui/bots/:id/memory` routes ([api.md](api.md#bots)) read it
through `DurableHost.optchat`. It is the chat's **history**: a bot's curated
MEMORY.md (`hui bot memory`, never exported) is a different file, not this log.
Every conversation without OptChat behaves exactly as before.

## Enabling

A conversation has OptChat when its `hui.optchat` document is enabled:

```ts
type OptChatState = { enabled: boolean; name: string; model?: string; thinking?: string };
```

| field | meaning |
|---|---|
| `enabled` | absent document or `false`: plain Durable |
| `name` | the agent's display name in OptChat's prompts (required when enabled) |
| `model` | the compactor's model as `provider/id`; default: HUI's utility model, else the conversation's own |
| `thinking` | the compactor's thinking level; default `medium` (the reference's choice), or the nearest level below it that the model has |

The document is `latest` and `fork: "current"`: a fork, such as a bot's rewind,
keeps OptChat on, and the fork's memory holds only the entries the fork carries
(the abandoned branch's memory is forgotten). A clear (`reset`) starts the memory
over at the reset: `cutoff.json` in the memory's directory names the latest
reset the memory is built after, and an abandoned memory is marked there. Change
the document only with the helpers, which also select OptChat's
tools for the conversation in the same commit:

```ts
// In the commit that creates the conversation (what creating a bot does):
await harness.createConversation({
  ownership: { kind: "ownerless" },
  agent: { model, cwd },
  init: (tx, id) => enableOptChat(tx, id, { name: "Grok" }),
}, context);
// Later, in a commit of its own: rename, choose the compactor model, or turn it off.
await configureOptChat(conversation, { name: "Grok 2", model: "anthropic/claude-sonnet-4-5", thinking: "medium" });
await configureOptChat(conversation, { enabled: false });
```

`configureOptChat(tx, conversationId, change)` joins a transaction;
`configureOptChat(conversation, change, context?)` commits on its own; a given field
replaces the stored one, `null` clears `model` or `thinking`. `enableOptChat` is the
same with `enabled: true`. They reject an enabled document without a name, a model
that is not `provider/id` and an unknown thinking level. A running turn picks a
change up at its next request.

### A document an older HUI wrote

A rewind keeping a chat's OptChat is what made the document `fork: "current"`;
before that it was `fork: "initial"`, so a fork started without OptChat. Durable
refuses a typed read whose fork semantics disagree with the incarnation it stored,
so a store written before that change would fail to start every bot chat it holds
(`Document <id> (hui.optchat) does not match the supplied definition semantics`).
Durable cannot change an incarnation's fork semantics either, so HUI rewrites it:

- `readOptChat(read, conversationId, context)` is how every read of the document
goes ahead (the section, the hooks, the tools, the manager's queries): it reads the
current document and falls back to the legacy token, so a chat works before its
document is rewritten.
- `adoptOptChat(store, conversationId, context)` retires the legacy incarnation and
creates the current one with the same value, in one commit, and answers whether it
adopted anything. A gateway adopts a conversation's document when it opens the chat
(`DurableSession.attach`), the bots' boundaries adopt it before a setting changes or
a deleted bot's chat is forgotten, and `hui doctor --fix` adopts every document in a
store at rest.

OptChat's memory files are never touched by an adoption: only the document's
incarnation changes, and its value (`enabled`, `name`, `model`, `thinking`) is kept.

## How a turn runs

**The log follows Durable.** Durable's entries are the authority; OptChat's log is
a projection of them, one line per item, each tagged with its source
`{ entry, part }`:

| Durable entry | OptChat log |
|---|---|
| `pi.user` | `user`: its text blocks, images as `[image]` (custom inputs as plain text) |
| `pi.user` starting `[HUI subagent completion event]` | `user` prefixed with the entry's id, which OptChat's compactor reads as a subagent's report rather than the operator's words |
| `pi.assistant` that stopped (`stop`, `length`, `toolUse`) | `talk` for its text, if any; one `tool` per call: `name {json}` |
| `pi.tool-result` | `echo`: its text, `error: ` first when it failed, capped at 30,000 characters (head and tail) |
| anything else | nothing: system, reset, compaction and extension entries; failed, aborted and deferred answers |

Thoughts are never logged (spec section 2). The gateway catches the log up when a
memory opens, whenever the store commits an entry of an open memory, and before
each request; a pass appends only what follows the last projected line, so a crash
or a restart never logs an entry twice and never skips one. When the gateway
starts, it reopens the memories of enabled conversations, so summaries are built
between turns.

**Each request starts fresh** (spec section 7). OptChat's `beforeRequest` hook
rebuilds Durable's request:

1. the current prompt and tool declarations, folded from every system message
   before the run's first input (`getCurrentSystemMessage`): past system messages
   are section and tool deltas, and replaying them all is where a long-lived
   chat's request estimate grew past its context window;
2. the run's first input, with the view as its first text block;
3. every later message of the run verbatim: assistant steps with their thinking
   signatures, tool results, steering input, system deltas.

The input is found by the timestamp of its `pi.user` entry. Should it not be, the
first user message after the last answer or tool result stands in, and a
`optchat_request_split` diagnostic says so.

**A run's view is frozen.** A run is keyed by its first input submission, which
stays the same across the generations of one run. At its first request the hook
freezes the view before the run's input at once, without waiting on the
compactor: every line summarized by then goes as its summary, and every message
not summarized yet goes as its own log line, `id+1|kind: text` cut at a
summary's size, which `zoom(id, 1)` and `date(id)` still open. No request carries
`(not summarized yet: zoom it)`, and no turn waits on a summary: what the
compactor builds meanwhile is in the next turn's view, not this one's.

The raw lines a view carries are bounded by the view's own budget (128,000
bytes): the newest raw lines that fit are kept, and the oldest are left out
behind one line that says how many and gives the id of the first of them, which
`zoom(158, 1)` opens whole. An `optchat_view_partial` diagnostic records both
counts for the operator. What the
request carries is written to `runs.jsonl` before it is sent (fsync, first record
of a run wins): the view's parts, and the block's bytes when part of it was raw.
Every later request of the run, a retry and a request Durable resends after a
crash or restart carry those same bytes, even when the memory has summarized or
merged lines meanwhile or merges them differently after a restart (a smaller view
budget, say); a partial block past the reader's 1 MiB limit is the one exception,
not persisted at all, and that run re-freezes on a replay. Node texts never change
once built, so a frozen list of parts always renders the same bytes. A block frozen
while it held raw lines is no turn's cache prefix: it carries no cache mark, and no
later request looks for a mark in it.

**Prompt and tools.** The `optchat` prompt section is the spec's MASTER and
VIEW_DOC for the document's name: no date and no state, so it is byte-identical
across calls. It renders after HUI's own sections. `zoom(id, n)` and `date(id)`
use the spec's descriptions, answer in its formats (`id+0|kind: text` for a whole
message, two `id+n|text` lines otherwise, `No line id+n.`) and are replay-safe.
VIEW_DOC ends with the paragraph HUI adds for `search_chat(query)`: the messages
mentioning the query, newest first, each the line `id+1` that `zoom(id, 1)`
opens whole (`server/optchat/search.ts`). It reads the newest 50,000 messages or
8 MB of them, whichever comes first, answers at most 20 lines (100 when asked)
with 200 bytes of each, and says in a line which limits applied.

**Durable compaction is declined.** The memory is the history: OptChat's
`beforeCompact` answers `{ decline: true }` for enabled conversations, ahead of
every session's PI extensions (Durable takes the first decision), so a manual
compaction completes without a summary entry. Durable's threshold estimate starts
from the provider-reported usage of the last answer, which reflects OptChat's
small request, so thresholds rarely trigger; when one does, the declined
compaction places nothing and the request is still sent. A context overflow inside
one long run cannot be compacted either: that run fails (Durable section 8.3).

**The compactor** (spec section 4) runs in the gateway: one model conversation per
node, at most 8 per memory and 8 across the gateway, through the gateway's models
with the document's model, else HUI's utility model, else the conversation's own,
which also takes over a call the utility model fails. Each call carries the
memory's own provider session (`hui-optchat-<conversation>`), apart from its
turns' session, since a provider that routes by session, such as OpenCode,
rejects a call without one. It thinks at medium unless
the document says otherwise, or at the nearest level below that the model has: a
summary is quick work, so a model without medium gets low, not high. Its context is the compaction view's lines before
the node ([The view](#the-view)), up to the first one that is not a summary yet:
as revision `3c190e0` allows, a message starts while at most 7 earlier ones still
wait for theirs, so a turn that brought many messages can be summarized in parallel
instead of one by one. Models cannot count bytes, so each
step shows the limit as a ruler of that many dashes: the realistic sample line it
replaces could end up copied into summaries, as revision `3c190e0` observed.
Ready message and merge jobs take turns, with a slot available to each kind when
both are ready; higher ready merges run first so a backlog can fold its oldest
context while newer messages are summarized. A call that has not answered after
2 minutes is aborted. A failed node retries after 10 seconds, doubling the delay
on repeated failures up to five minutes, to limit repeated paid failures; only its
first failure is reported (`optchat_memory` diagnostic) and shown in the
memory's status. A cooling failure occupies no job; once eight failures of one
kind are cooling, no new paid node of that kind starts (calls already running and
due retries can still finish). An unavailable model therefore cannot sweep an
entire backlog with failing requests. Free nodes and the other kind can still
advance, and due retries take precedence over new work of their kind. Model
changes apply on the next attempt, which may wait for a pending retry. Its usage
(tokens, cache, estimated cost) is counted in the status in total and kept across
restarts ([Storage](#storage)); failed and aborted model attempts may be billed
but are not counted when their usage is not returned to the compactor.

## The view

A turn reads the **view**: tree nodes ("parts") tiling the whole chat, oldest
first, one `id+n|text` line each (`server/optchat/view.ts`). Two rules decide it,
which lines merge and when, both as revision `3c190e0` has them.

**Which lines merge.** Two neighbouring lines that share a parent, `(l, i)` and
`(l, i+1)`, are due according to the time since their last message, in units of their own span:
`(T - last) / 2^l`, where `last` is their last message and T the number of
messages. The view merges the most due pair whose parent node is built, the oldest
of equal ones. The older a stretch of the chat, the fewer lines it gets, the
levels hold similar numbers of lines, and a line rarely changes once it is old.
With the length of Taelin's rollback list as the budget, this rule makes exactly
the merges his `push` makes (`view.test.ts` checks 5,000 steps). The first
implementation measured a pair's age from its first message, which merges old
pairs `push` keeps: the view changed near its start at almost every message, and
every cached prefix with it.

**When.** Between batches the view only appends: a new message adds its line and
leaves the others as they were, so each turn's view starts with the whole view of
the turn before. Crossing 128,000 bytes starts a batch: the view keeps merging
its most due pair, as above, until it is down to 64,000 bytes. Its size climbs
and drops like a sawtooth, about 96 KB on average, and the start of the view is
rewritten once per batch rather than at every message. Pairs with an unbuilt
parent are skipped, so a batch can stall above 64,000; it resumes with each new
message and each finished node until it reaches its mark. A line not summarized
yet counts the bytes of its placeholder.

**The compaction view.** Compactions read a view of their own: the chat view
merged further, between 16,000 and 32,000 bytes when the needed parents are
built. It gets the chat view's new lines and batches the same way, past 32,000
bytes down to 16,000, and also whenever the chat view starts a batch. A
compaction's context is its lines before the node's end (for a merge, through
the merge's last message), bare, stopping at the first line not built yet. If a
backlog leaves the view above its high mark because its parents are not built,
the request's context is independently capped at that mark: it keeps the newest
built lines and marks that it was shortened. An oversized single line is cut at
a UTF-8 character boundary. This affects only the model's context for that
request; the complete log, tree and chat view are unchanged. Normally every
compaction shares the start of that view, so each reads the others' prefix from
the cache.

**Kept across restarts.** Both views are saved in `view.json` ([Storage](#storage))
whenever they change, and loaded when the memory opens, then caught up with the
messages logged after the save by the same append as live. A view folded again
from the log would differ from the live one (nodes built at other moments, batches
at other messages) and miss the cache, so the memory folds its views from message
0 only when the file is missing or does not fit the log and the tree: it then
saves them and reports why (`optchat_memory` diagnostic), which every memory older
than the file does once. A lost write costs one cache miss, never a wrong view.

## Prompt caching

Anthropic (`anthropic-messages`) writes a cache entry only at a block marked with
`cache_control`, a request finds an earlier entry only by looking back from each
of its marks, at most 20 blocks with the mark itself, and a request carries at
most 4 marks ([Anthropic: prompt caching](https://platform.claude.com/docs/en/build-with-claude/prompt-caching),
read 2026-10-08). So a turn sends its view as text blocks of 4 lines each
(`<chat>` opens the first; the last, partial one ends with `</chat>`;
`server/optchat/cache.ts`) and marks, with the `cache_control` pi-ai uses for that
request:

- its **last whole block**: the last one the next turn's view, grown only at its
  end, still starts with;
- the block where **the previous turn's mark** sat, while the view still starts
  with that prefix: a turn that logged more than 80 lines has moved its own mark
  past the reach of the previous entry. The previous turn is the run frozen
  before this one in `runs.jsonl`, so a request resent after a restart carries
  the same marks.

pi-ai's own mark at the request end stays. Within the 4, the marks pi-ai puts on
the tools, then on the system prompt, give way first (a mark after them caches
them too). A compactor request marks its context the same way; its previous mark
is the one the memory's latest compactor request placed. The marks are added
only when pi-ai caches (its retention is not `none`), with its own TTL. Every other
API's payload is left as it is: other providers cache prefixes implicitly, the
view's start is stable and Durable forwards a stable session id.

`server/optchat/replay.test.ts` replays 3,000 messages through the engine (every
node built before the next message, a turn every 4 messages) and reads its
requests as Anthropic's cache would: from message 369 on, each turn's view
averages 95 KB, 96.5% of it unchanged from the turn before and 95.8% read from
the cache, and compaction contexts average 24 KB, 95% read from the cache.

## Storage

Each memory lives in `<HUI_DURABLE_DIR>/optchat/<conversation id>/` (by default
`~/.config/hui/durable/optchat/`), next to `harness.sqlite`:

| path | content |
|---|---|
| `main/YYYY-MM-DD.jsonl` | the log, one message per line: `{i, kind, text, size, date, src}` |
| `tree/YYYY-MM-DD.jsonl` | the summaries, one node per line: `{l, i, text, size}` |
| `runs.jsonl` | the frozen view of each run: `{run, entry, t0, parts}`, and `text` holding the bytes a view frozen with raw lines carried |
| `usage.json` | the compactor's totals: `{version: 1, usage: {calls, input, output, cacheRead, cacheWrite, cost}}` |
| `view.json` | the chat view and the compaction view: `{version: 1, chat: {parts, batch}, compaction: {parts, batch}}`, parts as `[level, index]`, `batch` true while a batch is under way |
| `cutoff.json` | the latest reset (a clear) the memory is built after, `{entry}`, and `{abandoned: true}` for the memory of a branch a rewind left behind; a record written whole, absent until a reset or a rewind. A memory with no log starts projecting from `entry` |

A line goes to the file of the local day it is written on; ids are global. Each
line is one write and an fsync before the append resolves. A torn line is reported
and skipped at load, and a file without a final newline gets one before its next
line. Nothing edits or deletes a line of the log or the tree; `runs.jsonl` starts
over after 64 runs, keeping only the last record, which the next turn's cache
marks read. `view.json` is replaced whole whenever a view changes: written to
`view.json.tmp`, synced, renamed over the old one and the directory synced, one
write at a time with the latest views. At open it must tile messages `[0, V)`
without a gap in both views, with V at most the log's length, and every merged
part must be a built node; the messages after V are appended. Directories are
`0700` and files `0600`, like the Durable store. The single writer is the gateway
that holds the Durable store lock (`harness.lock`).

## Inspecting a memory

`DurableHost.optchat` answers for a conversation with OptChat, and `undefined`
otherwise (or while this process does not own the store):

```ts
const status = await host.optchat.status(id); // messages, built, pending, viewBytes, viewLines, waiting (the compactor is building now), failing, usage
const view = await host.optchat.view(id); // the current view, rendered
await host.optchat.zoom(id, 0, 8); await host.optchat.date(id, 0);
const hits = await host.optchat.search(id, "deploy window"); // id+1 lines, newest first
const page = await host.optchat.html(id); // view, every message and each tree level, escaped
const stop = host.optchat.subscribe(id, (status) => render(status)); // e.g. "Summarizing memory…" while the compactor builds
```

For a bot, `hui bot memory <bot>` prints the status and the view, `--zoom id+n`
opens a line and `--html <file>` saves the page, through the running gateway.
The files are plain JSONL, readable with `jq` while the gateway runs (they only
grow), for example `jq -r '"\(.i) \(.kind): \(.text)"' main/*.jsonl`.

## Deviations from the spec, and why

- **OptChat's tools are an extension of their own.** `hui-optchat-tools` (zoom,
  date, search_chat) is selected only by enabled conversations, in their stored
  agent, and `DurableSession.applyTools()` keeps it selected; the global
  `hui-optchat` extension (section and hooks) is in every conversation's default
  selection. A tools filter removing them from every other conversation would
  hide a PI extension's own `zoom` or `date` tool everywhere, would rewrite every
  existing conversation's stored agent, and would still offer them to a
  conversation whose run resumes before its session reopens.
- **`search_chat` is HUI's own.** The recipe's agent can reach an old message only
  by zooming a line its view still names. HUI's reads the log the memory already
  holds for the messages that mention a word, newest first, and names each as the
  view's line `id+1`, so the answer costs one line per hit instead of a summary's
  place in the view. Its own call is skipped, or every search would answer with
  the line that asked. It never appends, edits or summarizes.
- **The view is frozen per run and stored.** The spec renders the view once per
  turn in its own process. Durable reruns a request after a retry, a crash or a
  restart, so the view is stored before the request is sent. The spec's turn waits
  for the view's summaries first; HUI does not, and freezes what exists together
  with the log lines for the rest.
- **Input boundaries are Durable's.** Several inputs placed together stay separate
  user messages (the spec joins them into one block), and steering input reaches
  the run between tool calls, logged as `user`, as in the spec.
- **The system prompt is HUI's, then OptChat's.** The spec's prompt is MASTER,
  VIEW_DOC, then the user's AGENTS.md; HUI renders its own sections (preamble,
  context files, skills, HUI's sections) first and OptChat's section after them.
  MASTER is kept verbatim, so it still speaks of instructions "at the end of this
  prompt"; for a bot, the end of the prompt is its `soul` section (its SOUL.md,
  or its first conversation; see [api.md](api.md#soul-and-the-first-conversation)).
  The bots' own base prompt is for a later change.
- **The lock is the store's.** The spec holds a Unix socket per chat directory;
  here the gateway's Durable store lock covers every memory.
- **Usage is kept per memory, not per process.** The compactor's spend is in
  the status in total, in `usage.json` beside the log and the tree, so a restart
  keeps counting where it left off and a bot's memory cost can be compared with
  what the memory is worth. A memory older than that file starts at zero: the
  spend before it is not reconstructed, and nothing reads it back into Durable's
  `pi.usage`. Clearing or rewinding abandons that memory and its usage, so the
  replacement's total excludes spend on the previous memory.
- **Subagents and computer use (spec section 9) are not implemented.** MASTER
  keeps its paragraph about them, verbatim.
- **Turns and compactions keep their own system prompts.** Revision `3c190e0`
  gives compactions the turns' system prompt and tools, so they read the turns'
  cache entry. HUI's compactor runs on HUI's utility model by default, usually not
  the bot's model, and prompt caches are per model, so a shared prompt would gain
  nothing.
- **Calls don't wait for each other's cache writes.** In the revision, when two
  calls would write the same marked prefix, the second holds off until the first
  one's response begins, so the write is paid once. Messages summarized side by
  side share their context, so on Anthropic each of them may pay it. It is
  Anthropic-specific: a follow-up.
- **Merges wait for every line before their end.** The revision starts a merge
  once both its halves are built; HUI waits until every line before the merge's
  end is, so a merge reads its whole context. A turn waits on no summary or
  merge, so this costs it no time.
- **The revision's new prompt is not used.** The gist has no license, so this
  change takes the revision's ideas in HUI's own code and words and copies none of
  its text.

## Limits

- Only bots' chats enable it; ordinary sessions have no switch for it. A bot's chat can be
  cleared and rewound (its memory follows both), but not compacted or forked.
- PI extension messages written outside a run (`before_agent_start` context,
  `sendMessage`) and a reset's handoff message are neither logged nor sent in
  an OptChat turn.
- Compactor requests carry the gateway's own provider identity, not the
  conversation's HUI session, and do not run PI extensions' provider handlers.
- Enabling a conversation that has history logs all of it; its first turn carries
  that history as raw log lines within the view's budget until the compactor has
  summarized it.
- A memory that cannot be opened (a log with a missing message is refused) fails
  the hook: Durable reports it and sends its own request for that turn.
- HUI's prompt inspection and context meter show Durable's view of the
  conversation, not OptChat's request.

/** The factory's project memory: the slug that keys one file per repository, the slug that can never escape the
 * memory directory, the identity a repository's origin remote gives it, the colliding-suffix variant, the distillation
 * that keeps a note once and clips it, the size cap that drops the oldest entries, the serialized and atomic write
 * behind the only writer, and the file each key and each repository resolves to. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "vitest";

import {
  FACTORY_MEMORY_LIMIT_BYTES,
  FACTORY_MEMORY_NOTE_LIMIT,
  appendMemoryNotes,
  curateMemoryEntries,
  listProjectMemory,
  parseMemoryEntries,
  readProjectMemory,
  renderMemory,
  repoIdentity,
  repoSlug,
  repoSlugVariant,
} from "./memory.ts";

const directories: string[] = [];

/** A fresh temporary directory that `afterEach` removes. */
async function workspace(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "hui-factory-memory-"));
  directories.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(directories.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

const sha8 = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex").slice(0, 8);

test("repoSlug keys one file per repository and no input can escape the memory directory", () => {
  assert.equal(repoSlug("owner/name"), "owner-name");
  assert.equal(repoSlug("/home/dani/code/HUI"), "home-dani-code-hui");
  assert.equal(repoSlug("Owner/NAME"), "owner-name");
  assert.equal(repoSlug("owner///name"), "owner-name");
  assert.equal(repoSlug("owner_name"), "owner-name");
  assert.equal(repoSlug("../../etc/passwd"), "etc-passwd");
  assert.equal(repoSlug(".."), "repo");
  assert.equal(repoSlug("..//.."), "repo");
  assert.equal(repoSlug("---"), "repo");
  assert.equal(repoSlug(""), "repo");
  assert.equal(repoSlug("a".repeat(200)).length, 64);
  assert.equal(repoSlug("a".repeat(200)), "a".repeat(64));

  const inputs = [
    "owner/name",
    "/home/dani/code/HUI",
    "C:\\Users\\dani\\repo",
    "Owner/NAME",
    "../../etc/passwd",
    "..//..",
    "---",
    "",
    "a".repeat(200),
    "we-->ird\\name/../..",
    "日本語のリポジトリ",
  ];
  for (const input of inputs) {
    const slug = repoSlug(input);
    assert.ok(slug.length > 0 && slug.length <= 64, `${input} -> ${slug}`);
    assert.ok(!slug.includes("/"), `${input} -> ${slug} holds a separator`);
    assert.ok(!slug.includes("\\"), `${input} -> ${slug} holds a backslash`);
    assert.ok(!slug.includes("."), `${input} -> ${slug} holds a dot`);
    assert.match(slug, /^[a-z0-9]+(?:-[a-z0-9]+)*$/u);
  }
});

test("repoSlugVariant appends the digest of the raw repository name to its slug", () => {
  const variant = repoSlugVariant("owner/a");
  assert.equal(variant, `owner-a-${sha8("owner/a")}`);
  assert.match(variant, /^owner-a-[0-9a-f]{8}$/u);
  // Two raw names that slugify alike get different variants, and no variant can leave the directory either.
  assert.notEqual(repoSlugVariant("owner/a"), repoSlugVariant("owner-a"));
  for (const input of ["owner/a", "owner-a", "../../etc/passwd", "a".repeat(200)]) {
    const variant = repoSlugVariant(input);
    assert.match(variant, /^[a-z0-9-]+$/u);
    assert.ok(!variant.includes("/") && !variant.includes("\\") && !variant.includes("."));
  }
});

test("a repository with no memory file reads as an empty memory and a missing directory lists nothing", async () => {
  const root = await workspace();
  const dir = join(root, "memory");
  const memory = await readProjectMemory({ dir, repo: "owner/a" });
  assert.equal(memory.repo, "owner-a");
  assert.equal(memory.slug, "owner-a");
  assert.equal(memory.path, join(dir, "owner-a.md"));
  assert.equal(memory.text, "");
  assert.equal(memory.bytes, 0);
  assert.equal(memory.updatedAt, undefined);
  assert.deepEqual(await listProjectMemory({ dir }), []);
});

test("a memory file written without a header still belongs to its plain slug", async () => {
  const dir = await workspace();
  await writeFile(join(dir, "owner-a.md"), "- [0123abcd] handwritten note (2025-01-01)\n", "utf8");
  const memory = await readProjectMemory({ dir, repo: "owner/a" });
  assert.equal(memory.path, join(dir, "owner-a.md"));
  assert.equal(memory.text, "- [0123abcd] handwritten note (2025-01-01)\n");
  assert.deepEqual(parseMemoryEntries(memory.text), [{ id: "0123abcd", text: "handwritten note", at: "2025-01-01" }]);
});

test("the same note is stored once whatever its whitespace and date", async () => {
  const dir = await workspace();
  const first = await appendMemoryNotes({
    dir,
    repo: "owner/a",
    notes: ["Run npm test before opening a PR."],
    at: "2024-05-01T10:00:00.000Z",
    uuid: () => "one",
  });
  const second = await appendMemoryNotes({
    dir,
    repo: "owner/a",
    notes: ["  Run npm test\nbefore   opening a PR.  "],
    at: "2024-06-02T11:00:00.000Z",
    uuid: () => "two",
  });
  assert.equal(second.text, first.text);
  assert.equal(second.bytes, first.bytes);
  // A note the file already holds is not a write: the file's mtime does not move.
  assert.equal(second.updatedAt, first.updatedAt);
  const entryLines = second.text.split("\n").filter((line) => line.startsWith("- "));
  assert.equal(entryLines.length, 1);
  assert.equal(entryLines[0], `- [${sha8("Run npm test before opening a PR.")}] Run npm test before opening a PR. (2024-05-01)`);
  assert.deepEqual(parseMemoryEntries(second.text).map((entry) => entry.text), ["Run npm test before opening a PR."]);
  assert.deepEqual(await readdir(dir), ["owner-a.md"]);
});

test("a note past the limit is clipped and a blank note is dropped", async () => {
  const dir = await workspace();
  const long = `${"x".repeat(FACTORY_MEMORY_NOTE_LIMIT)} and a tail that does not fit`;
  const memory = await appendMemoryNotes({
    dir,
    repo: "owner/a",
    notes: ["   ", "\n\t\n", long, "kept"],
    at: "2024-05-01T10:00:00.000Z",
  });
  const entries = parseMemoryEntries(memory.text);
  assert.equal(entries.length, 2);
  assert.equal(entries[0]?.text.length, FACTORY_MEMORY_NOTE_LIMIT);
  assert.equal(entries[0]?.text, "x".repeat(FACTORY_MEMORY_NOTE_LIMIT));
  assert.equal(entries[1]?.text, "kept");
  assert.equal(memory.bytes, Buffer.byteLength(memory.text, "utf8"));
});

test("the oldest entries go first when a repository's memory passes its size cap", async () => {
  const dir = await workspace();
  const notes: string[] = [];
  let memory = await readProjectMemory({ dir, repo: "owner/a" });
  for (let index = 0; index < 60; index++) {
    const text = `${String(index).padStart(3, "0")} ${"y".repeat(500)}`;
    notes.push(text);
    memory = await appendMemoryNotes({
      dir,
      repo: "owner/a",
      notes: [text],
      at: `2025-01-01T00:00:${String(index % 60).padStart(2, "0")}.000Z`,
      uuid: () => `note-${index}`,
    });
  }
  assert.ok(memory.bytes <= FACTORY_MEMORY_LIMIT_BYTES, `${memory.bytes} bytes is past the ${FACTORY_MEMORY_LIMIT_BYTES} byte cap`);
  assert.equal(memory.bytes, Buffer.byteLength(memory.text, "utf8"));
  const kept = parseMemoryEntries(memory.text).map((entry) => entry.text);
  assert.ok(kept.length > 10 && kept.length < notes.length, `kept ${kept.length} of ${notes.length}`);
  // What survived is exactly the newest run of notes: nothing from the front, everything from the back.
  assert.deepEqual(kept, notes.slice(notes.length - kept.length));
  assert.equal(kept.at(-1), notes.at(-1));
  assert.ok(!kept.includes(notes[0] ?? ""));
  const onDisk = await readFile(memory.path, "utf8");
  assert.equal(onDisk, memory.text);
  assert.ok(Buffer.byteLength(onDisk, "utf8") <= FACTORY_MEMORY_LIMIT_BYTES);
  assert.deepEqual(await readdir(dir), ["owner-a.md"]);
});

test("curateMemoryEntries fits the rendered file under the cap with and without a repository name", () => {
  const incoming = Array.from({ length: 60 }, (_, index) => ({
    text: `${String(index).padStart(3, "0")} ${"z".repeat(500)}`,
    at: "2025-02-03T04:05:06.000Z",
  }));
  const known = curateMemoryEntries([], incoming, { maxBytes: FACTORY_MEMORY_LIMIT_BYTES, repo: "owner/a" });
  assert.ok(Buffer.byteLength(renderMemory("owner/a", known), "utf8") <= FACTORY_MEMORY_LIMIT_BYTES);
  assert.equal(known.at(-1)?.text, incoming.at(-1)?.text);
  // Without a repository name the widest header a file can carry is reserved, so the answer fits any repository.
  const unknown = curateMemoryEntries([], incoming, { maxBytes: FACTORY_MEMORY_LIMIT_BYTES });
  const widest = `owner/${"w".repeat(200)}`;
  assert.ok(Buffer.byteLength(renderMemory(widest, unknown), "utf8") <= FACTORY_MEMORY_LIMIT_BYTES);
  assert.equal(unknown.at(-1)?.text, incoming.at(-1)?.text);
  // A cap too small for a single entry keeps none rather than overflowing.
  assert.deepEqual(curateMemoryEntries([], incoming, { maxBytes: 40, repo: "owner/a" }), []);
});

test("two repositories whose names slugify alike get a file each, the second on the digest variant", async () => {
  const dir = await workspace();
  const first = await appendMemoryNotes({ dir, repo: "owner-a", notes: ["the first repository's note"], at: "2025-01-01T00:00:00.000Z" });
  assert.equal(repoSlug("owner/a"), repoSlug("owner-a"));
  assert.equal(first.path, join(dir, "owner-a.md"));
  assert.equal(first.repo, "owner-a");
  assert.equal(first.slug, "owner-a");
  const second = await appendMemoryNotes({ dir, repo: "owner/a", notes: ["the second repository's note"], at: "2025-01-02T00:00:00.000Z" });
  const variant = repoSlugVariant("owner/a");
  assert.equal(variant, `owner-a-${sha8("owner/a")}`);
  assert.equal(second.repo, variant, "the answer names the key the file is filed under");
  assert.equal(second.slug, "owner-a", "the slug stays the canonical slug the repository slugifies to");
  assert.equal(second.path, join(dir, `${variant}.md`));
  assert.notEqual(second.path, first.path);
  assert.deepEqual(await readdir(dir), ["owner-a.md", `${variant}.md`].sort());

  const firstAgain = await readProjectMemory({ dir, repo: "owner-a" });
  const secondAgain = await readProjectMemory({ dir, repo: "owner/a" });
  assert.equal(firstAgain.path, join(dir, "owner-a.md"));
  assert.equal(firstAgain.repo, "owner-a");
  assert.equal(secondAgain.path, second.path);
  assert.equal(secondAgain.repo, variant);
  assert.deepEqual(parseMemoryEntries(firstAgain.text).map((entry) => entry.text), ["the first repository's note"]);
  assert.deepEqual(parseMemoryEntries(secondAgain.text).map((entry) => entry.text), ["the second repository's note"]);

  // A request by a file's own key answers that file, whatever its header says: `owner-a.md` is headed `owner-a`,
  // so the collided repository is reached by its own raw name (by the header rule) and by the variant key its
  // write produced.
  const byKey = await readProjectMemory({ dir, repo: "owner-a" });
  assert.equal(byKey.path, join(dir, "owner-a.md"));
  assert.equal(byKey.repo, "owner-a");
  const byVariantKey = await readProjectMemory({ dir, repo: variant });
  assert.equal(byVariantKey.path, join(dir, `${variant}.md`));
  assert.equal(byVariantKey.repo, variant);
  assert.equal(byVariantKey.text, second.text);

  // A second write for the colliding repository lands on the same variant, beside the first note.
  const more = await appendMemoryNotes({ dir, repo: "owner/a", notes: ["and a second note"], at: "2025-01-03T00:00:00.000Z" });
  assert.equal(more.path, second.path);
  assert.equal(more.repo, variant);
  assert.deepEqual(parseMemoryEntries(more.text).map((entry) => entry.text), ["the second repository's note", "and a second note"]);
  assert.deepEqual(parseMemoryEntries((await readProjectMemory({ dir, repo: "owner-a" })).text).map((entry) => entry.text), ["the first repository's note"]);
});

test("a lookup by a file's own key answers that file whatever its header says, and the other raw name resolves by header", async () => {
  const dir = await workspace();
  // A plain file whose header names another raw repository than its own key: the state two colliding names leave.
  await appendMemoryNotes({ dir, repo: "owner/a", notes: ["the file owner-a.md holds"], at: "2025-01-01T00:00:00.000Z" });
  assert.deepEqual(await readdir(dir), ["owner-a.md"]);

  // The key the file is filed under finds it, whatever its header says, so the badge's `repo` is readable.
  const byKey = await readProjectMemory({ dir, repo: "owner-a" });
  assert.equal(byKey.path, join(dir, "owner-a.md"));
  assert.equal(byKey.repo, "owner-a");
  assert.equal(byKey.slug, "owner-a");
  assert.deepEqual(parseMemoryEntries(byKey.text).map((entry) => entry.text), ["the file owner-a.md holds"]);

  // The raw name the header carries resolves to that same file by the header rule.
  const byRaw = await readProjectMemory({ dir, repo: "owner/a" });
  assert.equal(byRaw.path, join(dir, "owner-a.md"));
  assert.equal(byRaw.repo, "owner-a");
  assert.equal(byRaw.text, byKey.text);

  // A third raw name whose header is not on the plain file is pushed to its variant, and finds nothing there yet.
  const byOther = await readProjectMemory({ dir, repo: "owner/a-b" });
  assert.equal(byOther.path, join(dir, "owner-a-b.md"));
  assert.equal(byOther.text, "");

  // Reading by an answer's own `repo` reads the same file back.
  assert.equal((await readProjectMemory({ dir, repo: byKey.repo })).text, byKey.text);
  assert.equal((await readProjectMemory({ dir, repo: byRaw.repo })).text, byRaw.text);
});

test("a memory answer's repo is the key the file is filed under, plain or collided", async () => {
  const plainDir = await workspace();
  const plain = await appendMemoryNotes({ dir: plainDir, repo: "owner/a", notes: ["plain note"], at: "2025-01-01T00:00:00.000Z" });
  assert.equal(plain.repo, "owner-a");
  assert.equal(plain.path, join(plainDir, `${plain.repo}.md`));
  assert.equal((await readProjectMemory({ dir: plainDir, repo: plain.repo })).text, plain.text);

  const collidedDir = await workspace();
  await appendMemoryNotes({ dir: collidedDir, repo: "owner-a", notes: ["first note"], at: "2025-01-01T00:00:00.000Z" });
  const collided = await appendMemoryNotes({ dir: collidedDir, repo: "owner/a", notes: ["collided note"], at: "2025-01-02T00:00:00.000Z" });
  assert.equal(collided.repo, repoSlugVariant("owner/a"));
  assert.equal(collided.path, join(collidedDir, `${collided.repo}.md`));
  assert.deepEqual(parseMemoryEntries(collided.text).map((entry) => entry.text), ["collided note"]);

  // For every answer, plain or collided, the file named by its own `repo` is the file that answered.
  const answers: [string, typeof plain][] = [
    [plainDir, plain],
    [collidedDir, collided],
    [collidedDir, await readProjectMemory({ dir: collidedDir, repo: "owner/a" })],
    [collidedDir, await readProjectMemory({ dir: collidedDir, repo: "owner-a" })],
  ];
  for (const [dir, answer] of answers) {
    assert.equal(answer.path, join(dir, `${answer.repo}.md`), `${answer.repo} names the file that answered`);
    const again = await readProjectMemory({ dir, repo: answer.repo });
    assert.equal(again.repo, answer.repo);
    assert.equal(again.path, answer.path);
    assert.equal(again.text, answer.text);
  }

  // The listing hands out the same keys: each listed `repo` reads back its own file.
  const listed = await listProjectMemory({ dir: collidedDir });
  assert.equal(listed.length, 2, "the plain file and the variant are one listing row each");
  assert.deepEqual(listed.map((each) => each.repo).sort(), ["owner-a", repoSlugVariant("owner/a")].sort());
  for (const each of listed) {
    const read = await readProjectMemory({ dir: collidedDir, repo: each.repo });
    assert.equal(read.repo, each.repo);
    assert.equal(read.path, each.path);
    assert.equal(read.bytes, each.bytes);
  }
});

test("the memory directory lists every file sorted by slug with its byte size, ignoring a leftover temporary file", async () => {
  const dir = await workspace();
  await appendMemoryNotes({ dir, repo: "owner/zeta", notes: ["zeta note"], at: "2025-01-01T00:00:00.000Z", uuid: () => "a" });
  await appendMemoryNotes({ dir, repo: "owner/alpha", notes: ["alpha note"], at: "2025-01-02T00:00:00.000Z", uuid: () => "b" });
  await appendMemoryNotes({ dir, repo: "owner/alpha", notes: ["alpha note two"], at: "2025-01-03T00:00:00.000Z", uuid: () => "c" });
  await writeFile(join(dir, "owner-zeta.md.dead.tmp"), "half a write", "utf8");
  await writeFile(join(dir, "notes.txt"), "not a memory file", "utf8");

  const listed = await listProjectMemory({ dir });
  assert.deepEqual(listed.map((each) => each.repo), ["owner-alpha", "owner-zeta"]);
  // The listing keys each file by its own file name; a repository also reads its file by the raw name its header carries.
  const raw: Record<string, string> = { "owner-alpha": "owner/alpha", "owner-zeta": "owner/zeta" };
  for (const each of listed) {
    assert.equal(each.path, join(dir, `${each.repo}.md`));
    const text = await readFile(each.path, "utf8");
    assert.equal(each.bytes, Buffer.byteLength(text, "utf8"));
    assert.equal(typeof each.updatedAt, "string");
    assert.ok(each.updatedAt?.endsWith("Z"));
    const read = await readProjectMemory({ dir, repo: raw[each.repo] ?? each.repo });
    assert.equal(read.bytes, each.bytes);
    assert.equal(read.text, text);
  }
  assert.equal(listed[0]?.bytes, Buffer.byteLength(renderMemory("owner/alpha", [
    { id: sha8("alpha note"), text: "alpha note", at: "2025-01-02T00:00:00.000Z" },
    { id: sha8("alpha note two"), text: "alpha note two", at: "2025-01-03T00:00:00.000Z" },
  ]), "utf8"));
});

test("a write leaves no temporary file behind and an empty notes list writes nothing", async () => {
  const dir = await workspace();
  const memory = await appendMemoryNotes({ dir, repo: "owner/a", notes: ["first note"], at: "2025-01-01T00:00:00.000Z", uuid: () => "fixed" });
  assert.deepEqual(await readdir(dir), ["owner-a.md"]);
  const before = await stat(memory.path);

  const unchanged = await appendMemoryNotes({ dir, repo: "owner/a", notes: [], at: "2025-06-01T00:00:00.000Z", uuid: () => "unused" });
  const after = await stat(memory.path);
  assert.equal(after.mtimeMs, before.mtimeMs);
  assert.equal(unchanged.text, memory.text);
  assert.equal(unchanged.bytes, memory.bytes);
  assert.equal(unchanged.updatedAt, memory.updatedAt);
  assert.deepEqual(await readdir(dir), ["owner-a.md"]);

  // A repository with no file yet, and no notes, gets no file at all.
  const fresh = await workspace();
  const empty = await appendMemoryNotes({ dir: fresh, repo: "owner/b", notes: [], uuid: () => "unused" });
  assert.equal(empty.text, "");
  assert.equal(empty.bytes, 0);
  assert.equal(empty.updatedAt, undefined);
  assert.deepEqual(await readdir(fresh), []);
});

test("a rendered memory parses back to its entries, each with a stable 8-hex id a card can cite", () => {
  const note = "Run npm test before opening a PR.";
  const curated = curateMemoryEntries([], [{ text: `  ${note}\n`, at: "2025-03-04T05:06:07.000Z" }, { text: "A pitfall a lane hit" }]);
  assert.deepEqual(curated, [
    { id: sha8(note), text: note, at: "2025-03-04T05:06:07.000Z" },
    { id: sha8("A pitfall a lane hit"), text: "A pitfall a lane hit" },
  ]);

  const rendered = renderMemory("owner/a", curated);
  const lines = rendered.split("\n");
  assert.equal(lines[0], "<!-- repo: owner/a -->");
  assert.equal(lines[1], "");
  assert.equal(lines[2], `- [${sha8(note)}] ${note} (2025-03-04)`);
  assert.equal(lines[3], `- [${sha8("A pitfall a lane hit")}] A pitfall a lane hit`);
  assert.ok(rendered.endsWith("\n"));

  const parsed = parseMemoryEntries(rendered);
  assert.deepEqual(parsed.map((entry) => ({ id: entry.id, text: entry.text })), curated.map((entry) => ({ id: entry.id, text: entry.text })));
  assert.match(parsed[0]?.id ?? "", /^[0-9a-f]{8}$/u);
  assert.equal(parsed[0]?.id, sha8(note));
  // The file carries the date; the full timestamp the entry was given stays in the entries the file was rendered for.
  assert.equal(parsed[0]?.at, "2025-03-04");
  assert.equal(parsed[1]?.at, undefined);

  // A date-only entry round-trips whole, and lines that are not entries are ignored.
  const dated = `<!-- repo: owner/a -->\n\n- [0123abcd] dated entry (2025-03-04)\nnot an entry\n\n- broken\n`;
  assert.deepEqual(parseMemoryEntries(dated), [{ id: "0123abcd", text: "dated entry", at: "2025-03-04" }]);
  assert.deepEqual(parseMemoryEntries(renderMemory("owner/a", [{ id: "0123abcd", text: "dated entry", at: "2025-03-04" }])), [
    { id: "0123abcd", text: "dated entry", at: "2025-03-04" },
  ]);
  assert.deepEqual(parseMemoryEntries(renderMemory("owner/a", [])), []);

  // A header names its repository in one line, breaks up a closing comment and is capped at 200 characters.
  const awkward = renderMemory("we-->ird/repo", []).split("\n")[0] ?? "";
  assert.equal(awkward.match(/--!?>/gu)?.length, 1);
  assert.ok(awkward.endsWith("-->"));
  assert.equal(memoryHeader(`we-->ird/repo`), "we-- >ird/repo");
  // The legacy `--!>` closes a comment too, so a name carrying one is broken up as well.
  assert.equal(memoryHeader(`we--!>ird/repo`), "we--! >ird/repo");
  assert.equal(memoryHeader("x".repeat(400)).length, 200);
});

/** A repository directory carrying a git config with an origin remote at `url`. */
async function repoWithOrigin(path: string, url: string): Promise<string> {
  await mkdir(join(path, ".git"), { recursive: true });
  await writeFile(
    join(path, ".git", "config"),
    `[core]\n\trepositoryformatversion = 0\n[remote "origin"]\n\turl = ${url}\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n`,
    "utf8",
  );
  return path;
}

/** The note texts a memory file holds, in file order. */
function noteTexts(text: string): string[] {
  return parseMemoryEntries(text).map((entry) => entry.text);
}

/** The repository name a memory file's header line names. */
function fileHeader(text: string): string | undefined {
  return /^<!-- repo: (.*) -->$/u.exec(text.split("\n", 1)[0] ?? "")?.[1];
}

test("two concurrent appends on one repository keep both notes, round after round", async () => {
  const dir = await workspace();
  const rounds = 20;
  for (let round = 0; round < rounds; round++) {
    const notes = [`note a of round ${round}`, `note b of round ${round}`];
    const answers = await Promise.all(
      notes.map((note, index) =>
        appendMemoryNotes({
          dir,
          repo: "owner/concurrent",
          notes: [note],
          at: `2025-01-01T00:00:${String(round).padStart(2, "0")}.000Z`,
          uuid: () => `round-${round}-${index}`,
        }),
      ),
    );
    for (const answer of answers) assert.equal(answer.path, join(dir, "owner-concurrent.md"));
  }
  const memory = await readProjectMemory({ dir, repo: "owner/concurrent" });
  const kept = noteTexts(memory.text);
  assert.equal(kept.length, rounds * 2, `${kept.length} of ${rounds * 2} notes survived the concurrent appends`);
  for (let round = 0; round < rounds; round++) {
    assert.ok(kept.includes(`note a of round ${round}`), `round ${round}'s first note survived`);
    assert.ok(kept.includes(`note b of round ${round}`), `round ${round}'s second note survived`);
  }
});

test("a failed write rejects its own caller, leaves nothing behind and does not stop the next append", async () => {
  const dir = await workspace();
  const first = await appendMemoryNotes({ dir, repo: "owner/a", notes: ["the first note"], at: "2025-01-01T00:00:00.000Z", uuid: () => "one" });
  assert.deepEqual(noteTexts(first.text), ["the first note"]);

  // A `uuid` that cannot name a temporary file beside the memory file: the write fails on a path with no directory.
  const broke = appendMemoryNotes({ dir, repo: "owner/a", notes: ["a note whose write fails"], uuid: () => "no/such/dir" });
  // An append queued behind the failing one: a failure must not poison the chain, so this one still lands.
  const queued = appendMemoryNotes({ dir, repo: "owner/a", notes: ["the note that survives"], at: "2025-01-02T00:00:00.000Z", uuid: () => "two" });
  const [failed, landed] = await Promise.allSettled([broke, queued]);
  assert.equal(failed.status, "rejected");
  assert.equal((failed as PromiseRejectedResult).reason?.code, "ENOENT", "the failure is the unusable temporary path");
  assert.equal(landed.status, "fulfilled");
  const written = (landed as PromiseFulfilledResult<Awaited<ReturnType<typeof appendMemoryNotes>>>).value;
  assert.deepEqual(noteTexts(written.text), ["the first note", "the note that survives"]);
  assert.deepEqual(await readdir(dir), ["owner-a.md"], "the failed write left no temporary file behind");
  assert.deepEqual(noteTexts(await readFile(join(dir, "owner-a.md"), "utf8")), ["the first note", "the note that survives"]);

  // And the chain keeps working afterwards.
  const after = await appendMemoryNotes({ dir, repo: "owner/a", notes: ["one more note"], at: "2025-01-03T00:00:00.000Z" });
  assert.deepEqual(noteTexts(after.text), ["the first note", "the note that survives", "one more note"]);
});

test("a repository named like another's slug writes its own file whichever of the two arrives first", async () => {
  const dir = await workspace();
  // The order that used to lose a repository: `owner/a` owns `owner-a.md`, then `owner-a` arrives.
  const first = await appendMemoryNotes({ dir, repo: "owner/a", notes: ["owner/a's note"], at: "2025-01-01T00:00:00.000Z", uuid: () => "a" });
  assert.equal(first.path, join(dir, "owner-a.md"));
  assert.equal(first.repo, "owner-a");
  const second = await appendMemoryNotes({ dir, repo: "owner-a", notes: ["owner-a's note"], at: "2025-01-02T00:00:00.000Z", uuid: () => "b" });
  const variant = repoSlugVariant("owner-a");
  assert.equal(second.path, join(dir, `${variant}.md`), "the collided repository gets a file of its own");
  assert.equal(second.repo, variant);
  assert.equal(second.slug, "owner-a");
  assert.deepEqual(await readdir(dir), ["owner-a.md", `${variant}.md`].sort());

  // Neither header was rewritten: each file still names the repository that wrote it.
  assert.equal(fileHeader(await readFile(first.path, "utf8")), "owner/a");
  assert.equal(fileHeader(await readFile(second.path, "utf8")), "owner-a");

  // Each repository reads its own notes by its own name.
  const bySlash = await readProjectMemory({ dir, repo: "owner/a" });
  assert.equal(bySlash.path, first.path);
  assert.deepEqual(noteTexts(bySlash.text), ["owner/a's note"]);
  const byDash = await readProjectMemory({ dir, repo: "owner-a" });
  assert.equal(byDash.path, second.path, "the collided repository reads its own notes, not the ones its name claims");
  assert.equal(byDash.repo, variant);
  assert.deepEqual(noteTexts(byDash.text), ["owner-a's note"]);
  // A read by the variant's own key answers the variant file.
  const byVariantKey = await readProjectMemory({ dir, repo: variant });
  assert.equal(byVariantKey.path, second.path);
  assert.equal(byVariantKey.repo, variant);
  assert.equal(byVariantKey.text, second.text);

  // A further note from each lands on its own file, and the headers still stand.
  const moreSlash = await appendMemoryNotes({ dir, repo: "owner/a", notes: ["owner/a's second note"], at: "2025-01-03T00:00:00.000Z" });
  assert.equal(moreSlash.path, first.path);
  assert.deepEqual(noteTexts(moreSlash.text), ["owner/a's note", "owner/a's second note"]);
  const moreDash = await appendMemoryNotes({ dir, repo: "owner-a", notes: ["owner-a's second note"], at: "2025-01-04T00:00:00.000Z" });
  assert.equal(moreDash.path, second.path);
  assert.deepEqual(noteTexts(moreDash.text), ["owner-a's note", "owner-a's second note"]);
  assert.equal(fileHeader(await readFile(first.path, "utf8")), "owner/a");
  assert.equal(fileHeader(await readFile(second.path, "utf8")), "owner-a");
  assert.deepEqual(await readdir(dir), ["owner-a.md", `${variant}.md`].sort());
});

test("repoIdentity answers a key and an owner/name unchanged and falls back to the directory's base name", async () => {
  const root = await workspace();
  // A value with no separator is already an identity, whether or not it is slug-shaped.
  assert.equal(await repoIdentity("owner-a"), "owner-a");
  assert.equal(await repoIdentity("acme-widget"), "acme-widget");
  assert.equal(await repoIdentity(""), "");
  // Exactly one separator with something on each side and no leading `/`, `~` or `.` is an `owner/name`.
  assert.equal(await repoIdentity("owner/name"), "owner/name");
  assert.equal(await repoIdentity("Acme/Widget"), "Acme/Widget");

  // Anything else is a path: with no `.git` the base name of the directory is the identity.
  const bare = join(root, "code", "Acme", "Widget");
  await mkdir(bare, { recursive: true });
  assert.equal(await repoIdentity(bare), "Widget");
  assert.equal(await repoIdentity(`${bare}/`), "Widget");
  assert.equal(await repoIdentity(join(root, "missing", "one")), "one");
  assert.equal(await repoIdentity("~/nowhere/Widget"), "Widget");
  assert.equal(await repoIdentity("./relative/repo"), "repo");
  assert.equal(await repoIdentity("../etc/passwd"), "passwd");
  // A leading separator, an empty side or a second separator names a path rather than an `owner/name`.
  assert.equal(await repoIdentity("/owner/name"), "name");
  assert.equal(await repoIdentity("owner/"), "owner");
});

test("a repository's origin remote names its identity, over https as over ssh, and its clones share one file", async () => {
  const root = await workspace();
  const dir = join(root, "memory");
  const https = await repoWithOrigin(join(root, "clones", "widget-https"), "https://github.com/Acme/Widget.git");
  const ssh = await repoWithOrigin(join(root, "clones", "widget-ssh"), "git@github.com:acme/widget.git");
  const urlSsh = await repoWithOrigin(join(root, "clones", "widget-url"), "ssh://git@github.com/Acme/Widget.git");
  assert.equal(await repoIdentity(https), "Acme/Widget");
  assert.equal(await repoIdentity(ssh), "acme/widget");
  assert.equal(await repoIdentity(urlSsh), "Acme/Widget");
  assert.equal(repoSlug(await repoIdentity(https)), repoSlug(await repoIdentity(ssh)));

  const memory = await appendMemoryNotes({ dir, repo: https, notes: ["widget's note"], at: "2025-01-01T00:00:00.000Z" });
  assert.equal(memory.repo, "acme-widget");
  assert.equal(memory.slug, "acme-widget");
  assert.equal(memory.path, join(dir, "acme-widget.md"));
  assert.equal(fileHeader(memory.text), "Acme/Widget", "the header names the identity, not the path");
  assert.deepEqual(await readdir(dir), ["acme-widget.md"]);

  // Two clones of one origin at different paths are one repository: the ssh remote lands in the same file.
  const shared = await appendMemoryNotes({ dir, repo: ssh, notes: ["the ssh clone's note"], at: "2025-01-02T00:00:00.000Z" });
  assert.equal(shared.path, memory.path);
  assert.equal(shared.repo, "acme-widget");
  assert.deepEqual(noteTexts(shared.text), ["widget's note", "the ssh clone's note"]);
  assert.equal(fileHeader(await readFile(memory.path, "utf8")), "Acme/Widget");
  assert.deepEqual(await readdir(dir), ["acme-widget.md"]);

  // A read by either clone's path, or by the identity, finds that one file.
  for (const repo of [https, ssh, urlSsh, "Acme/Widget"]) {
    const read = await readProjectMemory({ dir, repo });
    assert.equal(read.path, memory.path, `${repo} reads the one file`);
    assert.equal(read.repo, "acme-widget");
    assert.deepEqual(noteTexts(read.text), ["widget's note", "the ssh clone's note"]);
  }
});

test("a local-path remote and a repository with no git config key as the base name of their directory", async () => {
  const root = await workspace();
  const dir = join(root, "memory");
  const localPath = await repoWithOrigin(join(root, "repos", "srv-remote"), "/srv/git/origin.git");
  const fileUrl = await repoWithOrigin(join(root, "repos", "file-remote"), "file:///srv/git/origin.git");
  const noGit = join(root, "repos", "plain-clone");
  await mkdir(noGit, { recursive: true });
  assert.equal(await repoIdentity(localPath), "srv-remote", "a remote with no host names no owner/name");
  assert.equal(await repoIdentity(fileUrl), "file-remote");
  assert.equal(await repoIdentity(noGit), "plain-clone");
  // A config with only some other remote, or no origin at all, names no identity either.
  const upstream = join(root, "repos", "upstream-only");
  await mkdir(join(upstream, ".git"), { recursive: true });
  await writeFile(
    join(upstream, ".git", "config"),
    `[remote "upstream"]\n\turl = https://github.com/Acme/Widget.git\n`,
    "utf8",
  );
  assert.equal(await repoIdentity(upstream), "upstream-only");

  const memory = await appendMemoryNotes({ dir, repo: localPath, notes: ["the local remote's note"], at: "2025-01-01T00:00:00.000Z" });
  assert.equal(memory.repo, "srv-remote");
  assert.equal(memory.path, join(dir, "srv-remote.md"));
  assert.equal(fileHeader(memory.text), "srv-remote");

  const plain = await appendMemoryNotes({ dir, repo: noGit, notes: ["the clone without a config's note"], at: "2025-01-02T00:00:00.000Z" });
  assert.equal(plain.repo, "plain-clone");
  assert.equal(plain.path, join(dir, "plain-clone.md"));
  assert.equal(fileHeader(plain.text), "plain-clone");
  assert.deepEqual(noteTexts((await readProjectMemory({ dir, repo: noGit })).text), ["the clone without a config's note"]);
});

test("a worktree whose .git is a pointer file keys like its main repository", async () => {
  const root = await workspace();
  const dir = join(root, "memory");
  const main = await repoWithOrigin(join(root, "code", "widget"), "https://github.com/Acme/Widget.git");
  assert.equal(await repoIdentity(main), "Acme/Widget");

  // A real git worktree: its gitdir carries no config of its own, and `commondir` points at the main repository's.
  const worktree = join(root, "code", "widget-lane");
  const laneGitDir = join(main, ".git", "worktrees", "widget-lane");
  await mkdir(worktree, { recursive: true });
  await mkdir(laneGitDir, { recursive: true });
  await writeFile(join(worktree, ".git"), `gitdir: ${laneGitDir}\n`, "utf8");
  await writeFile(join(laneGitDir, "commondir"), "../..\n", "utf8");
  assert.equal(await repoIdentity(worktree), "Acme/Widget");

  // A gitdir that carries its own config answers from it, through a relative `gitdir:` pointer.
  const moduleClone = join(root, "code", "widget-module");
  const moduleGitDir = join(main, ".git", "modules", "widget-module");
  await mkdir(moduleClone, { recursive: true });
  await mkdir(moduleGitDir, { recursive: true });
  await writeFile(join(moduleClone, ".git"), "gitdir: ../widget/.git/modules/widget-module\n", "utf8");
  await writeFile(join(moduleGitDir, "config"), `[remote "origin"]\n\turl = git@github.com:Acme/Widget.git\n`, "utf8");
  assert.equal(await repoIdentity(moduleClone), "Acme/Widget");

  // A pointer at nothing usable falls back to the directory's own base name.
  const broken = join(root, "code", "widget-broken");
  await mkdir(broken, { recursive: true });
  await writeFile(join(broken, ".git"), "gitdir: /nowhere/at/all\n", "utf8");
  assert.equal(await repoIdentity(broken), "widget-broken");

  // The main repository and every worktree of it are one file, and a read by any of their paths finds it.
  const memory = await appendMemoryNotes({ dir, repo: main, notes: ["the main clone's note"], at: "2025-01-01T00:00:00.000Z" });
  const lane = await appendMemoryNotes({ dir, repo: worktree, notes: ["the lane's note"], at: "2025-01-02T00:00:00.000Z" });
  assert.equal(lane.path, memory.path, "a lane worktree writes its main repository's file");
  assert.deepEqual(noteTexts(lane.text), ["the main clone's note", "the lane's note"]);
  assert.equal(fileHeader(await readFile(memory.path, "utf8")), "Acme/Widget");
  for (const repo of [main, worktree, moduleClone]) {
    const read = await readProjectMemory({ dir, repo });
    assert.equal(read.path, memory.path, `${repo} reads the one file`);
    assert.equal(read.repo, "acme-widget");
    assert.deepEqual(noteTexts(read.text), ["the main clone's note", "the lane's note"]);
  }
  assert.deepEqual(await readdir(dir), ["acme-widget.md"]);
});

/** The raw repository name a rendered file's first line names. */
function memoryHeader(repo: string): string {
  const line = renderMemory(repo, []).split("\n")[0] ?? "";
  return line.replace(/^<!-- repo: /u, "").replace(/ -->$/u, "");
}

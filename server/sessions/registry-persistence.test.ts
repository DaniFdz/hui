/**
 * Registry persistence checks: reads reuse the parsed cache while the file is
 * unchanged, an external rewrite invalidates it, and mutations waiting behind
 * one write share a single atomic write with isolated failures.
 */
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, test, vi } from "vitest";

// Fault injection and read counting live at the registry's filesystem boundary;
// every other filesystem call is real and isolated in a temporary home.
vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return { ...fs, readFile: vi.fn(fs.readFile), rename: vi.fn(fs.rename) };
});

const actual = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");

// The registry path is read once, at import time, so the throwaway home has to
// exist before the module loads.
const configHome = await actual.mkdtemp(join(tmpdir(), "hui-registry-persistence-"));
process.env["XDG_CONFIG_HOME"] = configHome;
const registryFile = join(configHome, "hui", "sessions.json");

const {
  createSessionGroup,
  readRegistry,
  readSessionGroups,
  readSessionRegistry,
  sessionRegistryWrites,
  SessionRegistryError,
  settleRegistryWrites,
  updateRegistry,
  updateSessionGroup,
  writeRegistry,
  writeRegistryDocument,
} = await import("./sessions.ts");
type SessionRecord = import("./sessions.ts").SessionRecord;

const mockedFs = await import("node:fs/promises");
const readFileMock = vi.mocked(mockedFs.readFile);
const renameMock = vi.mocked(mockedFs.rename);

/** A hook run before the real swap rename; tests use it to fail one write. */
let renameHook: ((from: string, to: string) => void) | null = null;
/** A gate awaited before the real swap rename; tests use it to hold one write in flight. */
let renameGate: (() => Promise<void>) | null = null;

beforeEach(() => {
  renameHook = null;
  renameGate = null;
  renameMock.mockClear();
  renameMock.mockImplementation(async (from, to) => {
    renameHook?.(String(from), String(to));
    const gate = renameGate;
    if (gate !== null) {
      renameGate = null;
      await gate();
    }
    await actual.rename(from, to);
  });
});

function record(id: string, patch: Partial<SessionRecord> = {}): SessionRecord {
  const now = new Date(2026, 0, 1).toISOString();
  return { id, title: id, group: "", cwd: "/tmp", tool: "pi", createdAt: now, updatedAt: now, ...patch };
}

/** How many times the gateway module actually read the registry file. */
function registryReads(): number {
  return readFileMock.mock.calls.filter(([path]) => path === registryFile).length;
}

function resetRegistryReads(): void {
  readFileMock.mockClear();
}

async function storedDocument(): Promise<{ version: number; sessions: SessionRecord[]; groups: { label: string }[] }> {
  return JSON.parse(await actual.readFile(registryFile, "utf8"));
}

function documentFor(sessions: SessionRecord[]): string {
  return `${JSON.stringify({ version: 2, sessions, groups: [] }, null, 2)}\n`;
}

test("an unchanged registry read reuses the cached parse without reading the file", async () => {
  await writeRegistry([record("cached")]);
  resetRegistryReads();
  const first = await readRegistry();
  const second = await readRegistry();
  assert.equal(registryReads(), 0, "a state this process just wrote is served from the cache");
  assert.equal(first, second, "both reads return the same parsed state");
  assert.deepEqual(first.map((session) => session.id), ["cached"]);

  // An external write is not the cache's state: it is read once and then cached.
  await actual.writeFile(registryFile, documentFor([record("external")]), "utf8");
  resetRegistryReads();
  const third = await readRegistry();
  const fourth = await readRegistry();
  assert.equal(registryReads(), 1, "the first read after an external change rereads once");
  assert.equal(third, fourth, "the next read reuses the cached parse");
  assert.deepEqual(third.map((session) => session.id), ["external"]);

  await actual.rm(registryFile);
  resetRegistryReads();
  assert.deepEqual(await readRegistry(), []);
  assert.deepEqual(await readRegistry(), []);
  assert.equal(registryReads(), 0, "a missing file is cached as missing without reading it");
});

test("an external rewrite invalidates the cache and a corrupt file is never cached or overwritten", async () => {
  await writeRegistry([record("alpha")]);
  assert.deepEqual((await readRegistry()).map((session) => session.id), ["alpha"]);

  // Same-size replacement through a rename: only the inode changes.
  const sameSize = documentFor([record("bravo")]);
  const temp = join(configHome, "hui", "swap.tmp");
  await actual.writeFile(temp, sameSize, "utf8");
  await actual.rename(temp, registryFile);
  resetRegistryReads();
  assert.deepEqual((await readRegistry()).map((session) => session.id), ["bravo"]);
  assert.equal(registryReads(), 1, "a replaced inode misses the cache and is read once");
  assert.deepEqual((await readRegistry()).map((session) => session.id), ["bravo"]);
  assert.equal(registryReads(), 1, "the fresh read is cached again");

  // In-place rewrite with different content also misses the cached identity.
  await actual.writeFile(registryFile, documentFor([record("charlie"), record("delta")]), "utf8");
  resetRegistryReads();
  assert.deepEqual((await readRegistry()).map((session) => session.id), ["charlie", "delta"]);
  assert.equal(registryReads(), 1);

  // Invalid JSON after a good cache is reported and never cached, nor replaced.
  const corrupt = "{ this is not json\n";
  await actual.writeFile(registryFile, corrupt, "utf8");
  resetRegistryReads();
  await assert.rejects(
    () => readRegistry(),
    (error: unknown) =>
      error instanceof SessionRegistryError && error.message === "HUI's session registry is not valid JSON.",
  );
  await assert.rejects(() => readRegistry(), SessionRegistryError);
  assert.equal(registryReads(), 2, "a corrupt file is read again instead of being served from a cache");
  await assert.rejects(
    () => updateRegistry((sessions) => [...sessions, record("must-not-appear")]),
    SessionRegistryError,
  );
  assert.equal(await actual.readFile(registryFile, "utf8"), corrupt, "a corrupt registry is never overwritten");

  await writeRegistry([]);
  assert.deepEqual(await readRegistry(), []);
});

test("waiting registry mutations share one atomic write and keep their order", async () => {
  await writeRegistry([record("base")]);
  const writes = sessionRegistryWrites();
  const first = updateRegistry((sessions) => {
    assert.deepEqual(sessions.map((session) => session.id), ["base"]);
    return [...sessions, record("first", { group: "Alpha" })];
  }).then(async (value) => {
    assert.ok((await storedDocument()).sessions.some((session) => session.id === "first"));
    return value;
  });
  const second = updateRegistry((sessions) => {
    assert.deepEqual(sessions.map((session) => session.id), ["base", "first"], "earlier changes in the batch are visible");
    return [...sessions, record("second", { group: "Gamma" })];
  }).then(async (value) => {
    assert.ok((await storedDocument()).sessions.some((session) => session.id === "second"));
    return value;
  });
  const group = createSessionGroup("Beta").then(async (value) => {
    assert.ok((await storedDocument()).groups.some((entry) => entry.label === "Beta"));
    return value;
  });

  const [firstResult, secondResult, groupResult] = await Promise.all([first, second, group]);
  assert.equal(sessionRegistryWrites() - writes, 1, "the whole batch lands in one physical write");
  assert.deepEqual(firstResult.map((session) => session.id), ["base", "first"]);
  assert.deepEqual(secondResult.map((session) => session.id), ["base", "first", "second"]);
  assert.deepEqual(groupResult, { label: "Beta" });

  const stored = await storedDocument();
  assert.deepEqual(stored.sessions.map((session) => session.id), ["base", "first", "second"]);
  assert.deepEqual(stored.groups.map((entry) => entry.label), ["Alpha", "Gamma", "Beta"]);
  assert.deepEqual(await readSessionGroups(), [{ label: "Alpha" }, { label: "Gamma" }, { label: "Beta" }]);
});

test("a throwing mutator rejects only itself and the rest of its batch still commits", async () => {
  await writeRegistry([record("base")]);
  const writes = sessionRegistryWrites();
  const results = await Promise.allSettled([
    updateRegistry((sessions) => [...sessions, record("kept")]),
    createSessionGroup("Dup"),
    createSessionGroup("Dup"),
    updateRegistry((sessions) => {
      assert.deepEqual(sessions.map((session) => session.id), ["base", "kept"], "the failure left the last good state");
      return [...sessions, record("later")];
    }),
  ]);
  assert.equal(results[0]?.status, "fulfilled");
  assert.equal(results[1]?.status, "fulfilled");
  assert.equal(results[2]?.status, "rejected");
  if (results[2]?.status === "rejected") assert.match(String(results[2].reason), /already exists/);
  assert.equal(results[3]?.status, "fulfilled");
  assert.equal(sessionRegistryWrites() - writes, 1, "the good changes shared one write");

  const stored = await storedDocument();
  assert.deepEqual(stored.sessions.map((session) => session.id), ["base", "kept", "later"]);
  assert.deepEqual(stored.groups.map((entry) => entry.label), ["Dup"]);

  // The queue keeps working after a rejected mutation.
  await updateRegistry((sessions) => [...sessions, record("next")]);
  assert.deepEqual((await readRegistry()).map((session) => session.id), ["base", "kept", "later", "next"]);
});

test("a mutation enqueued while a write is in flight joins the next shared write", async () => {
  await writeRegistry([record("base")]);
  const writes = sessionRegistryWrites();
  let renameEntered!: () => void;
  const entered = new Promise<void>((resolve) => {
    renameEntered = resolve;
  });
  let releaseRename!: () => void;
  const release = new Promise<void>((resolve) => {
    releaseRename = resolve;
  });
  renameGate = async () => {
    renameEntered();
    await release;
  };

  let firstResolved = false;
  const first = updateRegistry((sessions) => [...sessions, record("first")]).then((value) => {
    firstResolved = true;
    return value;
  });
  await entered;
  assert.equal(firstResolved, false, "the caller is not answered while its write is still in flight");
  const second = updateRegistry((sessions) => {
    assert.deepEqual(sessions.map((session) => session.id), ["base", "first"]);
    return [...sessions, record("second")];
  });
  const third = updateRegistry((sessions) => {
    assert.deepEqual(sessions.map((session) => session.id), ["base", "first", "second"]);
    return [...sessions, record("third")];
  });
  // Pending changes are not visible to a read until their write commits.
  assert.deepEqual((await readRegistry()).map((session) => session.id), ["base"]);
  releaseRename();

  await Promise.all([first, second, third]);
  await settleRegistryWrites();
  assert.equal(sessionRegistryWrites() - writes, 2, "the waiting pair shared one second write");
  const stored = await storedDocument();
  assert.deepEqual(stored.sessions.map((session) => session.id), ["base", "first", "second", "third"]);
});

test("a failed registry write rejects its batch and leaves the committed state for the retry", async () => {
  await writeRegistry([record("base")]);
  const writes = sessionRegistryWrites();
  let failNextRename = true;
  renameHook = () => {
    if (!failNextRename) return;
    failNextRename = false;
    throw Object.assign(new Error("injected rename failure"), { code: "EIO" });
  };
  try {
    const results = await Promise.allSettled([
      updateRegistry((sessions) => [...sessions, record("lost-a")]),
      createSessionGroup("Lost"),
      updateRegistry((sessions) => [...sessions, record("lost-b")]),
    ]);
    for (const result of results) {
      assert.equal(result.status, "rejected");
      if (result.status === "rejected") {
        assert.ok(result.reason instanceof SessionRegistryError);
        assert.match(result.reason.message, /could not be written/);
      }
    }
    assert.equal(sessionRegistryWrites(), writes, "a failed write is not counted");
    // The cache and the file still hold the last committed state.
    resetRegistryReads();
    assert.deepEqual((await readRegistry()).map((session) => session.id), ["base"]);
    assert.equal(registryReads(), 0, "the failed write kept the committed cache");
    assert.deepEqual(await readSessionGroups(), []);
    const stored = await storedDocument();
    assert.deepEqual(stored.sessions.map((session) => session.id), ["base"]);
    assert.deepEqual(stored.groups, []);
  } finally {
    renameHook = null;
  }

  // The queue is not poisoned: the next mutation retries and commits.
  await updateRegistry((sessions) => [...sessions, record("after")]);
  assert.deepEqual((await readRegistry()).map((session) => session.id), ["base", "after"]);
  assert.equal(sessionRegistryWrites() - writes, 1, "only the retry wrote");
});

test("a successful write leaves no temporary file behind", async () => {
  const directory = join(configHome, "hui");
  const temporaries = async (): Promise<string[]> =>
    (await actual.readdir(directory))
      .filter((name) => name.startsWith("sessions.json.") && name.endsWith(".tmp"))
      .sort();
  await writeRegistry([record("temp-0")]);
  const before = await temporaries();
  await writeRegistry([record("temp-1"), record("temp-2")]);
  await createSessionGroup("Alpha");
  await updateRegistry((sessions) => [...sessions, record("temp-3")]);
  assert.deepEqual(await temporaries(), before, "each successful write renames its unique temporary file away");
});

test("a registry write emits the exact pretty-printed bytes", async () => {
  const now = "2026-01-01T00:00:00.000Z";
  await writeRegistry([]);
  assert.equal(
    await actual.readFile(registryFile, "utf8"),
    `{\n  "version": 2,\n  "sessions": [],\n  "groups": []\n}\n`,
  );

  const small = record("small", { title: "Small", group: "Alpha", createdAt: now, updatedAt: now });
  await writeRegistry([small]);
  assert.equal(
    await actual.readFile(registryFile, "utf8"),
    `{\n  "version": 2,\n  "sessions": [\n    {\n      "id": "small",\n      "title": "Small",\n      "group": "Alpha",\n      "cwd": "/tmp",\n      "tool": "pi",\n      "createdAt": "${now}",\n      "updatedAt": "${now}"\n    }\n  ],\n  "groups": [\n    {\n      "label": "Alpha"\n    }\n  ]\n}\n`,
  );

  // Non-alphabetical keys, nested data, escaped strings, an empty object and
  // an explicit undefined optional key all match JSON.stringify's output.
  const tricky = {
    updatedAt: now,
    id: "tricky",
    title: "quote \" slash \\ newline\n tab\t unicode \u00e9 \u2028",
    group: "Beta",
    cwd: "/work/tricky",
    tool: "pi",
    worker: undefined,
    watches: ["a", "b"],
    subagent: {
      taskId: "t-1",
      task: "Nested \"task\"\nline",
      status: "running" as const,
      startedAt: now,
      updatedAt: now,
      collect: true as const,
    },
    connectors: {},
    createdAt: now,
  } as unknown as SessionRecord;
  const other = record("other", { group: "Alpha", createdAt: now, updatedAt: now });
  const sessions = [tricky, other];
  const document = {
    version: 2,
    sessions,
    groups: [{ label: "Alpha" }, { label: "Beta" }],
  };
  await writeRegistry(sessions);
  assert.equal(await actual.readFile(registryFile, "utf8"), `${JSON.stringify(document, null, 2)}\n`);

  // Reusing the cached fragment for one record and serializing the other still
  // yields the same bytes as serializing the whole document.
  const changed = record("other", { title: "Changed", group: "Alpha", createdAt: now, updatedAt: now });
  await writeRegistry([tricky, changed]);
  assert.equal(
    await actual.readFile(registryFile, "utf8"),
    `${JSON.stringify({ version: 2, sessions: [tricky, changed], groups: [{ label: "Alpha" }, { label: "Beta" }] }, null, 2)}\n`,
  );

  // The raw doctor document path shares the atomic writer and keeps its own
  // stringified shape and key order.
  const rawDocument = {
    groups: [{ label: "Raw", cwd: "/raw", connectors: {} }],
    version: 2,
    sessions: [tricky],
    extra: { empty: {}, list: [1, "two", null], note: "line\nbreak" },
  };
  await writeRegistryDocument(rawDocument);
  assert.equal(
    await actual.readFile(registryFile, "utf8"),
    `${JSON.stringify(rawDocument, null, 2)}\n`,
  );
});

test("a registry write reuses unchanged chunks across a multi-chunk document", async () => {
  const now = "2026-01-01T00:00:00.000Z";
  const sessions = Array.from({ length: 130 }, (_, index) =>
    record(`chunk-${String(index).padStart(3, "0")}`, {
      title: `Title ${index}`,
      group: index % 2 === 0 ? "Alpha" : "Beta",
      createdAt: now,
      updatedAt: now,
    }),
  );
  const groups = [{ label: "Alpha" }, { label: "Beta" }];
  const stringify = vi.spyOn(JSON, "stringify");
  const recordSerializations = (): number =>
    stringify.mock.calls.filter((args) => {
      const value: unknown = args[0];
      return typeof value === "object" && value !== null && "id" in value;
    }).length;
  try {
    await writeRegistry(sessions);
    assert.equal(recordSerializations(), 130, "the first write serializes every record");
    assert.equal(
      await actual.readFile(registryFile, "utf8"),
      `${JSON.stringify({ version: 2, sessions, groups }, null, 2)}\n`,
    );

    // A middle record falls in the second 64-record chunk; the chunks before
    // and after it keep their old references and rendered buffers.
    const changed = [...sessions];
    changed[70] = { ...sessions[70]!, title: "Changed middle" };
    await writeRegistry(changed);
    assert.equal(
      recordSerializations(),
      130 + 64,
      "only the chunk holding the changed record is serialized again",
    );
    assert.equal(
      await actual.readFile(registryFile, "utf8"),
      `${JSON.stringify({ version: 2, sessions: changed, groups }, null, 2)}\n`,
      "bytes stay exact across chunk boundaries after a partial change",
    );
  } finally {
    stringify.mockRestore();
  }
});

test("a settle called on an idle queue waits for a write enqueued after it", async () => {
  await writeRegistry([record("settle-base")]);
  // Nothing is in flight, so the settle has only its own wait to suspend on;
  // the write enqueued in this same turn has to be waited for too.
  const settled = settleRegistryWrites();
  const write = updateRegistry((sessions) => [...sessions, record("settle-next")]);
  await settled;
  const stored = await storedDocument();
  assert.deepEqual(
    stored.sessions.map((session) => session.id),
    ["settle-base", "settle-next"],
    "the write enqueued right after the settle is already on disk when it resolves",
  );
  await write;
});

test("a written registry caches reader-visible normalization without rereading the file", async () => {
  const now = "2026-01-01T00:00:00.000Z";
  await writeRegistry([record("base", { createdAt: now, updatedAt: now })]);
  await createSessionGroup("Alpha");
  await updateSessionGroup("Alpha", { cwd: "  /work/trimmed  ", worker: "   " });
  await updateRegistry((sessions) => [
    ...sessions,
    {
      ...record("spaced", { createdAt: now, updatedAt: now }),
      title: "  Spaced Title  ",
      group: "  Alpha  ",
      cwd: "  /work/spaced  ",
      worker: undefined,
      tool: "  pi  ",
    },
  ]);

  resetRegistryReads();
  const cached = await readSessionRegistry();
  assert.equal(registryReads(), 0, "the write fills the cache without reading the file");
  const spaced = cached.sessions.find((session) => session.id === "spaced");
  assert.equal(spaced?.title, "Spaced Title");
  assert.equal(spaced?.group, "Alpha");
  assert.equal(spaced?.cwd, "/work/spaced");
  assert.equal(spaced?.tool, "pi");
  assert.equal(spaced !== undefined && "worker" in spaced, false, "an empty optional field is dropped");
  assert.deepEqual(cached.groups, [{ label: "Alpha", cwd: "/work/trimmed" }]);

  // Replace the file with identical bytes to force a fresh disk parse, and
  // check the cached normalization equals what reading the file produces.
  const bytes = await actual.readFile(registryFile, "utf8");
  const swap = join(configHome, "hui", "normalized-swap.tmp");
  await actual.writeFile(swap, bytes, "utf8");
  await actual.rename(swap, registryFile);
  resetRegistryReads();
  const fromDisk = await readSessionRegistry();
  assert.equal(registryReads(), 1, "the replaced file is read and parsed once");
  assert.deepEqual(fromDisk, cached, "the cached normalization matches reading the written bytes");
});

test("a write after reading a stored ungrouped session caches nothing a fresh read refuses", async () => {
  await actual.mkdir(join(configHome, "hui"), { recursive: true });
  await actual.writeFile(
    registryFile,
    `${JSON.stringify({ version: 2, sessions: [record("stored-ungrouped", { group: "ungrouped" })], groups: [] }, null, 2)}\n`,
    "utf8",
  );
  // A stored session keeps its label and the read synthesizes a group for it;
  // that synthetic group is not a group the registry would accept from disk.
  assert.deepEqual((await readRegistry()).map((session) => session.id), ["stored-ungrouped"]);

  await updateRegistry((sessions) => [...sessions, record("after")]);
  // The cache must not serve the unvalidated synthetic group: the next read
  // validates the written file from disk exactly as a fresh reader would.
  await assert.rejects(() => readRegistry(), SessionRegistryError);

  await writeRegistry([]);
});

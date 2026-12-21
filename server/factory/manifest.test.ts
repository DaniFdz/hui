/** The node `state.yaml` manifest: strict keys and types, bounded fields, the empty list a node leaves when it did
 * nothing, `blocked_by` as one optional line of text, and the YAML document a node writes read back unchanged. */
import assert from "node:assert/strict";
import { test } from "vitest";

import {
  ManifestValidationError,
  NODE_MANIFEST_LIMITS,
  nodeManifestToYaml,
  parseNodeManifest,
  validateNodeManifest,
} from "./manifest.ts";
import type { NodeManifest } from "./manifest.ts";

const BASE: NodeManifest = {
  node: "implement",
  attempt: 2,
  status: "ok",
  summary: "Added the recovery-code field and its test.",
  artifacts: ["runs/lane-1/implement/report.md", "artifacts/lane-1/typecheck.log"],
  checks: [
    { cmd: "npm run typecheck", exit: 0, ref: "artifacts/lane-1/typecheck.log" },
    { cmd: "npm test -- server/login.test.ts", exit: 0 },
  ],
  findings: [{ severity: "nit", title: "The form label could be shorter", files: ["src/views/login.ts"] }],
  escalations: [{ tier: 2, reason: "Two layouts are equally defensible", proposed_resolution: "Keep the current one" }],
  followups: [{ title: "Extract the field", problem: "The form is getting long.", severity: "nit", files: ["src/views/login.ts"] }],
  memory_notes: ["The login test needs a fixture user."],
};

test("a complete node manifest validates field by field", () => {
  assert.deepEqual(validateNodeManifest(BASE), BASE);
});

test("a node that reported nothing but its status still validates, with every list empty", () => {
  const minimal = validateNodeManifest({ node: "plan", attempt: 1, status: "blocked", summary: "Waiting on a decision", blocked_by: "Which route?" });
  assert.deepEqual(minimal, {
    node: "plan",
    attempt: 1,
    status: "blocked",
    summary: "Waiting on a decision",
    artifacts: [],
    checks: [],
    findings: [],
    escalations: [],
    followups: [],
    memory_notes: [],
    blocked_by: "Which route?",
  });
});

test("an unknown key, a wrong type or a missing required field is refused naming the field", () => {
  assert.throws(() => validateNodeManifest({ ...BASE, verdict: "advance" }), (error: unknown) =>
    error instanceof ManifestValidationError && /unknown key "verdict"/u.test(error.message));
  assert.throws(() => validateNodeManifest({ ...BASE, attempt: "two" }), (error: unknown) =>
    error instanceof ManifestValidationError && /attempt must be an integer/u.test(error.message));
  assert.throws(() => validateNodeManifest({ ...BASE, status: "done" }), (error: unknown) =>
    error instanceof ManifestValidationError && /status must be one of/u.test(error.message));
  assert.throws(() => validateNodeManifest({ ...BASE, summary: "" }), (error: unknown) =>
    error instanceof ManifestValidationError && /summary must not be empty/u.test(error.message));
  const withoutNode: Record<string, unknown> = { ...BASE };
  delete withoutNode["node"];
  assert.throws(() => validateNodeManifest(withoutNode), (error: unknown) =>
    error instanceof ManifestValidationError && /node must be a string/u.test(error.message));
  assert.throws(() => validateNodeManifest(["not", "a", "mapping"]), ManifestValidationError);
  assert.throws(() => validateNodeManifest({ ...BASE, checks: { cmd: "npm test" } }), (error: unknown) =>
    error instanceof ManifestValidationError && /checks must be a list/u.test(error.message));
  assert.throws(() => validateNodeManifest({ ...BASE, checks: [{ cmd: "npm test", exit: 0, output: "…" }] }), (error: unknown) =>
    error instanceof ManifestValidationError && /unknown key "output" in checks\[0\]/u.test(error.message));
  assert.throws(() => validateNodeManifest({ ...BASE, checks: [{ cmd: "npm test" }] }), (error: unknown) =>
    error instanceof ManifestValidationError && /checks\[0\]\.exit must be an integer/u.test(error.message));
  assert.throws(() => validateNodeManifest({ ...BASE, findings: [{ severity: "major", title: "x", files: [] }] }), (error: unknown) =>
    error instanceof ManifestValidationError && /findings\[0\]\.severity must be one of/u.test(error.message));
  assert.throws(() => validateNodeManifest({ ...BASE, escalations: [{ tier: 0, reason: "r", proposed_resolution: "p" }] }), (error: unknown) =>
    error instanceof ManifestValidationError && /tier must be between 1 and 5/u.test(error.message));
});

test("every field is bounded, and a value past its cap is refused rather than clipped", () => {
  assert.throws(() => validateNodeManifest({ ...BASE, summary: "s".repeat(NODE_MANIFEST_LIMITS.summary + 1) }), (error: unknown) =>
    error instanceof ManifestValidationError && /summary is at most 2000 characters/u.test(error.message));
  assert.throws(
    () => validateNodeManifest({ ...BASE, artifacts: Array.from({ length: NODE_MANIFEST_LIMITS.artifacts + 1 }, (_, index) => `a-${index}`) }),
    (error: unknown) => error instanceof ManifestValidationError && /artifacts carries at most 50 entries/u.test(error.message),
  );
  assert.throws(() => validateNodeManifest({ ...BASE, memory_notes: ["n".repeat(NODE_MANIFEST_LIMITS.memoryNote + 1)] }), (error: unknown) =>
    error instanceof ManifestValidationError && /memory_notes\[0\] is at most 2000 characters/u.test(error.message));
  assert.throws(
    () => validateNodeManifest({ ...BASE, followups: [{ title: "t", problem: "p", severity: "s", files: Array.from({ length: NODE_MANIFEST_LIMITS.findingFiles + 1 }, () => "f") }] }),
    (error: unknown) => error instanceof ManifestValidationError && /followups\[0\]\.files carries at most 50 entries/u.test(error.message),
  );
  assert.throws(() => validateNodeManifest({ ...BASE, attempt: NODE_MANIFEST_LIMITS.attemptMax + 1 }), ManifestValidationError);
});

test("a manifest's text is bounded as a whole, not only field by field", () => {
  // Every entry here is legal on its own: 20 commands of 1500 characters and 20 notes of 900 add up past the cap,
  // and a document that big would be kept on a stage run and drawn by a lane's own detail route.
  const checks = Array.from({ length: 20 }, (_, index) => ({ cmd: `${index}`.padEnd(1500, "x"), exit: 0 }));
  const memoryNotes = Array.from({ length: 20 }, (_, index) => `${index}`.padEnd(900, "y"));
  assert.ok(checks.every((check) => check.cmd.length <= NODE_MANIFEST_LIMITS.command));
  assert.ok(memoryNotes.every((note) => note.length <= NODE_MANIFEST_LIMITS.memoryNote));
  assert.throws(
    () => validateNodeManifest({ ...BASE, checks, memory_notes: memoryNotes }),
    (error: unknown) => error instanceof ManifestValidationError && /characters of text in total/u.test(error.message),
  );
  // The same fields stay legal while the document fits: the bound is on the sum, not on how much one field may carry.
  const roomy = validateNodeManifest({ ...BASE, memory_notes: Array.from({ length: 4 }, (_, index) => `${index}`.padEnd(2000, "z")) });
  assert.equal(roomy.memory_notes.length, 4);
});

test("blocked_by is one line of text: a list or an empty string is refused, and a bare key reads as absent", () => {
  const listShaped = (error: unknown): boolean =>
    error instanceof ManifestValidationError
    && /blocked_by is one line of text, not a list/u.test(error.message)
    && /write it only when status is blocked, and omit the key otherwise/u.test(error.message);
  assert.throws(() => validateNodeManifest({ ...BASE, blocked_by: [] }), listShaped);
  assert.throws(() => validateNodeManifest({ ...BASE, blocked_by: ["waiting on the design"] }), listShaped);
  assert.throws(() => validateNodeManifest({ ...BASE, blocked_by: "" }), (error: unknown) =>
    error instanceof ManifestValidationError && /blocked_by must not be empty/u.test(error.message));
  assert.throws(() => validateNodeManifest({ ...BASE, blocked_by: 7 }), (error: unknown) =>
    error instanceof ManifestValidationError && /blocked_by must be a string/u.test(error.message));

  // A bare `blocked_by:` key is YAML null: the node said nothing, the same as omitting the key.
  const bare = parseNodeManifest([
    "node: implement",
    "attempt: 1",
    "status: ok",
    "summary: Nothing blocked this attempt",
    "blocked_by:",
    "",
  ].join("\n"));
  assert.equal("blocked_by" in bare, false, "a bare key leaves the field out of the manifest");
  assert.deepEqual(bare, {
    node: "implement",
    attempt: 1,
    status: "ok",
    summary: "Nothing blocked this attempt",
    artifacts: [],
    checks: [],
    findings: [],
    escalations: [],
    followups: [],
    memory_notes: [],
  });
});

test("a list-shaped field of the wrong element type is refused naming the field and its index", () => {
  assert.throws(() => validateNodeManifest({ ...BASE, memory_notes: ["a note", { note: "a mapping" }] }), (error: unknown) =>
    error instanceof ManifestValidationError && /memory_notes\[1\] must be a string/u.test(error.message));
  assert.throws(() => validateNodeManifest({ ...BASE, artifacts: [{ path: "a" }] }), (error: unknown) =>
    error instanceof ManifestValidationError && /artifacts\[0\] must be a string/u.test(error.message));
});

test("a state.yaml document parses into the same manifest it was written from", () => {
  const yaml = nodeManifestToYaml(BASE);
  assert.deepEqual(parseNodeManifest(yaml), BASE);
  assert.match(yaml, /^node: implement$/mu);
  assert.match(yaml, /^status: ok$/mu);
});

test("a hand-written state.yaml is read as a node writes it, and bad YAML is refused like a bad field", () => {
  const manifest = parseNodeManifest([
    "node: verify",
    "attempt: 1",
    "status: failed",
    "summary: The login test still fails",
    "artifacts: []",
    "checks:",
    "  - cmd: npm test -- server/login.test.ts",
    "    exit: 1",
    "    ref: artifacts/lane-1/login.log",
    "findings:",
    "  - severity: blocking",
    "    title: The recovery code is not accepted",
    "    files: [src/views/login.ts, server/login.test.ts]",
    "escalations: []",
    "followups: []",
    "memory_notes: []",
    "",
  ].join("\n"));
  assert.equal(manifest.status, "failed");
  assert.equal(manifest.checks[0]!.exit, 1);
  assert.equal(manifest.findings[0]!.severity, "blocking");
  assert.deepEqual(manifest.findings[0]!.files, ["src/views/login.ts", "server/login.test.ts"]);
  assert.throws(() => parseNodeManifest("node: [unclosed"), (error: unknown) =>
    error instanceof ManifestValidationError && /invalid YAML/u.test(error.message));
  // A plain scalar holding a colon-space (a failing check's ref) is refused with a hint to quote it, and quoting it parses.
  const lines = (ref: string) => [
    "node: verify",
    "attempt: 1",
    "status: failed",
    "summary: x",
    "artifacts: []",
    "checks:",
    "  - cmd: vitest",
    "    exit: 127",
    `    ref: ${ref}`,
    "findings: []",
    "escalations: []",
    "followups: []",
    "memory_notes: []",
    "",
  ].join("\n");
  assert.throws(() => parseNodeManifest(lines("vitest: command not found")), (error: unknown) =>
    error instanceof ManifestValidationError && /invalid YAML/u.test(error.message) && /may need quoting/u.test(error.message)
    && /\nA value may need quoting: /u.test(error.message));
  assert.equal(parseNodeManifest(lines('"vitest: command not found"')).checks[0]!.ref, "vitest: command not found");
  assert.throws(() => parseNodeManifest("just a string"), ManifestValidationError);
});

import assert from "node:assert/strict";
import { test } from "vitest";
import { parseWorkViewRef, registerWorkViewKind, workViewKey } from "../../lib/work-pane.ts";
import { artifactsWorkViewKind } from "./artifacts.ts";

test("artifactsWorkViewKind is a single-instance Work view with a stable ref and key", () => {
  registerWorkViewKind(artifactsWorkViewKind);
  const ref = artifactsWorkViewKind.create("s1");
  assert.deepEqual(ref, { kind: "artifacts" });
  assert.equal(artifactsWorkViewKind.single, true);
  assert.equal(workViewKey(ref), "artifacts");
  assert.equal(artifactsWorkViewKind.title(ref), "Artifacts");
  assert.deepEqual(parseWorkViewRef({ kind: "artifacts" }), { kind: "artifacts" });
});

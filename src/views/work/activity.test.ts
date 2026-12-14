import assert from "node:assert/strict";
import { test } from "vitest";
import { defaultWorkViewKey, parseWorkViewRef } from "../../lib/work-pane.ts";
import { activityWorkViewKind } from "./activity.ts";

test("activity Work view has a single stable ref, icon and shortcut", () => {
  const ref = { kind: "activity" as const };
  assert.equal(activityWorkViewKind.kind, "activity");
  assert.equal(activityWorkViewKind.label, "Activity");
  assert.equal(activityWorkViewKind.single, true);
  assert.deepEqual(activityWorkViewKind.create("session-a"), ref);
  assert.equal(activityWorkViewKind.key(ref), "activity");
  assert.equal(activityWorkViewKind.key(ref), defaultWorkViewKey(ref));
  assert.equal(activityWorkViewKind.title(ref), "Activity");
  assert.equal(activityWorkViewKind.shortcut, "Mod+Alt+Shift+KeyA");
  assert.match(activityWorkViewKind.icon.strings.join(""), /width="16" height="16"/u);
  assert.deepEqual(parseWorkViewRef(ref, () => true), ref);
});

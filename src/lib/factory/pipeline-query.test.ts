/** The pipeline read's queries: which repositories a Factory screen asks the gateway to resolve layers for. */
import assert from "node:assert/strict";
import { test } from "vitest";
import type { SessionGroup } from "../../api/schema/sessions.ts";
import { pipelineQueriesForGroups, repositoryOfGroup } from "./pipeline-query.ts";

const group = (label: string, overrides: Partial<SessionGroup> = {}): SessionGroup => ({
  label,
  sessions: [],
  ...overrides,
});

test("a group's own Factory repository wins over the directory its sessions share", () => {
  assert.equal(repositoryOfGroup(group("factory", { cwd: "/work/factory", factory: { cwd: "/repo" } })), "/repo");
  assert.equal(repositoryOfGroup(group("factory", { cwd: " /work/factory " })), "/work/factory");
  assert.equal(repositoryOfGroup(group("factory", { cwd: "/work/factory", factory: { pipeline: "default-sdlc" } })), "/work/factory");
  assert.equal(repositoryOfGroup(group("factory", { factory: { cwd: "  " } })), "", "a blank Factory repository names nothing");
  assert.equal(repositoryOfGroup(undefined), "", "an unknown group names no repository");
});

test("a Factory screen reads the global layers and then one query per distinct repository, in group order", () => {
  const groups = [
    group("Empty"),
    group("Sandbox", { cwd: "/work/sandbox", factory: { cwd: "/repo-a" } }),
    group("Same", { cwd: "/repo-a" }),
    group("Other", { cwd: "/repo-b" }),
    group("Blank", { cwd: "  " }),
  ];
  assert.deepEqual(pipelineQueriesForGroups(groups), [{}, { cwd: "/repo-a" }, { cwd: "/repo-b" }]);
  assert.deepEqual(pipelineQueriesForGroups([]), [{}], "no group still reads the global layers");
});

/** A group chief's title carries its group after the middle dot; a normal title does not grant the chief's tools. An
 * Autonomous session's chief is its group's, else the Chief of Staff of no group, unless a chief already watches it. A
 * chief keeps the role its record marks when the operator renames it. */
import assert from "node:assert/strict";
import { test } from "vitest";
import { chiefGroupLabel, chiefToWatch, isChiefBot, isChiefTitle } from "./chief-title.ts";

test("a Chief of Staff title is the seeded one or a group chief's suffix", () => {
  assert.equal(isChiefTitle("Chief of Staff"), true);
  assert.equal(isChiefTitle("Chief of Staff · critical path"), true);
  assert.equal(isChiefTitle(" Critical Path Bot "), false);
  assert.equal(isChiefTitle("Chief of Staff Assistant"), false);
  assert.equal(isChiefTitle(undefined), false);
});

test("a bot keeps the chief role its record marks after a rename, and a record from before the field reads by its title", () => {
  const renamed = { chief: true as const, title: "Release helper" };
  assert.equal(isChiefBot(renamed), true, "the field decides, whatever the title says now");
  assert.equal(chiefGroupLabel({ ...renamed, group: "Releases" }), "Releases", "and its chat keeps working in its group");
  assert.equal(chiefToWatch([{ ...renamed, sessionId: "rel-chat" }], [], { id: "task", group: "Releases" })?.sessionId, "rel-chat");
  assert.equal(isChiefBot({ title: "Chief of Staff · Payments" }), true, "a record written before the field is still a chief");
  assert.equal(chiefGroupLabel({ title: "Chief of Staff · Payments", group: "Payments" }), "Payments");
  assert.equal(isChiefBot({ title: "Release helper" }), false);
  assert.equal(isChiefBot(undefined), false, "a session whose bot no longer exists");
});

test("an Autonomous session's new chief is its group's, else the Chief of Staff of no group, and none while a chief watches it", () => {
  const seeded = { id: "seeded", title: "Chief of Staff", sessionId: "seeded-chat" };
  const payments = { id: "payments", title: "Chief of Staff · Payments", group: "Payments", sessionId: "payments-chat" };
  const helper = { id: "helper", title: "Release helper", group: "Releases", sessionId: "helper-chat" };
  const archived = { id: "archived", title: "Chief of Staff · Search", group: "Search", archived: true, sessionId: "search-chat" };
  const bots = [helper, archived, payments, seeded];
  const unwatched = [{ id: "seeded-chat" }, { id: "payments-chat" }, { id: "helper-chat", watches: ["task"] }];
  assert.equal(chiefToWatch(bots, unwatched, { id: "task", group: "Payments" })?.id, "payments");
  assert.equal(chiefToWatch(bots, unwatched, { id: "task", group: "" })?.id, "seeded");
  assert.equal(chiefToWatch(bots, unwatched, { id: "task", group: "Releases" })?.id, "seeded");
  assert.equal(chiefToWatch(bots, unwatched, { id: "task", group: "Search" })?.id, "seeded");
  assert.equal(chiefToWatch([helper, payments], unwatched, { id: "task", group: "Releases" }), undefined);
  assert.equal(chiefToWatch(bots, [{ id: "seeded-chat", watches: ["task"] }], { id: "task", group: "Payments" }), undefined);
});

test("only a Chief of Staff's group lends its project and machine; a bot the operator filed under one keeps its own", () => {
  assert.equal(chiefGroupLabel({ title: "Chief of Staff · Payments", group: "Payments" }), "Payments");
  assert.equal(chiefGroupLabel({ title: "Chief of Staff" }), undefined, "the seeded chief is of no group");
  assert.equal(chiefGroupLabel({ title: "Release helper", group: "Releases" }), undefined, "a group is an ordinary field");
  assert.equal(chiefGroupLabel({ group: "Releases" }), undefined);
  assert.equal(chiefGroupLabel({ title: "Chief of Staff Assistant", group: "Releases" }), undefined);
  assert.equal(chiefGroupLabel(undefined), undefined, "a session whose bot no longer exists");
});

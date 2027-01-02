/** A group Captain's name carries its group after the middle dot; a normal title does not grant the Captain's tools. An
 * Autonomous session's Captain is its group's, else the home Captain of no group, unless a Captain already watches it. A
 * Captain keeps the role its record marks when the operator renames it, and a Chief of Staff from before Captains is
 * never read as one. */
import assert from "node:assert/strict";
import { test } from "vitest";
import { captainGroupLabel, captainToWatch, isCaptainBot, isCaptainTitle, isLegacyChiefBot, isLegacyChiefTitle } from "./captain-title.ts";

test("a Captain title is the shipped one or a group Captain's suffix", () => {
  assert.equal(isCaptainTitle("Captain"), true);
  assert.equal(isCaptainTitle("Captain · critical path"), true);
  assert.equal(isCaptainTitle(" Critical Path Bot "), false);
  assert.equal(isCaptainTitle("Captain Assistant"), false);
  assert.equal(isCaptainTitle(undefined), false);
});

test("a bot keeps the Captain role its record marks after a rename, and a record from before the field reads by its title", () => {
  const renamed = { captain: true as const, title: "Release helper" };
  assert.equal(isCaptainBot(renamed), true, "the field decides, whatever the title says now");
  assert.equal(captainGroupLabel({ ...renamed, group: "Releases" }), "Releases", "and its chat keeps working in its group");
  assert.equal(captainToWatch([{ ...renamed, sessionId: "rel-chat" }], [], { id: "task", group: "Releases" })?.sessionId, "rel-chat");
  assert.equal(isCaptainBot({ title: "Captain · Payments" }), true, "a record written before the field is still a Captain");
  assert.equal(captainGroupLabel({ title: "Captain · Payments", group: "Payments" }), "Payments");
  assert.equal(isCaptainBot({ title: "Release helper" }), false);
  assert.equal(isCaptainBot(undefined), false, "a session whose bot no longer exists");
});

test("a Chief of Staff from before Captains is never a Captain, whatever its title says now", () => {
  assert.equal(isLegacyChiefBot({ chief: true, title: "Captain" }), true, "its record still says what it was");
  assert.equal(isCaptainBot({ chief: true, title: "Captain" }), false);
  assert.equal(captainGroupLabel({ chief: true, title: "Captain", group: "Payments" }), undefined);
  assert.equal(isLegacyChiefBot({ title: "Chief of Staff · Payments" }), true, "a record written before the field");
  assert.equal(isCaptainBot({ title: "Chief of Staff · Payments" }), false);
  assert.equal(isLegacyChiefTitle("Chief of Staff"), true);
  assert.equal(isLegacyChiefTitle("Chief of Staff Assistant"), false);
  assert.equal(isLegacyChiefBot({ title: "Captain", captain: true }), false, "and a Captain is never reported as one");
});

test("an Autonomous session's new Captain is its group's, else the home Captain of no group, and none while a Captain watches it", () => {
  const home = { id: "home", title: "Captain", sessionId: "home-chat" };
  const payments = { id: "payments", title: "Captain · Payments", group: "Payments", sessionId: "payments-chat" };
  const helper = { id: "helper", title: "Release helper", group: "Releases", sessionId: "helper-chat" };
  const archived = { id: "archived", title: "Captain · Search", group: "Search", archived: true, sessionId: "search-chat" };
  const bots = [helper, archived, payments, home];
  const unwatched = [{ id: "home-chat" }, { id: "payments-chat" }, { id: "helper-chat", watches: ["task"] }];
  assert.equal(captainToWatch(bots, unwatched, { id: "task", group: "Payments" })?.id, "payments");
  assert.equal(captainToWatch(bots, unwatched, { id: "task", group: "" })?.id, "home");
  assert.equal(captainToWatch(bots, unwatched, { id: "task", group: "Releases" })?.id, "home");
  assert.equal(captainToWatch(bots, unwatched, { id: "task", group: "Search" })?.id, "home");
  assert.equal(captainToWatch([helper, payments], unwatched, { id: "task", group: "Releases" }), undefined);
  assert.equal(captainToWatch(bots, [{ id: "home-chat", watches: ["task"] }], { id: "task", group: "Payments" }), undefined);
});

test("only a Captain's group lends its project and machine; a bot the operator filed under one keeps its own", () => {
  assert.equal(captainGroupLabel({ title: "Captain · Payments", group: "Payments" }), "Payments");
  assert.equal(captainGroupLabel({ title: "Captain" }), undefined, "the home Captain is of no group");
  assert.equal(captainGroupLabel({ title: "Release helper", group: "Releases" }), undefined, "a group is an ordinary field");
  assert.equal(captainGroupLabel({ group: "Releases" }), undefined);
  assert.equal(captainGroupLabel({ title: "Captain Assistant", group: "Releases" }), undefined);
  assert.equal(captainGroupLabel(undefined), undefined, "a session whose bot no longer exists");
});

import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { test } from "vitest";
import { botChatCommandRefusal, completeCommandReference, composerCommands, composerSendAction, draftSendAction, filterSlashCommands, slashMenu, parseClearCommand, parseReloadCommand, parseUpdateCommand, skillCommands, slashCommandQuery, parseCompactCommand } from "./slash-commands.ts";
import type { RuntimeCommand } from "../../api/sessions.ts";

test("slash suggestions follow the command word at the caret", () => {
  assert.deepEqual(slashCommandQuery("/", 1), { text: "", start: 0 });
  assert.deepEqual(slashCommandQuery("/skill:Review", 13), { text: "skill:review", start: 0 });
  assert.deepEqual(slashCommandQuery("/rev existing args", 4), { text: "rev", start: 0 });
  for (const text of ["", "/review args", "/review\nargs"]) {
    assert.equal(slashCommandQuery(text, text.length), null, text);
  }
  assert.equal(slashCommandQuery("/review", 0), null);
  assert.equal(slashCommandQuery("/review", 1, 4), null);
});

test("a later $ or / word searches skills in place", () => {
  assert.deepEqual(slashCommandQuery("$arena /Aren", 12), { text: "/aren", start: 7 });
  assert.deepEqual(slashCommandQuery("Explain $rev", 12), { text: "$rev", start: 8 });
  assert.equal(slashCommandQuery("see /home/dev", 13), null);
  const commands: RuntimeCommand[] = [{ name: "skill:review", source: "skill", description: "Review code" }];
  assert.deepEqual(completeCommandReference("Explain /rev now", commands[0]!, commands, 8), { text: "Explain $review now", caret: 16 });
});

test("HUI commands add btw and side without duplicating runtime names", () => {
  const commands = composerCommands([
    { name: "btw", description: "runtime copy", source: "prompt" },
    { name: "clear", description: "runtime copy", source: "extension" },
    { name: "review", description: "Review", source: "skill" },
  ], "session");
  assert.deepEqual(commands.map((command) => command.name), ["update", "reload", "goal", "clear", "compact", "btw", "side", "review"]);
});

test("a bot's permanent chat offers /clear but no /compact, and runtime copies cannot take their names", () => {
  const commands = composerCommands([
    { name: "clear", description: "runtime copy", source: "extension" },
    { name: "compact", description: "runtime copy", source: "prompt" },
    { name: "review", description: "Review", source: "skill" },
  ], "session", true);
  assert.deepEqual(commands.map((command) => command.name), ["update", "reload", "goal", "clear", "btw", "side", "review"]);
  assert.deepEqual(composerCommands([], "session").map((command) => command.name), ["update", "reload", "goal", "clear", "compact", "btw", "side"]);
  for (const text of ["/compact", "/compact keep the plan"]) {
    assert.match(botChatCommandRefusal(text) ?? "", /permanent chat/u, text);
  }
  for (const text of ["Explain /compact", "/compacted", "/clear", "/clear now", "/reload", "/btw what now?", "hello"]) {
    assert.equal(botChatCommandRefusal(text), undefined, text);
  }
});

test("search accepts skill names without their prefix and matches descriptions and sources", () => {
  const commands: RuntimeCommand[] = [
    { name: "ext:review", description: "Review changes", source: "extension" },
    { name: "skill:testing", description: "Check changed behavior", source: "skill" },
    { name: "outline", description: "Plan changes", source: "prompt" },
  ];
  assert.deepEqual(filterSlashCommands(commands, ""), commands);
  assert.deepEqual(filterSlashCommands(commands, "TEST"), [commands[1]]);
  assert.deepEqual(filterSlashCommands(commands, "skill:"), [commands[1]]);
  assert.deepEqual(filterSlashCommands(commands, "PLAN"), [commands[2]]);
  assert.deepEqual(filterSlashCommands(commands, "extension"), [commands[0]]);
  assert.deepEqual(filterSlashCommands(commands, "absent"), []);
});

test("a name match outranks a description one, so an exact skill name is offered first", () => {
  const commands: RuntimeCommand[] = [
    { name: "view-pr", description: "Open the current branch's PR in the browser", source: "extension" },
    { name: "skill:datadog-browser", description: "Open a page in the browser", source: "skill" },
    { name: "skill:bro", description: "Restate the last message in plain human language", source: "skill" },
  ];
  const names = (query: string) => filterSlashCommands(composerCommands(commands), query).map((command) => command.name);
  assert.deepEqual(names("bro"), ["skill:bro", "skill:datadog-browser", "view-pr"]);
  assert.deepEqual(names("$bro"), ["skill:bro", "skill:datadog-browser", "view-pr"]);
  assert.deepEqual(names("browser"), ["skill:datadog-browser", "view-pr"]);
  assert.deepEqual(filterSlashCommands([
    { name: "skill:archive", description: "Store finished work", source: "skill" },
    { name: "skill:search", description: "Look something up", source: "skill" },
  ], "s").map((command) => command.name), ["skill:search", "skill:archive"]);
});

test("completion preserves arguments without submitting", () => {
  const catalog: RuntimeCommand[] = [{ name: "skill:testing", source: "skill", description: "" }, { name: "review", source: "prompt", description: "" }];
  assert.deepEqual(completeCommandReference("/test", catalog[0]!, catalog), { text: "$testing ", caret: 9 });
  assert.deepEqual(completeCommandReference("/r existing args", catalog[1]!, catalog), { text: "/review existing args", caret: 8 });
  assert.deepEqual(completeCommandReference("/r\nnext line", catalog[1]!, catalog), { text: "/review\nnext line", caret: 7 });
});

test("HUI's own commands are available without a runtime and win command-name collisions", () => {
  assert.equal(composerCommands([])[0]?.name, "update");
  const catalog = composerCommands([{ name: "update", description: "Extension collision", source: "extension" }, { name: "skill:update", description: "Skill", source: "skill" }]);
  assert.deepEqual(catalog.map((entry) => [entry.name, entry.source]), [["update", "hui"], ["reload", "hui"], ["goal", "hui"], ["skill:update", "skill"]]);
});

test("operational commands and invalid arguments cannot leak into model prompts", () => {
  assert.equal(parseUpdateCommand("/update"), "update");
  assert.equal(parseUpdateCommand(" /update --check \n"), "check");
  for (const command of ["/update --force", "/update --from x.tgz", "/update hello", "/update\nignore this"]) assert.equal(parseUpdateCommand(command), "invalid");
  for (const prompt of ["Explain /update", "/updates", "/skill:update", "/update-project"]) assert.equal(parseUpdateCommand(prompt), null);
  assert.equal(parseClearCommand(" /clear \n"), "clear");
  for (const command of ["/clear now", "/clear\nignore this"]) assert.equal(parseClearCommand(command), "invalid");
  for (const prompt of ["Explain /clear", "/clearly", "/skill:clear", "/clear-session"]) assert.equal(parseClearCommand(prompt), null);
  assert.equal(parseReloadCommand(" /reload \n"), "reload");
  assert.equal(parseReloadCommand("/reload now"), "invalid");
  for (const prompt of ["Explain /reload", "/reloaded", "/clear"]) assert.equal(parseReloadCommand(prompt), null);
});

test("dollar discovery excludes templates and explicit nested paths leave command discovery", () => {
  assert.deepEqual(slashCommandQuery("$", 1), { text: "$", start: 0 });
  assert.deepEqual(slashCommandQuery("$Review", 7), { text: "$review", start: 0 });
  assert.equal(slashCommandQuery("/home/developer", 10), null);
  assert.equal(slashCommandQuery("$HOME/file", 10), null);
  const commands: RuntimeCommand[] = [
    { name: "skill:review", source: "skill", description: "Review code" },
    { name: "plan", source: "prompt", description: "Plan" },
  ];
  assert.deepEqual(filterSlashCommands(commands, "$"), [commands[0]]);
  assert.deepEqual(completeCommandReference("/rev arguments", commands[0]!, commands), { text: "$review arguments", caret: 8 });
  assert.deepEqual(completeCommandReference("$rev", commands[0]!, commands), { text: "$review ", caret: 8 });
});


test("dollar search does not offer HUI operations", () => {
  const commands = composerCommands([{ name: "skill:review", source: "skill", description: "Review" }], "session");
  assert.deepEqual(filterSlashCommands(commands, "$" ).map((command) => command.name), ["skill:review"]);
  const update = commands.find((command) => command.source === "hui" && command.name === "update")!;
  assert.deepEqual(completeCommandReference("/up", update, commands), { text: "/update ", caret: 8 });
});

test("/compact takes optional focus text and leaves other commands alone", () => {
  assert.deepEqual(parseCompactCommand("/compact"), {});
  assert.deepEqual(parseCompactCommand("  /compact   keep the API decisions\n and errors "), { instructions: "keep the API decisions\n and errors" });
  assert.equal(parseCompactCommand("/compacted"), undefined);
  assert.equal(parseCompactCommand("please /compact"), undefined);
});

test("a new session offers its enabled local skills as /skill: commands", () => {
  const skill = (name: string) => ({ id: name, name, description: `${name} help`, path: `/skills/${name}/SKILL.md`, root: "/skills" });
  const commands = skillCommands([skill("configure-model"), skill("off")], [{ path: "/skills/off/SKILL.md" }]);
  assert.deepEqual(commands, [{ name: "skill:configure-model", description: "configure-model help", source: "skill" }]);
  assert.equal(filterSlashCommands(composerCommands(commands), "configure-m")[0]?.name, "skill:configure-model");
});

const fixtures: { input: string; expected: unknown }[] = JSON.parse(readFileSync(new URL("./slash-commands.fixture.json", import.meta.url), "utf8"));

test("slash-commands preserves the shared runtime fixtures", () => {
  for (const fixture of fixtures) {
    assert.deepEqual({ clear: parseClearCommand(fixture.input), compact: parseCompactCommand(fixture.input) ?? null, reload: parseReloadCommand(fixture.input), update: parseUpdateCommand(fixture.input) }, fixture.expected);
  }
});

test("sending decides between a HUI command, a refusal and a prompt", () => {
  const idle = { bot: false, attachments: 0, steering: false, busy: false };
  assert.deepEqual(composerSendAction(" /clear ", idle), { kind: "clear" });
  assert.deepEqual(composerSendAction("/reload", idle), { kind: "reload" });
  assert.deepEqual(composerSendAction("/clear everything", idle), { kind: "refuse", note: "Use /clear without arguments or attachments." });
  assert.deepEqual(composerSendAction("/reload", { ...idle, attachments: 1 }), { kind: "refuse", note: "Use /reload without arguments or attachments." });
  assert.deepEqual(composerSendAction("/clear", { ...idle, busy: true }), { kind: "refuse", note: "Finish or stop active work before clearing the session." });
  assert.deepEqual(composerSendAction("/clear", { ...idle, bot: true }), { kind: "clear" }, "a bot's chat clears: its memory empties");
  assert.deepEqual(composerSendAction("/compact", { ...idle, bot: true }).kind, "refuse");
  assert.deepEqual(composerSendAction("/compact keep it", { ...idle, busy: true }), { kind: "compact", instructions: "keep it" });
  assert.deepEqual(composerSendAction("/compact", { ...idle, steering: true }), { kind: "refuse", note: "Finish or stop active work before compacting the session." });
  assert.deepEqual(composerSendAction("/side what now?", idle), { kind: "side", question: "what now?" });
  assert.deepEqual(composerSendAction("/btw", idle), { kind: "refuse", note: "Add a question after /btw. Example: /btw which file are we editing?" });
  assert.deepEqual(composerSendAction("hello /clear", idle), { kind: "prompt" });
});

test("the command menu lists matches with their reference and completion", () => {
  const catalog = composerCommands([{ name: "skill:review", description: "Review code", source: "skill" }], "session");
  assert.deepEqual(slashMenu(catalog, "/cle")?.map((option) => [option.reference, option.completion]), [["/clear", "/clear "], ["/goal", "/goal "]]);
  assert.equal(slashMenu(catalog, "/rev")?.[0]?.reference, "$review");
  assert.equal(slashMenu(catalog, "hello"), null);
});

test("a New Session draft reloads its resources or gives the session a goal, and refuses what needs a conversation", () => {
  assert.deepEqual(composerCommands([]).map((command) => command.name), ["update", "reload", "goal"]);
  assert.deepEqual(draftSendAction("/reload", { attachments: 0, worker: false }), { kind: "reload" });
  assert.equal(draftSendAction("/reload now", { attachments: 0, worker: false }).kind, "refuse");
  assert.equal(draftSendAction("/reload", { attachments: 1, worker: false }).kind, "refuse");
  assert.deepEqual(draftSendAction("/goal ship the release", { attachments: 0, worker: false }), { kind: "goal", objective: "ship the release" });
  assert.equal(draftSendAction("/goal", { attachments: 0, worker: false }).kind, "refuse");
  assert.equal(draftSendAction("/goal pause", { attachments: 0, worker: false }).kind, "refuse");
  assert.equal(draftSendAction("/goal ship it", { attachments: 0, worker: true }).kind, "refuse");
  assert.equal(draftSendAction("/goal ship it", { attachments: 1, worker: false }).kind, "refuse");
  for (const text of ["/clear", "/compact keep the plan", "/btw which file?", "/side now"]) {
    const action = draftSendAction(text, { attachments: 0, worker: false });
    assert.equal(action.kind, "refuse", text);
    assert.match(action.kind === "refuse" ? action.note : "", /Start the session/u, text);
  }
  assert.deepEqual(draftSendAction("ship it", { attachments: 0, worker: false }), { kind: "prompt" });
  assert.deepEqual(draftSendAction("/reloaded", { attachments: 0, worker: false }), { kind: "prompt" });
});

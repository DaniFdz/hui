import assert from "node:assert/strict";
import { test } from "vitest";

import type { WorktreeRow } from "../api/schema/worktrees.ts";
import { isMergedCleanupCandidate } from "../lib/worktrees.ts";
import { formatBytes } from "../lib/worktrees.ts";
import { matchingWorktrees, removalProgress, renderWorktreesPage, type WorktreesPageProps } from "./worktrees.ts";

function row(overrides: Partial<WorktreeRow>): WorktreeRow {
  return {
    repository: "/repo", path: "/wt", displayPath: "/wt", branch: "hui/topic", head: "abc", detached: false,
    managed: true, sessions: [], pullRequests: [], dirty: false, bytes: 1024,
    merged: false, risks: [], ...overrides,
  };
}

test("worktree filters combine scope and free text across branch, session and PR", () => {
  const rows = [
    row({ path: "/a", branch: "hui/merged", merged: true, pullRequests: [{ repository: "o/r", number: 7, url: "https://github.com/o/r/pull/7", state: "merged", title: "Fix drawer" }] }),
    row({ path: "/b", branch: "external", managed: false, risks: ["external"] }),
    row({ path: "/c", branch: "hui/busy", sessions: [{ id: "s", title: "Draft PR signals", archived: false }] }),
  ];
  assert.deepEqual(matchingWorktrees(rows, "", "hui").map((r) => r.path), ["/a", "/c"]);
  assert.deepEqual(matchingWorktrees(rows, "", "merged").map((r) => r.path), ["/a"]);
  assert.deepEqual(matchingWorktrees(rows, "drawer", "all").map((r) => r.path), ["/a"]);
  assert.deepEqual(matchingWorktrees(rows, "signals", "all").map((r) => r.path), ["/c"]);
});

test("merged cleanup requires confirmed clean state, no active session and no risk", () => {
  assert.equal(isMergedCleanupCandidate(row({ merged: true })), true);
  assert.equal(isMergedCleanupCandidate(row({ merged: true, dirty: true })), false);
  const { dirty: _dirty, ...unknownDirty } = row({ merged: true });
  assert.equal(isMergedCleanupCandidate(unknownDirty), false);
  assert.equal(isMergedCleanupCandidate(row({ merged: true, sessions: [{ id: "s", title: "t", archived: true }] })), true);
  assert.equal(isMergedCleanupCandidate(row({ merged: true, sessions: [{ id: "s", title: "t", archived: false }] })), false);
  assert.equal(isMergedCleanupCandidate(row({ merged: true, risks: ["locked"] })), false);
  assert.equal(isMergedCleanupCandidate(row({ merged: true, risks: ["running"] })), false);
  assert.equal(isMergedCleanupCandidate(row({ merged: true, managed: false })), false);
});

test("sizes use binary units and an em dash when unknown", () => {
  assert.equal(formatBytes(undefined), "—");
  assert.equal(formatBytes(512), "512 B");
  assert.equal(formatBytes(2048), "2 KiB");
  assert.equal(formatBytes(1.5 * 1024 ** 3), "1.5 GiB");
});

test("removal results name the branch and explain failures in plain words", async () => {
  const { readFileSync } = await import("node:fs");
  const source = readFileSync(new URL("./worktrees.ts", import.meta.url), "utf8");
  assert.match(source, /Couldn't remove/u);
  assert.match(source, /result\.label/u);
  assert.match(source, /onDismissResults/u);
});

test("worktree hover text uses HUI tooltips, never native titles", async () => {
  const { readFileSync } = await import("node:fs");
  const source = readFileSync(new URL("./worktrees.ts", import.meta.url), "utf8");
  assert.doesNotMatch(source, /\stitle=/u);
  assert.match(source, /worktree-path__text" data-hui-tooltip=\$\{row\.path\}/u);
  const shell = readFileSync(new URL("./shell.ts", import.meta.url), "utf8");
  assert.match(shell, /installTooltips\(\)/u);
});

test("any worktree can be removed manually, with its risks spelled out in a modal", async () => {
  const { readFileSync } = await import("node:fs");
  const source = readFileSync(new URL("./worktrees.ts", import.meta.url), "utf8");
  assert.doesNotMatch(source, /worktree-blocked|removable/u);
  assert.match(source, /class="hui-modal-dialog worktree-remove-dialog"/u);
  assert.match(source, /Delete worktree and changes/u);
});

function text(value: unknown): string {
  if (Array.isArray(value)) return value.map(text).join("");
  if (value && typeof value === "object" && "strings" in value && "values" in value) {
    const template = value as { strings: readonly string[]; values: unknown[] };
    return template.strings.map((part, i) => part + text(template.values[i])).join("");
  }
  return typeof value === "string" || typeof value === "number" ? String(value) : "";
}

/** The click handler of the one button labelled `label`, read from the template that draws it. */
function buttonAction(value: unknown, label: string): (event: unknown) => void {
  const found: ((event: unknown) => void)[] = [];
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    if (!node || typeof node !== "object" || !("strings" in node && "values" in node)) return;
    const template = node as { strings: readonly string[]; values: readonly unknown[] };
    const textAt = template.strings.findIndex((part) => part.includes(`>${label}<`));
    if (textAt >= 0) {
      const clickAt = template.strings.slice(0, textAt + 1).findLastIndex((part) => part.endsWith("@click="));
      const bound = clickAt < 0 ? undefined : template.values[clickAt];
      assert.equal(typeof bound, "function", `the ${label} button binds a click handler`);
      found.push(bound as (event: unknown) => void);
    }
    template.values.forEach(walk);
  };
  walk(value);
  assert.equal(found.length, 1, `one ${label} button in the page`);
  return found[0]!;
}

test("a filtered-empty table offers Clear filters, and an empty inventory does not", () => {
  const cleared: string[] = [];
  const props = {
    inventory: { worktrees: [row({ path: "/a", branch: "hui/merged", merged: true })], diagnostics: [], pending: false },
    loading: false, error: "", query: "no-such-branch", filter: "all", confirm: "", results: [],
    removing: new Set<string>(), removalSizes: new Map<string, number>(),
    onQuery: (query: string) => cleared.push(`query:${query}`),
    onFilter: (filter: string) => cleared.push(`filter:${filter}`),
  } as unknown as WorktreesPageProps;
  const page = text(renderWorktreesPage(props));
  assert.match(page, /No matching worktrees/u);
  assert.match(page, />Clear filters</u);
  buttonAction(renderWorktreesPage(props), "Clear filters")({});
  assert.deepEqual(cleared, ["query:", "filter:all"], "one press clears both the search and the scope filter");

  // A scope filter alone hides every row the same way.
  const scoped: string[] = [];
  const byScope = {
    ...props,
    query: "",
    filter: "merged",
    inventory: { worktrees: [row({ path: "/b", branch: "hui/open", merged: false })], diagnostics: [], pending: false },
    onQuery: (query: string) => scoped.push(`query:${query}`),
    onFilter: (filter: string) => scoped.push(`filter:${filter}`),
  } as unknown as WorktreesPageProps;
  assert.match(text(renderWorktreesPage(byScope)), />Clear filters</u);
  buttonAction(renderWorktreesPage(byScope), "Clear filters")({});
  assert.deepEqual(scoped, ["query:", "filter:all"]);

  // An inventory with no worktrees is the first-run state: nothing is filtered, so nothing is cleared.
  const unfiltered = text(renderWorktreesPage({
    ...props,
    query: "",
    inventory: { worktrees: [], diagnostics: [], pending: false },
  } as unknown as WorktreesPageProps));
  assert.match(unfiltered, /No worktrees yet/u);
  assert.equal(unfiltered.includes("Clear filters"), false);
});

test("a removal in progress keeps the page usable and says which worktree runs and which wait", () => {
  const rows = [
    row({ path: "/a", branch: "hui/big", bytes: 3 * 1024 ** 3, remainingBytes: 1024 ** 3, removal: "removing", merged: true }),
    row({ path: "/b", branch: "hui/next", merged: true }),
    row({ path: "/c", branch: "hui/other", merged: true }),
  ];
  const page = text(renderWorktreesPage({
    inventory: { worktrees: rows, diagnostics: [], pending: true },
    loading: false, error: "", query: "", filter: "all", confirm: "", results: [],
    removing: new Set(["/a", "/b"]),
    removalSizes: new Map([["/a", 3 * 1024 ** 3], ["/b", 1024 ** 3]]),
  } as unknown as WorktreesPageProps)).replace(/\s+/gu, " ");
  // 2 of the 4 GiB sent are gone.
  assert.match(page, /<progress max="100" value=50 aria-label="Worktree removal progress"><\/progress>50%/u);
  // Only the sentence is live; the percentage would be re-announced on every poll.
  assert.match(page, /worktree-progress"> <span class="session-run-spinner"[^>]*><\/span> <span role="status">Removing <span class="mono">hui\/big<\/span> \(3\.0 GiB\)… 1 more queued\./u);
  assert.match(page, /data-removal=removing> <span class="session-run-spinner"[^>]*><\/span><span class="sr-only">Removing…<\/span>/u);
  assert.match(page, /data-removal=queued> Queued/u);
  // Only the untouched row keeps its remove button, and cleanup offers only it.
  assert.deepEqual(page.match(/aria-label=Remove \S+/gu), ["aria-label=Remove hui/other"]);
  assert.match(page, /Clean up merged \(1\)/u);
});

test("removal progress counts finished worktrees in full, the one being deleted by what is left, queued ones not yet", () => {
  const gib = 1024 ** 3;
  const sizes = new Map([["/gone", 2 * gib], ["/a", 4 * gib], ["/b", 2 * gib]]);
  const rows = [
    row({ path: "/a", bytes: 4 * gib, remainingBytes: 3 * gib, removal: "removing" }),
    row({ path: "/b", bytes: 2 * gib }),
  ];
  // 2 GiB finished + 1 GiB of 4 deleted, out of 8 GiB.
  assert.equal(removalProgress({ removing: new Set(["/a", "/b"]), removalSizes: sizes }, rows), 3 / 8);
  // After a reload only the gateway's own report is left.
  assert.equal(removalProgress({ removing: new Set(), removalSizes: new Map() }, rows), 1 / 4);
  // Nothing is known about sizes yet.
  assert.equal(removalProgress({ removing: new Set(["/b"]), removalSizes: new Map([["/b", 0]]) }, [row({ path: "/b", bytes: undefined })]), undefined);
});

test("the status line stays between two removals and shows no percentage before anything is measured", () => {
  const page = text(renderWorktreesPage({
    inventory: { worktrees: [row({ path: "/b", branch: "hui/next" }), row({ path: "/c", branch: "hui/last" })], diagnostics: [], pending: true },
    loading: false, error: "", query: "", filter: "all", confirm: "", results: [],
    removing: new Set(["/b", "/c"]),
    removalSizes: new Map([["/b", 1024], ["/c", 1024]]),
  } as unknown as WorktreesPageProps)).replace(/\s+/gu, " ");
  assert.match(page, /<span role="status">Starting the next removal… 1 more queued\./u);
  assert.doesNotMatch(page, /<progress/u);
});

test("the page draws its intro, section and cards through the layout vocabulary", async () => {
  const { readFileSync } = await import("node:fs");
  const source = readFileSync(new URL("./worktrees.ts", import.meta.url), "utf8");
  // The page writes no anatomy class of its own: the intro, the section, its cards and the row's status come from the
  // module, so the pinned sheet's anatomy stays the only copy.
  assert.doesNotMatch(source, /\bclass="[^"]*\bsettings-(?:section|group|row|status|page__intro|page__note|input)/u);
  assert.match(source, /renderSettingsIntro\(SETTINGS_COPY\.intros\.worktrees\)/u);
  assert.match(source, /renderSettingsStatus\(\{ tone: row\.dirty \? "warn" : "muted"/u);
  // The section declines its card with a reason: the body is already cards, so a card around it would nest two.
  assert.match(source, /card: "none",\s*\n\s*reason: "[^"]{20,}",/u);
  // The cleanup confirm is the labelled region it was, now the group the module draws.
  assert.match(source, /renderSettingsGroup\(\{\s*\n\s*className: "worktree-cleanup",\s*\n\s*data: \{ role: "region", "aria-label": "Confirm merged cleanup" \},/u);

  const page = text(renderWorktreesPage({
    inventory: {
      worktrees: [row({ path: "/a", branch: "hui/merged", merged: true, pullRequests: [{ repository: "o/r", number: 7, url: "https://github.com/o/r/pull/7", state: "merged", title: "Fix drawer" }] })],
      diagnostics: [],
      pending: false,
    },
    loading: false, error: "", query: "", filter: "all", confirm: "merged", results: [],
    removing: new Set<string>(), removalSizes: new Map<string, number>(),
  } as unknown as WorktreesPageProps)).replace(/\s+/gu, " ");
  // The count and the two facts stay the heading's own content.
  assert.match(page, /class="settings-section__heading">Worktrees <span class="settings-count">1<\/span> <span class="sessions-heading-facts">/u);
  assert.match(page, /<strong>1<\/strong> HUI/u);
  assert.match(page, /<strong>1<\/strong> Ready to clean/u);
  // Two surfaces, neither of them nested in a third: the cleanup confirm and the table's own group.
  assert.equal(page.match(/class="settings-group/gu)?.length, 2);
});

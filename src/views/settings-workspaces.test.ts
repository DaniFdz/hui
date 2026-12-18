import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { SETTINGS_COPY } from "../lib/settings/pages.ts";
import { test } from "vitest";

const settingsSource = readFileSync(new URL("./settings.ts", import.meta.url), "utf8");
const layoutSource = readFileSync(new URL("./settings-layout.ts", import.meta.url), "utf8");
const homeSource = readFileSync(new URL("./home.ts", import.meta.url), "utf8");
const workspaceCss = readFileSync(
  new URL("../styles/openclaw-workspaces.css", import.meta.url),
  "utf8",
);
const settingsControlsCss = readFileSync(new URL("../styles/openclaw-reference/settings-controls.css", import.meta.url), "utf8");
const settingsCss = readFileSync(new URL("../styles/openclaw-reference/settings.css", import.meta.url), "utf8");
const controlsCss = readFileSync(new URL("../styles/ui-sdk-controls.css", import.meta.url), "utf8");
const newSessionCss = readFileSync(new URL("../styles/openclaw-reference/new-session.css", import.meta.url), "utf8");
const pluginsCss = readFileSync(new URL("../styles/openclaw-reference/plugins.css", import.meta.url), "utf8");

test("settings render inside the shared shell's sidebar and main regions", () => {
  const shellSource = readFileSync(new URL("./shell.ts", import.meta.url), "utf8");
  assert.doesNotMatch(settingsSource, /settingsGlyph/);
  assert.doesNotMatch(settingsSource, /settings-sidebar__back|aria-label="Exit Settings"/u);
  assert.match(settingsSource, /settings-sidebar__search-icon[^\n]*icons\.search/);
  assert.match(settingsSource, /export function renderSettingsSidebar/u);
  assert.match(settingsSource, /export function renderSettingsMainContent/u);
  assert.match(settingsSource, /class="sidebar-brand sidebar-brand--settings"/);
  assert.match(settingsSource, /class="settings-sidebar__search" role="search"/);
  assert.match(settingsSource, /class="settings-sidebar__nav settings-nav__list"/);
  assert.match(settingsSource, /footer class="settings-sidebar__footer"/);
  assert.match(settingsSource, /class="content-header content-header--settings"/);
  assert.match(settingsSource, /class="settings-workspace__body"/);
  assert.match(shellSource, /"settings-sidebar settings-nav"/u);
  assert.match(shellSource, /props\.settingsSidebar/u);
  assert.match(shellSource, /props\.settingsOpen \? "settings-main" : ""/u);
});

test("settings sections retain the one-surface OpenClaw anatomy", () => {
  // The anatomy lives in one module. A page that writes one of its classes is hand-rolling the surface this migration
  // removed, so the assertion is that the pages import the vocabulary and write none of it. The shell below them is the
  // layout module's explicit exception (its header: the drawer, nav, focus and `inert` toggle are not here).
  const pages = settingsSource.slice(0, settingsSource.indexOf("export function renderSettingsSidebar("));
  assert.ok(pages.includes("renderThemeSection(props)"), "the pages are the part above the shell");
  assert.match(pages, /from "\.\/settings-layout\.ts"/u);
  assert.doesNotMatch(
    pages,
    /class="[^"]*\bsettings-(?:section|group|row|status|page__intro|page__note|input)/u,
    "the page draws no layout class of its own",
  );
  for (const helper of [
    "renderSettingsIntro",
    "renderSettingsSection",
    "renderSettingsRow",
    "renderSettingsStatus",
    "renderSettingsState",
    "renderSettingsInput",
    "renderSettingsValue",
    "renderSettingsChoice",
    "renderSettingsSwitch",
  ]) {
    assert.match(pages, new RegExp(`\\b${helper}\\(`, "u"), `${helper} is how the page draws it`);
  }
  // And the module still writes the one-surface anatomy the pinned sheet documents.
  assert.match(layoutSource, /settings-section__header[\s\S]*settings-section__copy[\s\S]*settings-section__heading/u);
  assert.match(layoutSource, /settings-section__desc[\s\S]*settings-group/u);
  assert.match(layoutSource, /settings-row__text[\s\S]*settings-row__title[\s\S]*settings-row__desc[\s\S]*settings-row__control/u);
  // The drawer footer's save indicator is shell chrome, and even its dot is the module's.
  assert.match(settingsSource, /renderSettingsStatusDot\(\{ data: \{ "data-status"/u);
});

test("settings expose actionable PI package and skill lifecycle controls", () => {
  assert.match(settingsSource, /renderPiUrlForm\(props, "pi\.dev package URL"/);
  assert.match(settingsSource, /renderPiUrlForm\(props, "Skill URL"/);
  assert.match(settingsSource, /onConfirmRemovePackage\(resource\.label\)/);
  assert.match(settingsSource, /class="btn danger"/);
  assert.doesNotMatch(settingsSource, /btn--danger/);
  // A refused operation is the one error state, so the slot owns the alert role the page used to spell out.
  assert.match(settingsSource, /kind: operation\.status === "error" \? "error" : "notice"/u);
  assert.doesNotMatch(settingsSource, /role=\$\{operation\.status/u);
  assert.doesNotMatch(settingsSource, /Install, update and remove stay disabled/);
});

test("plugins settings can disable packages and direct extensions without removing them", () => {
  assert.match(settingsSource, /props\.settings\.disabledPlugins\.some\(\(entry\) => entry\.id === resource\.id\)/);
  assert.match(settingsSource, /props\.onSetPluginEnabled\(resource, checked\)/);
  assert.match(settingsSource, /props\.onReadPlugin\(resource\)/);
  assert.match(settingsSource, /props\.onReadSkill\(skill\)/);
  assert.match(settingsSource, /aria-label=\$\{`Read \$\{skill\.name\}`\}/);
  assert.match(settingsSource, /aria-label=\$\{`Read \$\{resource\.label\}`\}/);
  assert.match(settingsSource, /\$\{icons\.eye\}/);
  assert.match(SETTINGS_COPY.intros.plugins, /exclude it from new HUI SDK runtimes without uninstalling it/);
  // The plugin row's layout is the pinned sheet's, keyed on classes HUI still draws; the `wa-switch.settings-toggle` rule
  // below the layout block is dead, because the switch in that row is `hui-switch` now (styles/ui-sdk-controls.css).
  assert.match(pluginsCss, /@media \(max-width: 768px\)[\s\S]*\.plugins-item > \.settings-row__control[\s\S]*width: auto;[\s\S]*margin-left: auto;[\s\S]*flex-wrap: nowrap;[\s\S]*justify-content: flex-end;/);
});

test("a touch-sized switch toggles from its whole 44px target", () => {
  // The pinned sheets still size `wa-switch`, which no page draws any more, so their switch rules are dead: the live
  // rules for the switch HUI draws are HUI's own. The host takes the 44px target, and the drawn control fills it — the
  // native input over the whole host, and the library's root in a 44px band around its 1.25em track.
  assert.match(workspaceCss, /@media \(pointer: coarse\), \(max-width: 640px\) \{\s*hui-switch\.settings-toggle \{ min-width: 44px; min-height: 44px; \}/);
  assert.match(controlsCss, /hui-switch > \.hui-switch__input \{[^}]*position: absolute;[^}]*inset: 0;/);
  assert.match(controlsCss, /hui-switch ui-switch::before \{[^}]*inset: -13px -6\.5px;/);
});

test("new-session styling keeps HUI submission markup inside the OpenClaw composition", () => {
  assert.match(newSessionCss, /\.new-session-page \.agent-chat__welcome/);
  assert.match(newSessionCss, /margin-top: 34px/);
  assert.match(newSessionCss, /max-width: 48rem/);
  assert.match(newSessionCss, /\.new-session-page__composer/);
  assert.match(newSessionCss, /@media \(max-width: 560px\)/);
});

test("New Session exposes explicit worktree creation and Settings owns its branch prefix", () => {
  assert.match(homeSource, /const label = props\.workspaceWorktree \? "Worktree" : baseRef;/, "the worktree trigger reads one word, so a branch name cannot stretch the chip row");
  assert.match(homeSource, /`Checkout: \$\{props\.workspaceWorktree \? `Worktree from \$\{baseRef\}` : baseRef\}`/, "the accessible name keeps the ref it branches from");
  assert.match(homeSource, /Current checkout/);
  assert.match(homeSource, /Isolated copy of the repo/);
  assert.match(homeSource, /Starts by switching this checkout to the selected branch or commit/);
  assert.match(homeSource, /baseRef: props\.workspaceBaseRef/);
  assert.match(homeSource, /Suggestions are limited/);
  assert.match(homeSource, /defaultBranchSuggestion/);
  assert.match(homeSource, /\.\.\.\(defaultBranchSuggestion \? \[defaultBranchSuggestion\] : \[\]\)/);
  assert.match(homeSource, /new-session-page__branch-suggestions/);
  assert.match(homeSource, /Branch suggestions/);
  assert.match(homeSource, /new-session-page__branch-option/);
  assert.match(homeSource, /workspaceBranchSuggestionsOpen/);
  assert.match(homeSource, /aria-expanded=\$\{String\(props\.workspaceBranchSuggestionsOpen\)\}/);
  assert.match(homeSource, /props\.onWorkspaceBranchSuggestionsOpen\(false\)/);
  assert.doesNotMatch(homeSource, /new-session-branches/);
  assert.match(homeSource, /Generated from the prompt/);
  assert.match(homeSource, /Configure default prefix/);
  assert.match(homeSource, /Open workspace settings/);
  assert.match(homeSource, /new-session-page__checkout-option--action/);
  assert.doesNotMatch(homeSource, /new-session-page__menu-link/);
  assert.doesNotMatch(homeSource, /new-session-page__branch-prefix/);
  assert.match(homeSource, /onOpenBranchPrefixSettings/);
  assert.match(homeSource, /class="new-session-page__group-picker"/);
  assert.doesNotMatch(homeSource, /list="launch-groups"/);
  assert.match(homeSource, /class="new-session-page__select new-session-page__checkout-popover/);
  assert.match(homeSource, /worktreeProgressLabel\(props\.worktreeProgress\)/);
  assert.match(homeSource, /hui-progress/);
  assert.match(homeSource, /branchName: props\.workspaceBranch/);
  assert.match(homeSource, /baseRef: props\.workspaceBaseRef/);
  assert.match(homeSource, /worktree: true/);
  // The section keeps its slug: the layout module writes it as `data-settings-section`, which is how the page and its
  // tests address the block.
  assert.match(settingsSource, /renderSettingsSection\(\{[\s\S]{0,400}?heading: "Git worktrees",[\s\S]{0,400}?section: "branch-prefix"/u);
  assert.match(settingsSource, /name: "branchPrefix"/);
  assert.match(settingsSource, /renderSettingsInput\(\{[^}]*name: "branchPrefix"[^}]*className: "settings-input--prefix"/u);
  assert.match(settingsControlsCss, /\.settings-input:focus-visible/);
  assert.match(settingsControlsCss, /box-shadow: 0 0 0 2px/);
});

test("settings text entry uses the canonical OpenClaw control treatment", () => {
  assert.match(settingsSource, /class="settings-theme-import__input"/);
  assert.match(settingsSource, /renderSettingsInput\(\{\s*label,\s*name: "url"/u);
  assert.match(settingsControlsCss, /--settings-control-height: 32px/);
  assert.match(settingsControlsCss, /background-color: color-mix\(in srgb, var\(--bg\) 80%, var\(--bg-elevated\) 20%\)/);
  assert.match(settingsControlsCss, /border-radius: var\(--radius-md\)/);
  assert.doesNotMatch(workspaceCss, /\.settings-text-field \{/);
});

test("Appearance exposes functional OpenClaw chat preferences", () => {
  for (const label of ["Message width", "Send shortcut"]) {
    assert.match(settingsSource, new RegExp(label));
  }
  assert.match(settingsSource, /props\.onChangeChat/);
  assert.doesNotMatch(settingsSource, /Collapse task progress/, "the plan is always open, not controlled by a device preference");
  for (const label of ["Message width", "Send shortcut"]) {
    assert.ok(settingsSource.includes(`renderSettingsChoice({ label: "${label}"`), `${label} is the shared choice`);
  }
});

test("the notification link picker keeps the callback it saves through", () => {
  // The picker owns its own display, so the page saves the choice from inside it: dropping `onChangeTarget` would
  // silently stop the link from being saved at all.
  assert.match(
    settingsSource,
    /renderSettingsChoice\(\{[\s\S]*?label: "Notification link",[\s\S]*?onChangeTarget: \(value, select\)/u,
    "the link picker is handed the callback that saves it",
  );
  assert.match(settingsSource, /void props\.onSaveNtfy\(/u);
});

test("the theme Import card reveals the form it names, by id", () => {
  // The card names the form with aria-controls, so the click reads that same id instead of walking the card's
  // ancestors for a layout class it does not own.
  assert.match(settingsSource, /aria-controls="theme-import"/u);
  assert.match(settingsSource, /id="theme-import"[^>]*hidden/u);
  assert.match(settingsSource, /document\.getElementById\("theme-import"\)/u);
  assert.match(settingsSource, /form\.querySelector<HTMLInputElement>\("input"\)\?\.focus\(\)/u, "the caret lands in its field");
  assert.doesNotMatch(settingsSource, /closest\("\.settings-group"\)/u);
});

test("Appearance selects interface and chat prose fonts independently", () => {
  for (const label of ["Typography", "Interface", "Chat prose", "Interface font", "Chat prose font"]) {
    assert.match(settingsSource, new RegExp(label));
  }
  assert.match(settingsSource, /id: "settings-font-ui"/);
  assert.match(settingsSource, /value: props\.appearance\.fontUi/);
  assert.match(settingsSource, /id: "settings-font-chat"/);
  assert.match(settingsSource, /value: props\.appearance\.fontChat/);
  assert.match(settingsSource, /class="settings-typography-preview"/);
  assert.match(settingsCss, /\.settings-typography-preview__caption[\s\S]*var\(--font-body\)/);
  assert.match(settingsCss, /\.settings-typography-preview__prose[\s\S]*var\(--font-chat\)/);
});

test("the terminal font uses the themed settings picker instead of a native datalist", () => {
  assert.match(settingsSource, /id: "settings-font-terminal"/);
  assert.match(settingsSource, /customOption: \(query\) => normalizeTerminalFont\(query\) === query/);
  assert.doesNotMatch(settingsSource, /<datalist id="terminal-fonts"/);
});

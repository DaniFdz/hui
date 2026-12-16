/**
 * The skills HUI ships inside its own package, offered next to the ones PI discovers. Their on/off choice
 * lives in PI's disabledSkills list under stable `hui:skill:` keys rather than file paths, so it survives
 * upgrades, checkout moves and rollbacks.
 */
import { fileURLToPath } from "node:url";

/** Relative to server/ in source and build/server/ in a packaged install. */
export const bundledSkillRoot = fileURLToPath(new URL("../../skills/", import.meta.url));

export const bundledSkills = [{
  name: "automate-me",
  path: fileURLToPath(new URL("../../skills/automate-me/SKILL.md", import.meta.url)),
  preferencePath: "hui:skill:automate-me",
  tags: ["bots"],
}, {
  name: "browser",
  path: fileURLToPath(new URL("../../skills/browser/SKILL.md", import.meta.url)),
  preferencePath: "hui:skill:browser",
  tags: ["good practices"],
}, {
  name: "build-hui-extension",
  path: fileURLToPath(new URL("../../skills/build-hui-extension/SKILL.md", import.meta.url)),
  preferencePath: "hui:skill:build-hui-extension",
  tags: ["good practices"],
}, {
  name: "cost-investigation",
  path: fileURLToPath(new URL("../../skills/cost-investigation/SKILL.md", import.meta.url)),
  preferencePath: "hui:skill:cost-investigation",
  tags: ["good practices"],
}, {
  name: "create-formal-verification-skill",
  path: fileURLToPath(new URL("../../skills/create-formal-verification-skill/SKILL.md", import.meta.url)),
  preferencePath: "hui:skill:create-formal-verification-skill",
  tags: ["good practices"],
}, {
  name: "create-verification-skill",
  path: fileURLToPath(new URL("../../skills/create-verification-skill/SKILL.md", import.meta.url)),
  // Existing disabledSkills.path accepts opaque strings. Keep the preference
  // stable across archive upgrades, checkout moves and rollback installations.
  preferencePath: "hui:skill:create-verification-skill",
  tags: ["good practices"],
}, {
  name: "factory-implement",
  path: fileURLToPath(new URL("../../skills/factory-implement/SKILL.md", import.meta.url)),
  preferencePath: "hui:skill:factory-implement",
  tags: ["factory"],
}, {
  name: "factory-plan",
  path: fileURLToPath(new URL("../../skills/factory-plan/SKILL.md", import.meta.url)),
  preferencePath: "hui:skill:factory-plan",
  tags: ["factory"],
}, {
  name: "factory-pr",
  path: fileURLToPath(new URL("../../skills/factory-pr/SKILL.md", import.meta.url)),
  preferencePath: "hui:skill:factory-pr",
  tags: ["factory"],
}, {
  name: "factory-review",
  path: fileURLToPath(new URL("../../skills/factory-review/SKILL.md", import.meta.url)),
  preferencePath: "hui:skill:factory-review",
  tags: ["factory"],
}, {
  name: "factory-shepherd",
  path: fileURLToPath(new URL("../../skills/factory-shepherd/SKILL.md", import.meta.url)),
  preferencePath: "hui:skill:factory-shepherd",
  tags: ["factory"],
}, {
  name: "factory-verify",
  path: fileURLToPath(new URL("../../skills/factory-verify/SKILL.md", import.meta.url)),
  preferencePath: "hui:skill:factory-verify",
  tags: ["factory"],
}, {
  name: "git-selective-staging",
  path: fileURLToPath(new URL("../../skills/git-selective-staging/SKILL.md", import.meta.url)),
  preferencePath: "hui:skill:git-selective-staging",
  tags: ["good practices"],
}, {
  name: "maintain-formal-verification-skill",
  path: fileURLToPath(new URL("../../skills/maintain-formal-verification-skill/SKILL.md", import.meta.url)),
  preferencePath: "hui:skill:maintain-formal-verification-skill",
  tags: ["good practices"],
}, {
  name: "maintain-verification-skill",
  path: fileURLToPath(new URL("../../skills/maintain-verification-skill/SKILL.md", import.meta.url)),
  preferencePath: "hui:skill:maintain-verification-skill",
  tags: ["good practices"],
}, {
  name: "visualize",
  path: fileURLToPath(new URL("../../skills/visualize/SKILL.md", import.meta.url)),
  preferencePath: "hui:skill:visualize",
  tags: ["presentation"],
}] as const;

export function isBundledSkillPreference(entry: { path: string }): boolean {
  return bundledSkills.some((skill) => entry.path === skill.preferencePath || entry.path === skill.path);
}

export function enabledBundledSkillPaths(disabled: readonly { path: string }[]): string[] {
  return bundledSkills.filter((skill) => !disabled.some((entry) =>
    entry.path === skill.preferencePath || entry.path === skill.path,
  )).map((skill) => skill.path);
}

/** Whether one shipped skill is on, so a prompt can use it instead of restating its method. */
export function bundledSkillEnabled(name: string, disabled: readonly { path: string }[]): boolean {
  const skill = bundledSkills.find((entry) => entry.name === name);
  return skill !== undefined && enabledBundledSkillPaths(disabled).includes(skill.path);
}

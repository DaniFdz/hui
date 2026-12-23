/** A lane cut from a local base branch that carries its own commit while also behind its upstream starts from the
 * local branch without moving it and records the visible behind-upstream note in its Lane Detail artifacts
 * (FACTORY-020). */
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect } from "e2e";
import { test } from "../../fixtures/hui.ts";

/** Turns the preview on through the gateway, as Labs' switch does. */
async function enableFactory(api: <R>(method: string, path: string, body?: unknown) => Promise<R>): Promise<void> {
  const settings = await api<Record<string, unknown> & { labs: Record<string, unknown> }>("GET", "/__hui/settings");
  await api("PUT", "/__hui/settings", { ...settings, labs: { ...settings.labs, factory: true } });
}

test("a lane whose local base branch is behind its upstream shows the behind note in its artifacts", { tags: ["FACTORY-020"], platforms: ["web"] }, async ({ screen, hui }) => {
  // A gateway of this test's own: launching a real lane adds it to the ledger, and the shared one serves every other
  // Factory test's seeded rows and worker cap.
  const world = await hui.world("plain");
  await enableFactory(world.api);
  const dir = await mkdtemp(join(tmpdir(), "hui-e2e-factory-behind-upstream-"));
  const repo = join(dir, "repo");
  const origin = join(dir, "origin.git");
  const publisher = join(dir, "publisher");
  const git = (cwd: string, ...args: string[]) => execFileSync("git", [
    "-C", cwd,
    "-c", "user.name=e2e",
    "-c", "user.email=e2e@example.com",
    "-c", "commit.gpgsign=false",
    "-c", "core.hooksPath=/dev/null",
    ...args,
  ], { encoding: "utf8" }).trim();
  try {
    await mkdir(repo, { recursive: true });
    git(repo, "init", "--quiet", "--initial-branch=main");
    await writeFile(join(repo, "README.md"), "base\n", "utf8");
    git(repo, "add", ".");
    git(repo, "commit", "--quiet", "-m", "base");
    git(dir, "init", "--quiet", "--bare", origin);
    git(origin, "symbolic-ref", "HEAD", "refs/heads/main");
    git(repo, "remote", "add", "origin", origin);
    git(repo, "push", "--quiet", "-u", "origin", "main");
    git(repo, "fetch", "--quiet", "origin");
    git(repo, "remote", "set-head", "origin", "main");

    // One unpushed local commit on main, then a different commit pushed to origin/main: main is ahead 1, behind 1.
    await writeFile(join(repo, "local.txt"), "local work\n", "utf8");
    git(repo, "add", ".");
    git(repo, "commit", "--quiet", "-m", "local work");
    const short = git(repo, "rev-parse", "--short", "main");
    const localMain = git(repo, "rev-parse", "refs/heads/main");
    git(dir, "clone", "--quiet", origin, publisher);
    await writeFile(join(publisher, "remote.txt"), "remote work\n", "utf8");
    git(publisher, "add", ".");
    git(publisher, "commit", "--quiet", "-m", "remote work");
    git(publisher, "push", "--quiet", "origin", "main");

    const title = "Lane behind its upstream";
    const group = `E2E Behind ${Date.now().toString(36)}`;
    await world.api("POST", "/__hui/session-groups", { name: group, cwd: repo });
    await world.api("PATCH", `/__hui/session-groups/${encodeURIComponent(group)}`, { baseRef: "main" });

    await hui.open(`${world.url}/factory`);
    await screen.getByTestId("factory-new-lane").tap();
    const dialog = screen.getByTestId("factory-new-lane-dialog");
    await expect(dialog).toBeVisible();
    const groupPicker = hui.picker(dialog, { prefix: "Group: " });
    await groupPicker.tap();
    const options = screen.getByTestId("picker-list", { visible: true });
    await options.getByRole("option").filter({ hasText: group }).tap();
    await expect(groupPicker).toHaveAttribute("aria-label", `Group: ${group}`);
    await expect(dialog.getByLabel("Folder")).toHaveValue(repo);
    await dialog.getByLabel("Prompt").fill(`${title}\n\nStart from the diverged local main branch and note how far behind its upstream it is.`);
    await dialog.getByLabel("Start Agent Lane").tap();
    await expect(screen.getByTestId("factory-new-lane-dialog")).toHaveCount(0, { timeout: 120_000 });

    let laneId = "";
    await expect.poll(async () => {
      const list = await world.api<{ lanes: { id: string; title: string }[] }>("GET", "/__hui/factory/lanes");
      laneId = list.lanes.find((lane) => lane.title === title)?.id ?? "";
      return laneId;
    }, { timeout: 120_000 }).not.toBe("");

    const launched = await world.api<{ lane: { worktree?: { path: string } } }>("GET", `/__hui/factory/lanes/${laneId}`);
    const worktreePath = launched.lane.worktree?.path ?? "";
    expect(worktreePath).not.toBe("");
    expect(git(worktreePath, "rev-parse", "HEAD")).toBe(localMain);
    expect(git(repo, "rev-parse", "refs/heads/main")).toBe(localMain);

    await hui.open(`${world.url}/factory?lane=${laneId}`);
    const detail = screen.getByTestId("factory-lane-detail");
    await expect(detail).toContainText(title);
    const artifacts = screen.getByTestId("factory-lane-artifacts");
    await expect(artifacts).toBeVisible();
    const tile = artifacts.getByTestId("factory-al-artifact-tile").filter({ hasText: "Base branch is behind its upstream" });
    await expect(tile).toHaveCount(1);
    await tile.tap();
    const viewer = screen.getByTestId("factory-al-artifact-viewer");
    await expect(viewer).toBeVisible();
    const content = await hui.textOf(viewer);
    expect(content).toContain("Base branch is behind its upstream");
    expect(content).toContain("Local branch main");
    expect(content).toContain("1 commit behind its upstream origin/main");
    expect(content).toContain(`commit ${short}`);
    expect(content).toMatch(/\d+ (?:minutes?|hours?|days?) old/u);
    expect(content).toContain("local branch was not moved");
  } finally {
    await world.stop();
    await rm(dir, { recursive: true, force: true });
  }
});

/** A lane whose base branch could not be fetched still starts from the local ref and records the visible fetch-failure
 * note in its Lane Detail artifacts (FACTORY-019). */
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

test("a lane whose base branch could not be fetched shows the fetch note in its artifacts", { tags: ["FACTORY-019"], platforms: ["web"] }, async ({ screen, hui }) => {
  // A gateway of this test's own: launching a real lane adds it to the ledger, and the shared one serves every other
  // Factory test's seeded rows and worker cap.
  const world = await hui.world("plain");
  await enableFactory(world.api);
  const dir = await mkdtemp(join(tmpdir(), "hui-e2e-factory-base-fetch-"));
  const repo = join(dir, "repo");
  const origin = join(dir, "origin.git");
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
    const staleRemote = git(repo, "rev-parse", "refs/remotes/origin/main");
    expect(staleRemote).not.toBe("");
    const short = git(repo, "rev-parse", "--short", "main");
    // The remote is unreachable now, while the local origin/main ref still resolves for the fallback checkout.
    git(repo, "remote", "set-url", "origin", join(dir, "missing-origin.git"));

    const title = "Lane whose base could not be fetched";
    await hui.open(`${world.url}/factory`);
    await screen.getByTestId("factory-new-lane").tap();
    const dialog = screen.getByTestId("factory-new-lane-dialog");
    await expect(dialog).toBeVisible();
    await dialog.getByLabel("Folder").fill(repo);
    await dialog.getByLabel("Prompt").fill(`${title}\n\nStart from the local branch when the fetch fails.`);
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
    expect(git(worktreePath, "rev-parse", "HEAD")).toBe(staleRemote);

    await hui.open(`${world.url}/factory?lane=${laneId}`);
    const detail = screen.getByTestId("factory-lane-detail");
    await expect(detail).toContainText(title);
    const artifacts = screen.getByTestId("factory-lane-artifacts");
    await expect(artifacts).toBeVisible();
    const tile = artifacts.getByTestId("factory-al-artifact-tile").filter({ hasText: "Base branch could not be fetched" });
    await expect(tile).toHaveCount(1);
    await tile.tap();
    const viewer = screen.getByTestId("factory-al-artifact-viewer");
    await expect(viewer).toBeVisible();
    const content = await hui.textOf(viewer);
    expect(content).toContain("Base branch could not be fetched");
    expect(content).toContain("Could not fetch base ref origin/main from remote origin (branch main):");
    expect(content).toMatch(/missing-origin\.git|does not appear to be a git repository|Could not read from remote repository/u);
    expect(content).toContain("The lane started from the local ref");
    expect(content).toContain(`commit ${short}`);
    expect(content).toMatch(/\d+ (?:minutes?|hours?|days?) old/u);
  } finally {
    await world.stop();
    await rm(dir, { recursive: true, force: true });
  }
});

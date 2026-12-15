/** A chat's pull request card opens the same hovercard as a session's pull request badge on hover or keyboard focus,
 * driven against the `github` fixture world whose fake `gh` describes `acme/web#12`: the card's snippet shows the first
 * line of the description, and the hovercard adds the state, the title and the whole Markdown description, headings
 * included, with HUI media artifact links rendered as their images and players (RICH-031). */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect } from "e2e";
import { test, type Hui } from "../../fixtures/hui.ts";

type World = Awaited<ReturnType<Hui["world"]>>;

const SHOT = new URL("../../fixtures/files/wide-shot.png", import.meta.url);

/** Removes the world's session once the assertions are done: a runtime still writing into the world's agent directory
 * while the fixture stops and removes that directory makes the world's own cleanup race it. */
const settle = async (world: World, session: { id: string }) => {
  await world.api("DELETE", `/__hui/sessions/${session.id}`);
};

/** Seeds one presented-media artifact in the world's HUI config, the same layout present_media writes. */
async function seedArtifact(world: World, id: string, name: string, kind: "image" | "video", mimeType: string, bytes: Buffer) {
  const directory = join(world.runDir, "config", "hui", "presented-media", id);
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, "content"), bytes);
  await writeFile(join(directory, "metadata.json"), JSON.stringify({ id, name, kind, mimeType, size: bytes.length }));
}

test("Hovering or keyboard-focusing a pull request card opens the same hovercard as a session badge, with the state and the full Markdown description the snippet leaves out", { tags: ["RICH-031"], platforms: ["web"] }, async ({ screen, hui }) => {
  const world = await hui.world("github");
  const desktopId = "12345678-1234-4123-8123-123456789abc";
  const clipId = "12345678-1234-4123-8123-123456789abd";
  const desktop = await readFile(SHOT);
  const clip = Buffer.from("synthetic video bytes for the artifact player");
  await seedArtifact(world, desktopId, "desktop.png", "image", "image/png", desktop);
  await seedArtifact(world, clipId, "clip.mp4", "video", "video/mp4", clip);
  // The fake `gh` describes this pull request's body with the first paragraph as the snippet, a heading and one more
  // paragraph the snippet leaves out, plus HUI media artifacts a PR description links.
  const body = [
    "Adds GitHub link previews to chat messages.",
    "",
    "## Details",
    "",
    "More.",
    "",
    `[Desktop shot](/__hui/media/${desktopId}/desktop.png)`,
    "",
    `[Recorded clip](/__hui/media/${clipId}/clip.mp4)`,
  ].join("\n");
  await writeFile(join(world.runDir, "gh", "previews.json"), JSON.stringify({
    "acme/web#12": {
      __typename: "PullRequest", number: 12, title: "Fixture pull request 12", state: "OPEN", isDraft: false,
      author: { login: "hui-e2e" }, additions: 120, deletions: 34, changedFiles: 5,
      comments: { totalCount: 2 }, reviewThreads: { totalCount: 1 }, body,
    },
  }));
  const session = await world.createSession({ title: "The checkout card" });
  await world.prompt(session, "Review https://github.com/acme/web/pull/12 before you start.");
  await hui.open(`${world.url}/sessions/${session.id}`);

  const card = screen.getByLabel("Pull request acme/web#12, open: Fixture pull request 12");
  await expect(card).toBeVisible();
  // The card shows the first line of the description only.
  await expect(card.getByText("Adds GitHub link previews to chat messages.", { exact: true })).toBeVisible();
  await expect(card.getByRole("heading", { name: "Details" })).toHaveCount(0);

  // Hovering the card opens a card of its own with the reference, the state, the title and the whole description,
  // rendered as Markdown: the heading the embed's snippet leaves out is a heading there, and HUI media artifacts render
  // as their image and video player.
  const hovercard = screen.getByRole("tooltip", { name: /^acme\/web#12 /u });
  await hui.peek(card);
  await expect(hovercard).toBeVisible();
  await expect(hovercard.getByText("acme/web#12", { exact: true })).toBeVisible();
  await expect(hovercard.getByText("Open", { exact: true })).toBeVisible();
  await expect(hovercard.getByText("Fixture pull request 12", { exact: true })).toBeVisible();
  await expect(hovercard.getByText("Adds GitHub link previews to chat messages.", { exact: true })).toBeVisible();
  await expect(hovercard.getByRole("heading", { name: "Details" })).toBeVisible();
  await expect(hovercard.getByText("More.", { exact: true })).toBeVisible();
  const picture = hovercard.getByRole("button", { name: "Open image: Desktop shot" });
  await expect(picture).toBeVisible();
  await expect.poll(async () => (await picture.boundingBox())?.width ?? 0).toBeGreaterThan(50);
  const player = hovercard.getByLabel("Recorded clip");
  await expect(player).toBeVisible();
  await expect(player).toHaveAttribute("src", `/__hui/media/${clipId}/clip.mp4`);
  await expect(player).toHaveAttribute("controls", "");
  // The pointer travelling onto the card keeps it open, as it does for a badge's card.
  await hui.peek(hovercard.getByText("More.", { exact: true }));
  await expect(hovercard).toBeVisible();

  // Leaving closes it, and keyboard focus on the card opens it again: a keyboard user gets the same description.
  await hui.peek(screen.getByTestId("session-title", { visible: true }));
  await expect(hovercard).toBeHidden();
  await card.focus();
  await expect(card).toBeFocused();
  await expect(hovercard).toBeVisible();
  await expect(hovercard.getByRole("heading", { name: "Details" })).toBeVisible();
  await expect(hovercard.getByText("More.", { exact: true })).toBeVisible();
  await expect(hovercard.getByRole("button", { name: "Open image: Desktop shot" })).toBeVisible();
  await settle(world, session);
});

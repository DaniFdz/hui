/** Unread marks outlive a gateway restart, whether a background run settled them or a person marked them (SESS-070). */
import { expect } from "e2e";
import { test } from "../../fixtures/hui.ts";

test("a session marked unread by a background run that settled, or by hand, is still unread after a gateway restart", { tags: ["SESS-070"] }, async ({ screen, hui }) => {
  const unread = (title: string) => screen.getByRole("link", { name: `${title}, status idle, tool durable, stage investigation, unread` });
  const read = (title: string) => screen.getByRole("link", { name: `${title}, status idle, tool durable, stage investigation` });
  const settled = await hui.createSession({ title: "Settled elsewhere" });
  await hui.createSession({ title: "Marked by hand" });
  const here = await hui.createSession({ title: "Open meanwhile" });

  await hui.open(`/sessions/${here.id}`);
  await hui.sessionList();
  await expect(read("Settled elsewhere")).toBeVisible();
  await (await hui.sessionMenu("Marked by hand")).getByText("Mark as unread", { visible: true }).tap();
  await expect(screen.getByText("Marked as unread.")).toBeVisible();
  await expect(unread("Marked by hand")).toBeVisible();
  await hui.prompt(settled, "Hello from elsewhere");
  await expect(unread("Settled elsewhere")).toBeVisible();

  await hui.restartGateway();
  await hui.reload();
  await hui.sessionList();
  await expect(unread("Settled elsewhere")).toBeVisible();
  await expect(unread("Marked by hand")).toBeVisible();
  await expect(read("Open meanwhile")).toBeVisible();
});
/** Settings → Tools → Dictation says whether dictation can transcribe, and keeps the model and language chosen (SET-104). */
import { expect } from "e2e";
import { test } from "../../fixtures/hui.ts";
import type { Settings } from "../../../src/api/schema/settings.ts";

test("Dictation settings show the available provider and keep the chosen model and language after a reload", { tags: ["SET-104"] }, async ({ screen, hui }) => {
  const page = screen.getByTestId("settings-page");
  const model = page.getByLabel("Dictation model", { exact: true });
  const language = (name: string) => hui.picker(page, `Dictation language: ${name}`);
  const saved = async () => (await hui.api<Settings>("GET", "/__hui/settings")).dictation;

  await hui.open("/settings/tools");
  await expect(page.getByText("Dictation is available through the openai-compatible protocol, with the whisper-1 model.", { exact: true })).toBeVisible();
  await expect(page.getByText("that provider's own retention applies", { exact: false })).toBeVisible();
  await expect(page.getByLabel("Dictation provider", { exact: true })).toHaveValue("");
  await expect(model).toHaveValue("");
  await expect(page.getByText("Command", { exact: true })).toHaveCount(0);

  await language("Detect automatically").tap();
  await screen.getByTestId("picker-list", { visible: true }).getByText("Spanish", { exact: true }).tap();
  await expect(language("Spanish")).toBeVisible();
  await expect.poll(saved).toMatchObject({ language: "es" });

  await model.fill("whisper-large-v3");
  await model.press("Enter");
  await expect.poll(saved).toMatchObject({ language: "es", model: "whisper-large-v3" });

  await hui.reload();
  await expect(language("Spanish")).toBeVisible();
  await expect(model).toHaveValue("whisper-large-v3");
  await expect(page.getByText("Dictation is available through the openai-compatible protocol, with the whisper-large-v3 model.", { exact: true })).toBeVisible();
});

/** The Send to Factory model: the form filled from a draft spec or a draft, its validation, the body of `POST
 * /__hui/factory/lanes`, and the notice card's retry and undo semantics. */
import assert from "node:assert/strict";
import { test } from "vitest";
import type { FactoryDraft } from "../../api/schema/factory.ts";
import {
  EMPTY_SEND_FORM,
  formFromDraft,
  formFromDraftSpec,
  laneRequestFromSendForm,
  sendFailedNotice,
  sendLaunchedNotice,
  undoSendForm,
  updateSendForm,
  validateSendForm,
} from "./send-to-factory.ts";

const draft: FactoryDraft = {
  id: "d1", title: "Ship the picker", spec: "Rewrite the picker.", group: "proj", pipeline: "hotfix", pool: "quiet",
  status: "pending", createdAt: "2026-11-04T10:00:00Z", updatedAt: "2026-11-04T10:00:00Z",
};

test("a compiled draft spec fills the form and defaults the group", () => {
  assert.deepEqual(formFromDraftSpec({ title: "Ship it", spec: "Do the thing." }), {
    title: "Ship it", spec: "Do the thing.", group: "default", pipeline: "", pool: "",
  });
  assert.deepEqual(formFromDraftSpec({ title: "Ship it", spec: "Do the thing.", group: "proj" }).group, "proj");
  assert.deepEqual(formFromDraft(draft), {
    title: "Ship the picker", spec: "Rewrite the picker.", group: "proj", pipeline: "hotfix", pool: "quiet", draftId: "d1",
  });
  assert.equal(formFromDraft({ ...draft, group: "" }).group, "default");
});

test("a patch replaces only the fields it names", () => {
  const form = updateSendForm(EMPTY_SEND_FORM, { title: "Ship it" });
  assert.deepEqual(form, { title: "Ship it", spec: "", group: "default", pipeline: "", pool: "" });
  assert.deepEqual(updateSendForm(form, { pool: "quiet" }).title, "Ship it");
  assert.deepEqual(updateSendForm(form, { pipeline: "" }).pipeline, "");
});

test("the form needs a title and a spec within the gateway's bounds", () => {
  assert.deepEqual(validateSendForm(EMPTY_SEND_FORM), { ok: false, error: "Add a title for the lane." });
  assert.deepEqual(validateSendForm({ ...EMPTY_SEND_FORM, title: "t" }), { ok: false, error: "Describe what the lane should do." });
  assert.equal(validateSendForm({ ...EMPTY_SEND_FORM, title: "x".repeat(201), spec: "s" }).ok, false);
  assert.equal(validateSendForm({ ...EMPTY_SEND_FORM, title: "t", spec: "x".repeat(16_001) }).ok, false);
  assert.deepEqual(validateSendForm({ ...EMPTY_SEND_FORM, title: "  Ship it ", spec: "  Do it  " }), {
    ok: true, title: "Ship it", spec: "Do it",
  });
});

test("the lane request carries the spec as the prompt and omits the fields left blank", () => {
  assert.deepEqual(laneRequestFromSendForm({ title: " Ship it ", spec: " Do it ", group: "", pipeline: " ", pool: "" }), {
    title: "Ship it", prompt: "Do it", group: "default",
  });
  assert.deepEqual(
    laneRequestFromSendForm({ title: "Ship it", spec: "Do it", group: "proj", pipeline: "hotfix", pool: "quiet", draftId: "d1" }),
    { title: "Ship it", prompt: "Do it", group: "proj", pipeline: "hotfix", workerPool: "quiet", draftId: "d1" },
  );
});

test("the notice keeps the gateway's sentence, and undo drops only a draft a launch already claimed", () => {
  assert.deepEqual(sendLaunchedNotice(" Ship it "), {
    kind: "launched", message: "Lane started: Ship it", undoLabel: "Undo", dismissLabel: "Dismiss",
  });
  assert.deepEqual(sendLaunchedNotice(" Ship it ", "queued"), {
    kind: "launched", message: "Lane queued: Ship it", undoLabel: "Undo", dismissLabel: "Dismiss",
  });
  assert.deepEqual(sendFailedNotice("  Could not draft: no transcript yet  "), {
    kind: "failed", message: "Could not draft: no transcript yet", retryLabel: "Retry", undoLabel: "Back to draft", dismissLabel: "Dismiss",
  });
  assert.equal(sendFailedNotice("").message, "Could not send to Factory.");

  const form = formFromDraft(draft);
  const launched = undoSendForm(form, sendLaunchedNotice("Ship the picker"));
  assert.equal(launched.draftId, undefined, "a launched lane claimed its draft, so relaunching starts a fresh lane");
  assert.equal(launched.title, form.title);
  assert.equal(undoSendForm(form, sendFailedNotice("Could not start the lane.")).draftId, "d1",
    "a draft a failed launch never claimed is still pending and still claimed by the retry");
  assert.equal(undoSendForm(form, undefined).draftId, "d1");
});

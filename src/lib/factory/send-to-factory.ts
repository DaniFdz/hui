/**
 * The Send to Factory flow's model: the phases a session's send button moves through, the form the operator confirms,
 * the body `POST /__hui/factory/lanes` takes, and the notice card that reports what happened with its retry and undo
 * semantics.
 *
 * Phases: `idle` (nothing offered) → `drafting` (the gateway is compiling the session's spec) → `ready` (the operator
 * edits and confirms) → `launched` (a lane exists) or `failed` (the compile or the launch refused, keeping the
 * gateway's own sentence).
 *
 * Retry re-runs the step that failed: the compile when no draft spec arrived, the launch when the lane did not start.
 * Undo puts the form back in `ready` as the operator left it. A launched lane claimed its draft, so undoing after a
 * launch drops the `draftId` and relaunching starts a fresh lane; undoing a failure keeps it, because the draft is
 * still pending. Dismiss closes the notice and clears the form.
 */
import type { FactoryDraft, FactoryDraftSpecResponse, FactoryCreateLaneRequest } from "../../api/schema/factory.ts";

/** Where one session's Send to Factory flow stands. */
export type SendPhase = "idle" | "drafting" | "ready" | "launched" | "failed";

/** The confirmation form: the draft spec's copy, plus the lane settings the operator may override. */
export type SendForm = {
  title: string;
  spec: string;
  group: string;
  pipeline: string;
  pool: string;
  /** The pending draft this launch claims, when the form came from one. */
  draftId?: string;
};

/** The form before anything was drafted for it. */
export const EMPTY_SEND_FORM: SendForm = { title: "", spec: "", group: "default", pipeline: "", pool: "" };

/** The gateway's own bounds on the fields a lane is created from. */
export const SEND_TITLE_LIMIT = 200;
export const SEND_SPEC_BYTES = 16_000;

/** The form filled from a compiled draft spec: the gateway's group when it named one, else the default group. */
export function formFromDraftSpec(response: FactoryDraftSpecResponse): SendForm {
  return {
    title: response.title,
    spec: response.spec,
    group: response.group?.trim() || "default",
    pipeline: "",
    pool: "",
  };
}

/** The form filled from a pending draft, keeping its id so the launch claims it and its own pipeline and pool. */
export function formFromDraft(draft: FactoryDraft): SendForm {
  return {
    title: draft.title,
    spec: draft.spec,
    group: draft.group?.trim() || "default",
    pipeline: draft.pipeline ?? "",
    pool: draft.pool ?? "",
    draftId: draft.id,
  };
}

/** The form with a patch applied; a field the patch names is replaced as given, even when blank. */
export function updateSendForm(form: SendForm, patch: Partial<SendForm>): SendForm {
  return { ...form, ...patch };
}

/** What confirming the form would send, or the sentence saying why it sends nothing. */
export type SendFormCheck =
  | { ok: true; title: string; spec: string }
  | { ok: false; error: string };

/** Checks the form against what the gateway requires: a title and a spec, both trimmed and within their bounds. */
export function validateSendForm(form: SendForm): SendFormCheck {
  const title = form.title.trim();
  const spec = form.spec.trim();
  if (!title) return { ok: false, error: "Add a title for the lane." };
  if (title.length > SEND_TITLE_LIMIT) return { ok: false, error: `Keep the title to ${SEND_TITLE_LIMIT} characters or fewer.` };
  if (!spec) return { ok: false, error: "Describe what the lane should do." };
  if (new TextEncoder().encode(spec).byteLength > SEND_SPEC_BYTES) {
    return { ok: false, error: `Keep the spec to ${SEND_SPEC_BYTES} bytes or fewer.` };
  }
  return { ok: true, title, spec };
}

/**
 * The body of `POST /__hui/factory/lanes` for a confirmed form: the spec goes as the lane's prompt, the group defaults
 * to `default`, a pipeline, pool or draft id that was not given is left out rather than sent blank.
 */
export function laneRequestFromSendForm(form: SendForm): FactoryCreateLaneRequest {
  const pipeline = form.pipeline.trim();
  const pool = form.pool.trim();
  const draftId = form.draftId?.trim() ?? "";
  return {
    title: form.title.trim(),
    prompt: form.spec.trim(),
    group: form.group.trim() || "default",
    ...(pipeline ? { pipeline } : {}),
    ...(pool ? { workerPool: pool } : {}),
    ...(draftId ? { draftId } : {}),
  };
}

/** The notice card a send leaves behind: what happened, and the actions it offers. */
export type SendNotice =
  | { kind: "launched"; message: string; undoLabel: string; dismissLabel: string }
  | { kind: "failed"; message: string; retryLabel: string; undoLabel: string; dismissLabel: string };

/** The notice after a lane started: what the operator sees, with Undo going back to the form. A lane that waits in a
 * worker pool's queue says it is queued instead of started. */
export function sendLaunchedNotice(title: string, status: "running" | "queued" = "running"): SendNotice {
  const named = title.trim();
  const verb = status === "queued" ? "Lane queued" : "Lane started";
  return {
    kind: "launched",
    message: named ? `${verb}: ${named}` : verb,
    undoLabel: "Undo",
    dismissLabel: "Dismiss",
  };
}

/** The notice after a compile or a launch failed: the gateway's own sentence, with Retry and Back to draft. */
export function sendFailedNotice(error: string): SendNotice {
  const sentence = error.trim();
  return {
    kind: "failed",
    message: sentence || "Could not send to Factory.",
    retryLabel: "Retry",
    undoLabel: "Back to draft",
    dismissLabel: "Dismiss",
  };
}

/**
 * The form Undo leaves behind: the confirmable form as the operator had it, with the draft id dropped once a launch
 * claimed it. A draft that was never claimed (a compile or launch failure) keeps its id, so Retry claims it.
 */
export function undoSendForm(form: SendForm, notice: SendNotice | undefined): SendForm {
  if (notice?.kind !== "launched") return { ...form };
  const { draftId: _claimed, ...rest } = form;
  return rest;
}

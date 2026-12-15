/**
 * `POST /__hui/prompt/improve`: the composer's rewrite, where the utility model deepens the draft the operator is
 * still writing without answering it. A session id adds that session's working directory and the context its live
 * snapshot already holds, so the call costs what one side question costs, never what the conversation cost; an id this
 * gateway does not know adds nothing, because a session that just started can lag the registry. `hui.ts` applies the
 * `x-hui` guard before dispatching here.
 */
import { homedir } from "node:os";
import { PromptImproveError, PromptImproveResponse, routeSchemas as promptRouteSchemas } from "../api/prompt.ts";
import type { RouteSchema } from "../api/index.ts";
import { reply, type JsonResult, type RouteRequest } from "../http/route.ts";
import type { Settings } from "../hui-settings.ts";
import { improvePrompt, PromptRewriteUnavailableError } from "../pi/model-routing.ts";
import type { runPiUtilityPrompt } from "../runtimes/pi.ts";
import type { TranscriptEntry } from "../runtimes/types.ts";
import { MAX_PROMPT_BYTES } from "./sessions.ts";

export const routeSchemas: RouteSchema[] = promptRouteSchemas;

const IMPROVE_ROUTE = "/__hui/prompt/improve";

/** A draft over this many bytes is refused before any model call: a rewrite deepens the prompt the operator is still
 * writing, and a paste this large is a document rather than a draft. */
const MAX_DRAFT_BYTES = 32_000;
/** The refusal's sentence, which names the limit it enforces. */
const DRAFT_TOO_LONG = `A prompt over ${MAX_DRAFT_BYTES.toLocaleString("en-US")} bytes is too long to rewrite.`;

export function createPromptRoutes(deps: {
  /** HUI's own settings: the utility model, with the `/btw` fallback, is the one the rewrite uses. */
  settings: () => Promise<Settings>;
  /** A session's working directory and the transcript its live snapshot holds, or `undefined` for an unknown id. */
  session: (id: string) => Promise<{ cwd: string; transcript: readonly TranscriptEntry[] } | undefined>;
  /** The utility-model call, injected so a test never reaches a provider. */
  run: typeof runPiUtilityPrompt;
}) {
  async function handle(request: RouteRequest): Promise<JsonResult | undefined> {
    if (request.path !== IMPROVE_ROUTE) return undefined;
    if (request.method !== "POST") return reply(PromptImproveError, { error: "method not allowed" }, 405);
    let body: Record<string, unknown>;
    try {
      const parsed = await request.json(MAX_PROMPT_BYTES);
      body = typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
    } catch (error) {
      return reply(PromptImproveError, { error: error instanceof Error ? error.message : "Invalid prompt body." }, 400);
    }
    const draft = typeof body["prompt"] === "string" ? body["prompt"] : "";
    // Refused before anything is read or spent: an empty draft has nothing to rewrite, and a draft past the limit is
    // not one the utility model should be handed.
    if (!draft.trim()) return reply(PromptImproveError, { error: "A prompt is required to rewrite." }, 400);
    if (Buffer.byteLength(draft, "utf8") > MAX_DRAFT_BYTES) {
      return reply(PromptImproveError, { error: DRAFT_TOO_LONG }, 400);
    }
    const sessionId = body["sessionId"];
    if (sessionId !== undefined && typeof sessionId !== "string") {
      return reply(PromptImproveError, { error: "sessionId must be a session id." }, 400);
    }
    let cwd = homedir();
    let transcript: readonly TranscriptEntry[] | undefined;
    if (sessionId) {
      // A session id is HUI's own token, and a session that just started can lag the registry: an id this gateway does
      // not know means "no context", the same as no id at all, never a refusal the composer would print in its card.
      const session = await deps.session(sessionId);
      if (session) {
        cwd = session.cwd;
        transcript = session.transcript;
      }
    }
    try {
      const improved = await improvePrompt({
        draft,
        cwd,
        settings: await deps.settings(),
        run: deps.run,
        signal: request.signal,
        ...(transcript ? { transcript } : {}),
      });
      return reply(PromptImproveResponse, improved);
    } catch (error) {
      // The one failure the operator fixes in Settings, and the one a gone client caused, are not upstream errors.
      if (error instanceof PromptRewriteUnavailableError) {
        return reply(PromptImproveError, { error: error.message }, 412);
      }
      if (error instanceof DOMException && error.name === "AbortError") {
        return reply(PromptImproveError, { error: "The client went away." }, 499);
      }
      return reply(PromptImproveError, {
        error: error instanceof Error ? error.message : "The rewrite failed.",
      }, 502);
    }
  }

  return { handle };
}

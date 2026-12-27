/**
 * Voice mode's guarded routes: `GET /__hui/voice` (the speech service's status and voices), `POST
 * /__hui/voice/download` (accept the voices' licence and fetch the server and its models here), `POST
 * /__hui/voice/remove` (stop the local server and delete its models), `POST /__hui/voice/listen` (a single-use
 * socket path for the browser's microphone) and `POST /__hui/voice/speak` (text to a WAV file, the response is audio
 * rather than JSON). The socket itself is attached by `speech/transport.ts`; `hui.ts` applies the `x-hui` guard
 * before dispatching here.
 */
import { reply, type RouteRequest, type RouteResult } from "../http/route.ts";
import * as schemas from "../api/voice.ts";
export { routeSchemas } from "../api/voice.ts";
import type { SessionRecord } from "../sessions/sessions.ts";
import { SpeechError, type SpeechService } from "../speech/speech-service.ts";
import { voiceListenTicket } from "../speech/transport.ts";

const VOICE_ROUTE = "/__hui/voice";
const DOWNLOAD_ROUTE = "/__hui/voice/download";
const REMOVE_ROUTE = "/__hui/voice/remove";
const SPEAK_ROUTE = "/__hui/voice/speak";
const LISTEN_ROUTE = "/__hui/voice/listen";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const failure = (error: unknown): RouteResult => {
  if (error instanceof SpeechError) return reply(schemas.VoiceError, { error: error.message, code: error.code }, error.status);
  if (error instanceof SyntaxError) return reply(schemas.VoiceError, { error: "The request body must be JSON.", code: "input" }, 400);
  return reply(schemas.VoiceError, { error: error instanceof Error ? error.message : "The voice request failed.", code: "failed" }, 500);
};

export function createVoiceRoutes(deps: { speech: SpeechService; readRegistry(): Promise<readonly SessionRecord[]> }) {
  const { speech } = deps;

  async function handle(request: RouteRequest): Promise<RouteResult | undefined> {
    try {
      if (request.path === VOICE_ROUTE) {
        if (request.method !== "GET") return reply(schemas.VoiceError, { error: "method not allowed", code: "input" }, 405);
        return reply(schemas.VoiceStatus, await speech.status());
      }
      if (request.path === DOWNLOAD_ROUTE) {
        if (request.method !== "POST") return reply(schemas.VoiceError, { error: "method not allowed", code: "input" }, 405);
        let body: unknown;
        try { body = await request.json(); } catch { throw new SpeechError("The request body must be JSON.", 400, "input"); }
        if (!isRecord(body) || body["acceptLicense"] !== true) {
          throw new SpeechError("Accept the voices' licence to download the speech models.", 400, "license");
        }
        return reply(schemas.VoiceStatus, await speech.download());
      }
      if (request.path === REMOVE_ROUTE) {
        if (request.method !== "POST") return reply(schemas.VoiceError, { error: "method not allowed", code: "input" }, 405);
        return reply(schemas.VoiceStatus, await speech.removeModels());
      }
      if (request.path === SPEAK_ROUTE) {
        if (request.method !== "POST") return reply(schemas.VoiceError, { error: "method not allowed", code: "input" }, 405);
        let body: unknown;
        try { body = await request.json(); } catch { throw new SpeechError("The request body must be JSON.", 400, "input"); }
        if (!isRecord(body)) throw new SpeechError("The speak request must be an object.", 400, "input");
        const text = body["text"];
        const voice = body["voice"];
        const speed = body["speed"];
        const language = body["language"];
        if (typeof text !== "string") throw new SpeechError("Speak needs text.", 400, "input");
        if (voice !== undefined && typeof voice !== "string") throw new SpeechError("That voice is not valid.", 400, "input");
        if (speed !== undefined && typeof speed !== "number") throw new SpeechError("Speech speed must be a number.", 400, "input");
        if (language !== undefined && typeof language !== "string") throw new SpeechError("That language is not valid.", 400, "input");
        const audio = await speech.speak({
          text,
          ...(voice !== undefined ? { voice } : {}),
          ...(speed !== undefined ? { speed } : {}),
          ...(language !== undefined ? { language } : {}),
        });
        return { status: 200, file: { mimeType: "audio/wav", data: audio, headers: { "cache-control": "no-store" } } };
      }
      if (request.path === LISTEN_ROUTE) {
        if (request.method !== "POST") return reply(schemas.VoiceError, { error: "method not allowed", code: "input" }, 405);
        let body: unknown;
        try { body = await request.json(); } catch { throw new SpeechError("The request body must be JSON.", 400, "input"); }
        if (!isRecord(body)) throw new SpeechError("The listen request must be an object.", 400, "input");
        const session = body["session"];
        if (typeof session !== "string" || !session) throw new SpeechError("Listen needs a session.", 400, "input");
        const record = (await deps.readRegistry()).find((entry) => entry.id === session);
        if (!record) throw new SpeechError("Conversation not found.", 404, "session");
        if (record.worker) throw new SpeechError("Voice mode runs on the machine this browser is connected to; this session runs on a remote worker.", 409, "remote");
        const notReady = await speech.readiness();
        if (notReady) throw new SpeechError(notReady, 409, "not_ready");
        const silence = body["silence"] ?? 0.8;
        if (typeof silence !== "number" || !(silence >= 0.3 && silence <= 2)) {
          throw new SpeechError("The pause before sending must be between 0.3 and 2 seconds.", 400, "input");
        }
        const language = body["language"];
        if (language !== undefined && (typeof language !== "string" || (language !== "" && !/^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})?$/u.test(language)))) {
          throw new SpeechError("That language is not valid.", 400, "input");
        }
        const path = voiceListenTicket(session, silence, typeof language === "string" ? language : undefined);
        if (!path) throw new SpeechError("Too many voice connections are starting; try again.", 503, "busy");
        return reply(schemas.VoiceListenTicket, { path });
      }
      return undefined;
    } catch (error) {
      return failure(error);
    }
  }

  return { handle };
}

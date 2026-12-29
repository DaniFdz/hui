/**
 * `GET /__hui/sessions/:id/tool-outputs/:handle`: the full text of a large bash or read result HUI stored for a local
 * Durable conversation (`runtimes/tool-outputs.ts`). The chat's Full output link opens it in a new tab, which cannot
 * send `x-hui`, so this route accepts that header or a browser-attested same-origin load and refuses everything
 * cross-site (the rule attachments and bot memory pages follow). The route resolves the session's own conversation;
 * a worker session or a session without stored outputs is refused, and an unknown or evicted handle is a plain 404.
 */
import { CLIENT_HEADER, contentDisposition, type RouteRequest, type RouteResult } from "../http/route.ts";
import type { RouteSchema } from "../api/index.ts";
import { durableConversationId } from "../runtimes/durable.ts";
import { TOOL_OUTPUT_HANDLE } from "../runtimes/tool-outputs.ts";

export const routeSchemas: RouteSchema[] = [];

export const TOOL_OUTPUT_ROUTE = /^\/__hui\/sessions\/([^/]+)\/tool-outputs\/(out_[0-9a-f]{16})$/u;

type Deps = {
  session(id: string): Promise<{ worker?: string; piSessionFile?: string } | undefined>;
  read(conversationId: number, handle: string): Promise<string | undefined>;
};

export function createToolOutputRoutes(deps: Deps) {
  async function handle(request: RouteRequest): Promise<RouteResult | undefined> {
    const match = TOOL_OUTPUT_ROUTE.exec(request.path);
    if (!match) return undefined;
    const site = request.headers["sec-fetch-site"];
    if (request.headers[CLIENT_HEADER] !== "1" && site !== "same-origin") {
      return { status: 403, body: { error: `missing ${CLIENT_HEADER} header` } };
    }
    if (request.method !== "GET") return { status: 405, body: { error: "method not allowed" } };
    const id = decodeURIComponent(match[1] ?? "");
    const session = await deps.session(id);
    if (!session) return { status: 404, body: { error: `unknown session: ${id}` } };
    if (session.worker) {
      return { status: 409, body: { error: `This conversation runs on ${session.worker}; its stored tool outputs are read there.` } };
    }
    const conversationId = durableConversationId(session.piSessionFile);
    if (conversationId === undefined) return { status: 404, body: { error: "no stored tool output for this conversation" } };
    const handle = match[2]!;
    if (!TOOL_OUTPUT_HANDLE.test(handle)) return { status: 404, body: { error: "tool output not found" } };
    const text = await deps.read(conversationId, handle);
    if (text === undefined) return { status: 404, body: { error: "tool output not found" } };
    return {
      status: 200,
      file: {
        mimeType: "text/plain; charset=utf-8",
        data: Buffer.from(text, "utf8"),
        headers: {
          "cross-origin-resource-policy": "same-origin",
          "content-security-policy": "default-src 'none'; sandbox",
          "content-disposition": contentDisposition("inline", `tool-output-${handle}.txt`),
        },
      },
    };
  }

  return { handle };
}

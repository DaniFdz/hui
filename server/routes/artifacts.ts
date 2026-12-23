/**
 * Conversation artifact routes: read all current artifacts for a conversation, or let the operator remove one from the
 * Artifacts view. Adding and editing artifacts is owned by the agent tool (`server/agent-tools/artifacts.ts`).
 */
import { ArtifactError, ArtifactsResponse } from "../api/artifacts.ts";
export { routeSchemas } from "../api/artifacts.ts";
import { ArtifactInputError, ArtifactNotFoundError, type ArtifactStore } from "../agent-tools/artifacts.ts";
import { reply, type JsonResult, type RouteRequest } from "../http/route.ts";
import type { SessionRecord } from "../sessions/sessions.ts";

const COLLECTION = /^\/__hui\/sessions\/([^/]+)\/artifacts$/u;
const ITEM = /^\/__hui\/sessions\/([^/]+)\/artifacts\/([^/]+)$/u;

export type ArtifactRouteDeps = {
  artifacts: ArtifactStore;
  readRegistry: () => Promise<readonly Readonly<SessionRecord>[]>;
};

export function createArtifactRoutes(deps: ArtifactRouteDeps) {
  return {
    async handle(request: RouteRequest): Promise<JsonResult | undefined> {
      const collection = COLLECTION.exec(request.path);
      if (collection) {
        if (request.method !== "GET") return reply(ArtifactError, { error: "method not allowed" }, 405);
        let id: string;
        try { id = decodeURIComponent(collection[1]!); } catch { return reply(ArtifactError, { error: "invalid session id" }, 400); }
        if (!(await deps.readRegistry()).some((record) => record.id === id)) {
          return reply(ArtifactError, { error: `unknown session: ${id}` }, 404);
        }
        return reply(ArtifactsResponse, { artifacts: deps.artifacts.list(id) });
      }

      const item = ITEM.exec(request.path);
      if (!item) return undefined;
      if (request.method !== "DELETE") return reply(ArtifactError, { error: "method not allowed" }, 405);
      let id: string;
      let artifactId: string;
      try {
        id = decodeURIComponent(item[1]!);
        artifactId = decodeURIComponent(item[2]!);
      } catch {
        return reply(ArtifactError, { error: "invalid artifact path" }, 400);
      }
      if (!(await deps.readRegistry()).some((record) => record.id === id)) {
        return reply(ArtifactError, { error: `unknown session: ${id}` }, 404);
      }
      try {
        // The operator's removal is final for that id: the store tombstones it so the agent can never recreate it.
        await deps.artifacts.remove(id, artifactId, { tombstone: true });
        return reply(ArtifactsResponse, { artifacts: deps.artifacts.list(id) });
      } catch (error) {
        if (error instanceof ArtifactNotFoundError) return reply(ArtifactError, { error: error.message }, 404);
        if (error instanceof ArtifactInputError) return reply(ArtifactError, { error: error.message }, 400);
        throw error;
      }
    },
  };
}

/** Generated from docs/api.schema.json by scripts/api-schema.ts. Do not edit. */

export type Artifact = { "id": string; "kind": ArtifactKind; "title": string; "summary"?: string; "url"?: string; "media"?: ArtifactMedia; "version": number; "createdAt": string; "updatedAt": string; "content"?: string; };

export type ArtifactError = { "error": string; };

export type ArtifactKind = ("pr") | ("mermaid") | ("html") | ("media") | ("markdown") | ("link");

export type ArtifactMedia = { "id": string; "name": string; "kind": ArtifactMediaKind; "mimeType": string; "size": number; "url": string; "path"?: string; "sha256"?: string; };

export type ArtifactMediaKind = ("image") | ("video") | ("audio") | ("file");

export type ArtifactSummary = { "id": string; "kind": ArtifactKind; "title": string; "summary"?: string; "url"?: string; "media"?: ArtifactMedia; "version": number; "createdAt": string; "updatedAt": string; };

export type ArtifactsResponse = { "artifacts": Array<Artifact>; };

/** Public artifact payloads for a conversation's live Artifacts view and its routes. */
import { Type, type Static } from "typebox";

export const ArtifactKind = Type.Union([
  Type.Literal("pr"),
  Type.Literal("mermaid"),
  Type.Literal("html"),
  Type.Literal("media"),
  Type.Literal("markdown"),
  Type.Literal("link"),
], { $id: "ArtifactKind" });
export type ArtifactKind = Static<typeof ArtifactKind>;

export const ArtifactMediaKind = Type.Union([
  Type.Literal("image"),
  Type.Literal("video"),
  Type.Literal("audio"),
  Type.Literal("file"),
], { $id: "ArtifactMediaKind" });
export type ArtifactMediaKind = Static<typeof ArtifactMediaKind>;

export const ArtifactMedia = Type.Object({
  id: Type.String(),
  name: Type.String(),
  kind: ArtifactMediaKind,
  mimeType: Type.String(),
  size: Type.Number(),
  url: Type.String(),
  path: Type.Optional(Type.String()),
  /** Lowercase hex SHA-256 of the staged copy, kept so a media artifact refuses a duplicate file by content. */
  sha256: Type.Optional(Type.String()),
}, { $id: "ArtifactMedia" });
export type ArtifactMedia = Static<typeof ArtifactMedia>;

/** Lightweight artifact metadata carried inside SessionSnapshot so large HTML/Markdown bodies never bloat stream frames. */
export const ArtifactSummary = Type.Object({
  id: Type.String(),
  kind: ArtifactKind,
  title: Type.String(),
  summary: Type.Optional(Type.String()),
  url: Type.Optional(Type.String()),
  media: Type.Optional(ArtifactMedia),
  version: Type.Number(),
  createdAt: Type.String(),
  updatedAt: Type.String(),
}, { $id: "ArtifactSummary" });
export type ArtifactSummary = Static<typeof ArtifactSummary>;

/** Full artifact record returned by the Artifacts routes, including `content` for mermaid, html and markdown artifacts. */
export const Artifact = Type.Object({
  ...ArtifactSummary.properties,
  content: Type.Optional(Type.String()),
}, { $id: "Artifact" });
export type Artifact = Static<typeof Artifact>;

export const ArtifactsResponse = Type.Object({
  artifacts: Type.Array(Artifact),
}, { $id: "ArtifactsResponse" });
export type ArtifactsResponse = Static<typeof ArtifactsResponse>;

export const ArtifactError = Type.Object({
  error: Type.String(),
}, { $id: "ArtifactError" });
export type ArtifactError = Static<typeof ArtifactError>;

export const routeSchemas = [
  { method: "GET", path: "/__hui/sessions/:id/artifacts", response: ArtifactsResponse },
  { method: "DELETE", path: "/__hui/sessions/:id/artifacts/:aid", response: ArtifactsResponse },
];

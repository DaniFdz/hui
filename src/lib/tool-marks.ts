/**
 * The marks a tool call wears: one CLI map keyed by the binary a shell command runs, the kind glyphs for a call that
 * is not a command, the waiting lane's question mark and the thinking lane's dots. One map shared by the transcript's
 * tool call group (`views/chat/tool-call-group.ts`) and the Agent Monitor cards (`components/subagent-monitor.ts`), so
 * both surfaces draw the same mark for the same binary.
 */
import { html, type TemplateResult } from "lit";
import { brandMarks, icons } from "./icons.ts";

/** A mark's glyph and, when the CLI has one, its brand tint; a CLI without one keeps the row's muted ink. */
export type ToolMark = { glyph: TemplateResult; color?: string };

/** A command's own mark, by the CLI it runs: the binary's name is the only signal a transcript carries. */
export const CLI_MARKS: Record<string, ToolMark> = {
  git: { glyph: brandMarks.github, color: "#e6edf3" }, gh: { glyph: brandMarks.github, color: "#e6edf3" },
  npm: { glyph: icons.box, color: "#cb3837" }, pnpm: { glyph: icons.box, color: "#f9ad00" },
  yarn: { glyph: icons.box, color: "#2c8ebb" }, bun: { glyph: icons.box, color: "#fbf0df" },
  node: { glyph: icons.box, color: "#5fa04e" }, deno: { glyph: icons.box, color: "#a3e635" },
  docker: { glyph: icons.box, color: "#2496ed" }, podman: { glyph: icons.box, color: "#c084fc" },
  curl: { glyph: icons.globe, color: "#4aa8ff" }, wget: { glyph: icons.globe, color: "#4aa8ff" }, http: { glyph: icons.globe, color: "#4aa8ff" },
  grep: { glyph: icons.search }, rg: { glyph: icons.search }, ag: { glyph: icons.search },
  cat: { glyph: icons.fileText }, head: { glyph: icons.fileText }, tail: { glyph: icons.fileText }, less: { glyph: icons.fileText }, bat: { glyph: icons.fileText },
  ls: { glyph: icons.folder }, find: { glyph: icons.folder }, tree: { glyph: icons.folder },
  make: { glyph: icons.wrench }, cmake: { glyph: icons.wrench }, cargo: { glyph: icons.wrench, color: "#dea584" },
  go: { glyph: icons.wrench, color: "#00add8" }, tsc: { glyph: icons.wrench },
  vitest: { glyph: icons.wrench, color: "#8fbf3f" }, jest: { glyph: icons.wrench, color: "#c21325" }, pytest: { glyph: icons.wrench, color: "#0a9edc" },
  kubectl: { glyph: brandMarks.kubernetes, color: "#326ce5" }, k9s: { glyph: brandMarks.kubernetes, color: "#326ce5" },
  minikube: { glyph: brandMarks.kubernetes, color: "#326ce5" }, kind: { glyph: brandMarks.kubernetes, color: "#326ce5" },
  kustomize: { glyph: brandMarks.kubernetes, color: "#326ce5" },
  helm: { glyph: icons.plug, color: "#277a9f" },
  terraform: { glyph: icons.plug, color: "#a78bfa" }, aws: { glyph: icons.plug, color: "#ff9900" },
  gcloud: { glyph: icons.plug, color: "#4285f4" }, ssh: { glyph: icons.plug }, rsync: { glyph: icons.plug },
};

/** A non-command call's mark kind: what the call did, which decides the glyph when no CLI names the tool. */
export type ToolMarkKind = "read" | "search" | "edit" | "run" | "web" | "other";

/** One glyph per kind of call; a shell command without a known CLI runs with `run`, the terminal mark. */
export const KIND_GLYPHS: Record<ToolMarkKind, TemplateResult> = {
  read: icons.fileText,
  search: icons.search,
  edit: icons.edit,
  run: icons.squareTerminal,
  web: icons.globe,
  other: icons.wrench,
};

/** The waiting lane's mark: the question the operator has to answer before the child goes on. */
export const QUESTION_GLYPH: TemplateResult = icons.messageSquare;

/** The thinking lane's mark: a child between calls, drawing no tool mark of its own. */
export const THINK_GLYPH: TemplateResult = html`<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.7" /><circle cx="12" cy="12" r="1.7" /><circle cx="19" cy="12" r="1.7" /></svg>`;

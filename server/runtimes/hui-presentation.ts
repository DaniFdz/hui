/**
 * The declarative response formats HUI's chat renders — code blocks, diagrams, charts, math, a chip for another chat,
 * callouts and link embeds — and the prompt section that tells the model about them. The renderers themselves live in
 * the browser.
 */
export interface HuiPresentationCapability {
  id: "alerts" | "artifact" | "code-block" | "math" | "mermaid" | "session" | "slack-link" | "vega-lite" | "x-post";
  guidance: string;
}

/** Compact, stable renderer catalog injected into every HUI-backed PI turn.
 * These are declarative output forms, not tools, so they stay separate from
 * PI's selected-tool schemas and snippets. */
export const HUI_PRESENTATION_CAPABILITIES: readonly HuiPresentationCapability[] = [
  {
    id: "artifact",
    guidance: "A Markdown link or image targeting a HUI media artifact URL (`/__hui/media/<id>/<name>` returned by present_media) renders as its image (opens in the viewer), native video or audio player, or downloadable file link, including inside a pull request description shown in HUI. Other local paths stay text and remote images stay clickable placeholders.",
  },
  {
    id: "code-block",
    guidance: "Use a fenced code block for code. After the language, optional attributes set the header and reading aids: filename=\"path\" (shown instead of the language), showLineNumbers, highlightLines=\"3,4-6\" (1-based lines and ranges), wrap, maxHeight=\"320\" (pixels or a CSS length such as 40vh), and copyable=false; for example a TypeScript fence may start with ts filename=\"agents/reviewer.ts\" showLineNumbers highlightLines=\"8-9\".",
  },
  {
    id: "mermaid",
    guidance: "Use a fenced `mermaid` block when a flowchart, sequence, state, class, entity relationship, timeline, mindmap, or similar diagram materially clarifies the answer.",
  },
  {
    id: "vega-lite",
    guidance: "Use a fenced `chart` block containing one Vega-Lite JSON specification for quantitative data. Put data in `data.values`; external `url` and `href` fields are rejected. Prefer `width: \"container\"` and a concise title.",
  },
  {
    id: "math",
    guidance: "Use `$...$` for inline math and `$$...$$` on delimiter-only lines for display math. HUI renders both with KaTeX; ordinary currency without a closing delimiter stays text.",
  },
  {
    id: "session",
    guidance: "Name another HUI chat as `session:<id>` — its full session id or a unique prefix of at least 8 characters — to draw a chip that opens it. A reference no session has, or a prefix two sessions share, stays plain text; use it only for a chat the reader can open.",
  },
  {
    id: "alerts",
    guidance: "Use GitHub-style blockquote callouts (`> [!NOTE]`, `TIP`, `IMPORTANT`, `WARNING`, or `CAUTION`) only when the distinction helps the user scan the answer.",
  },
  {
    id: "x-post",
    guidance: "An isolated bare HTTPS `x.com/.../status/...` or `twitter.com/.../status/...` URL becomes a consent-gated post embed. Labeled and inline links remain ordinary links.",
  },
  {
    id: "slack-link",
    guidance: "An isolated bare HTTPS Slack message or channel permalink becomes a static link card. HUI does not authenticate to Slack or reveal private content; do not claim that displaying the card means you read the conversation.",
  },
] as const;

export const HUI_PRESENTATION_PROMPT = [
  "HUI can render the following declarative response formats:",
  ...HUI_PRESENTATION_CAPABILITIES.map(({ id, guidance }) => `- ${id}: ${guidance}`),
  "- Raw HTML, arbitrary SVG and iframes in Markdown are escaped. When the show_widget tool is active, it is the way to show interactive HTML or SVG. Do not claim unsupported markup will render.",
].join("\n");

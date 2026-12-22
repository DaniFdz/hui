/**
 * Pure acceptance rules for a conversation's Artifacts store: the canonical GitHub pull-request URL a `pr` artifact
 * must carry, the URL identity that collapses GitHub spellings into one duplicate key, the diagram-type header a
 * `mermaid` artifact must start with, and the `factory-` id prefix reserved for the Factory mirror. No I/O: the store
 * calls these inside its synchronous merge and their tests live beside this file.
 */

/** The id prefix the Factory mirror owns; the agent's `artifact` tool refuses to upsert or remove one. */
export const RESERVED_ARTIFACT_ID_PREFIX = "factory-";

export function isReservedArtifactId(id: string): boolean {
  return id.startsWith(RESERVED_ARTIFACT_ID_PREFIX);
}

const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/u;
const REPO = /^[A-Za-z0-9._-]{1,100}$/u;
const NUMBER = /^[1-9]\d{0,8}$/u;

function githubParts(parsed: URL): { owner: string; repo: string; rest: string[] } | undefined {
  if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || parsed.username || parsed.password) return undefined;
  const host = parsed.hostname.toLowerCase();
  if (host !== "github.com" && host !== "www.github.com") return undefined;
  const [owner = "", rawRepo = "", ...rest] = parsed.pathname.split("/").filter(Boolean);
  const repo = rawRepo.replace(/\.git$/u, "");
  if (!OWNER.test(owner) || !REPO.test(repo) || repo === "." || repo === "..") return undefined;
  return { owner, repo, rest };
}

/**
 * The one GitHub pull-request URL a `pr` artifact stores, or undefined when `raw` is not a GitHub pull request:
 * `http(s)://github.com/<owner>/<repo>/pull/<n>` (an optional `www.` and trailing path such as `/files` accepted),
 * returned as `https://github.com/<owner>/<repo>/pull/<n>`.
 */
export function canonicalGitHubPullUrl(raw: string): string | undefined {
  let parsed: URL;
  try { parsed = new URL(raw); } catch { return undefined; }
  const github = githubParts(parsed);
  if (github === undefined) return undefined;
  const [section, number] = github.rest;
  if (section !== "pull" || number === undefined || !NUMBER.test(number)) return undefined;
  return `https://github.com/${github.owner}/${github.repo}/pull/${number}`;
}

/**
 * The identity two URLs compare by for the duplicate refusal. GitHub pull and issue URLs collapse to
 * `github:<owner>/<repo>#<n>` (owner/repo lowercased, `www`/http and any trailing path ignored), other GitHub paths
 * to `github:<owner>/<repo>[/<path>]` (owner/repo lowercased), and every other URL to its `new URL(url)` string.
 */
export function artifactUrlIdentity(raw: string): string {
  let parsed: URL;
  try { parsed = new URL(raw); } catch { return `url:${raw}`; }
  const github = githubParts(parsed);
  if (github !== undefined) {
    const slug = `${github.owner.toLowerCase()}/${github.repo.toLowerCase()}`;
    const [section, number] = github.rest;
    if ((section === "pull" || section === "issues") && number !== undefined && NUMBER.test(number)) {
      return `github:${slug}#${number}`;
    }
    return `github:${slug}${github.rest.length ? `/${github.rest.join("/")}` : ""}`;
  }
  return `url:${parsed.toString()}`;
}

/**
 * The diagram-type header `mermaidDiagramType` accepts, spelling for spelling, as mermaid 12 recognises them: the
 * documented types plus the beta detectors the renderer ships. A header outside this list is refused before the
 * source reaches the browser; full parsing stays with mermaid in the renderer.
 */
export const MERMAID_DIAGRAM_TYPES: ReadonlySet<string> = new Set([
  "flowchart", "flowchart-elk", "graph",
  "sequenceDiagram", "classDiagram", "classDiagram-v2", "stateDiagram", "stateDiagram-v2",
  "erDiagram", "journey", "gantt", "pie", "quadrantChart", "requirementDiagram", "requirement", "gitGraph",
  "C4Context", "C4Container", "C4Component", "C4Dynamic", "C4Deployment",
  "mindmap", "timeline", "sankey", "sankey-beta", "xychart", "xychart-beta", "block-beta", "block",
  "packet-beta", "packet", "kanban", "architecture", "architecture-beta", "radar-beta", "treemap", "info",
  "eventmodeling", "agentflow-beta", "swimlane-beta", "ishikawa-beta", "ishikawa",
  "treeView-beta", "venn-beta", "usecase-beta", "wardley-beta", "cynefin-beta",
  "railroad-beta", "railroad-ebnf-beta", "railroad-abnf-beta", "railroad-peg-beta",
]);

/**
 * The diagram type a mermaid source starts with, or undefined when the first real line names none: leading `%%`
 * comments, `%%{ … }%%` init directives and a closed YAML front matter block are skipped first, then the first
 * word (letters, digits, `-`) must be one of `MERMAID_DIAGRAM_TYPES`.
 */
export function mermaidDiagramType(source: string): string | undefined {
  let rest = source.replace(/^\uFEFF/u, "");
  for (let step = 0; step < 64; step += 1) {
    rest = rest.replace(/^\s+/u, "");
    if (rest.startsWith("%%{")) {
      const end = rest.indexOf("}%%");
      if (end === -1) return undefined;
      rest = rest.slice(end + 3);
      continue;
    }
    if (rest.startsWith("%%")) {
      const newline = rest.indexOf("\n");
      if (newline === -1) return undefined;
      rest = rest.slice(newline + 1);
      continue;
    }
    if (/^---[ \t]*\r?\n/u.test(rest)) {
      const lines = rest.split(/\r?\n/u);
      let closing = -1;
      for (let index = 1; index < lines.length; index += 1) {
        if (/^---[ \t]*$/u.test(lines[index] ?? "")) { closing = index; break; }
      }
      if (closing === -1) return undefined;
      rest = lines.slice(closing + 1).join("\n");
      continue;
    }
    const token = /^([A-Za-z][A-Za-z0-9-]*)/u.exec(rest)?.[1];
    return token !== undefined && MERMAID_DIAGRAM_TYPES.has(token) ? token : undefined;
  }
  return undefined;
}

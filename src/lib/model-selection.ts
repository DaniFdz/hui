/**
 * Model search, provider grouping and launch-model resolution for the pickers. PI owns the model catalog and its
 * default; this module only names, groups and matches entries, and decides which available model a new session starts
 * with.
 */
import type { RuntimeModel } from "../api/sessions.ts";

export function modelSearchText(model: RuntimeModel): string {
  return `${model.name} ${model.id} ${model.provider} ${model.provider}/${model.id}`.toLowerCase();
}

export function matchesModelSearch(text: string, query: string): boolean {
  const terms = query.trim().toLowerCase().split(/\s+/u).filter(Boolean);
  return terms.every((term) => text.toLowerCase().includes(term));
}

/** Never silently launch PI's excluded default when a selectable model exists. */
export function resolveLaunchModel(
  models: readonly RuntimeModel[],
  selected: string,
  defaultRef: string,
): RuntimeModel | undefined {
  const find = (ref: string) => models.find((model) => `${model.provider}/${model.id}` === ref);
  return find(selected) ?? find(defaultRef) ?? models[0];
}

/** The provider names HUI says itself. PI's ids are technical (`openai-codex`, `zai-coding-cn`) wherever the catalog is
 * a file, and a picker's group header is the one place a full name reads better. */
const PROVIDER_LABELS: Readonly<Record<string, string>> = {
  "amazon-bedrock": "Amazon Bedrock",
  anthropic: "Anthropic",
  azure: "Azure",
  baseten: "Baseten",
  cerebras: "Cerebras",
  "cloudflare-ai-gateway": "Cloudflare AI Gateway",
  "cloudflare-workers-ai": "Cloudflare Workers AI",
  deepseek: "DeepSeek",
  fireworks: "Fireworks",
  "github-copilot": "GitHub Copilot",
  google: "Google",
  "google-vertex": "Google Vertex",
  groq: "Groq",
  huggingface: "Hugging Face",
  "kimi-coding": "Kimi Coding",
  meta: "Meta",
  minimax: "MiniMax",
  "minimax-cn": "MiniMax CN",
  mistral: "Mistral",
  moonshotai: "Moonshot AI",
  "moonshotai-cn": "Moonshot AI CN",
  nvidia: "NVIDIA",
  openai: "OpenAI",
  "openai-codex": "OpenAI Codex",
  opencode: "OpenCode",
  "opencode-go": "OpenCode Go",
  openrouter: "OpenRouter",
  together: "Together",
  "vercel-ai-gateway": "Vercel AI Gateway",
  xai: "xAI",
  xiaomi: "Xiaomi",
  zai: "Z.ai",
  "zai-coding-cn": "Z.ai Coding CN",
};

/** Words a provider id spells as an initialism. A custom gateway's id (`ai-gw-google`) reads as `AI Gw Google` rather
 * than losing its capitals. */
const INITIALISMS = new Set(["ai", "api", "aws", "cli", "cn", "gcp", "gpt", "llm", "ml", "sdk", "ui"]);

/** A provider's name as a group header reads it: the built-in providers get their own name, and anything else (a local
 * server, a custom gateway) reads as its id with each word capitalized. */
export function providerLabel(provider: string): string {
  const known = PROVIDER_LABELS[provider];
  if (known) return known;
  const words = provider.split(/[-_.\s]+/u).filter(Boolean).map((word) =>
    INITIALISMS.has(word.toLowerCase()) ? word.toUpperCase() : word.charAt(0).toUpperCase() + word.slice(1));
  return words.join(" ") || provider;
}

/** One provider's place in the picker: its id, the header it reads as, and its models in catalog order. */
export type ProviderModels = { provider: string; label: string; models: RuntimeModel[] };

/** Models grouped by provider in the order PI lists the catalog: each provider once, its models in catalog order, so
 * the picker's headers follow the catalog instead of sorting providers away from the model the operator last chose. */
export function groupModelsByProvider(models: readonly RuntimeModel[]): ProviderModels[] {
  const groups = new Map<string, RuntimeModel[]>();
  for (const model of models) {
    const group = groups.get(model.provider);
    if (group) group.push(model);
    else groups.set(model.provider, [model]);
  }
  return [...groups].map(([provider, group]) => ({ provider, label: providerLabel(provider), models: group }));
}

/** The note a model name ends with, and the name before it: `Gemini 4 Neon (AI Gateway)` splits into
 * `Gemini 4 Neon` and `AI Gateway`. Undefined for a name that ends without one. */
function splitTrailingNote(name: string): { rest: string; note: string } | undefined {
  const match = /^(.*?)\s*\(([^()]*)\)$/u.exec(name);
  return match ? { rest: match[1]!.trimEnd(), note: match[2]!.trim() } : undefined;
}

/** A model's name as a row reads it. PI's own names pass through unchanged; a name that repeats a trailing note
 * (`Gemini 4 Neon (AI Gateway) (AI Gateway)`, from a hand-written catalog) keeps it once. Passing `providerLabel` for
 * the group the row sits in also drops a note that only repeats that provider, while every note that still tells two
 * models apart (`(AI Gateway, 1M)`, `(Bedrock)`, `(Q5_K_M)`) stays. A name with nothing else to show keeps its note. */
export function formatModelDisplayName(
  model: Pick<RuntimeModel, "name" | "provider" | "id">,
  options: { providerLabel?: string } = {},
): string {
  const name = (model.name ?? "").replace(/\s+/gu, " ").trim() || model.id;
  // `( AI Gateway )` and `Foo  (X)` are the same note spaced differently.
  let display = name.replace(/\(\s+/gu, "(").replace(/\s+\)/gu, ")");
  for (let split = splitTrailingNote(display); split; split = splitTrailingNote(display)) {
    const previous = splitTrailingNote(split.rest);
    if (!split.rest || !previous || previous.note.toLowerCase() !== split.note.toLowerCase()) break;
    display = split.rest;
  }
  const label = options.providerLabel?.trim().toLowerCase();
  const note = splitTrailingNote(display);
  if (label && note?.rest) {
    const only = note.note.toLowerCase();
    if (only === label || only === model.provider.toLowerCase()) display = note.rest;
  }
  return display;
}

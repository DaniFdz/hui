import assert from "node:assert/strict";
import { test } from "vitest";
import {
  formatModelDisplayName,
  groupModelsByProvider,
  matchesModelSearch,
  modelSearchText,
  providerLabel,
  resolveLaunchModel,
} from "./model-selection.ts";

const models = [
  { provider: "gateway", id: "anthropic/opus", name: "Claude Opus" },
  { provider: "local", id: "fast", name: "Quick" },
];

test("model search matches every word across name, provider and full reference", () => {
  const text = modelSearchText(models[0]!);
  for (const query of ["", "   ", "OPUS  gateway", "gateway/anthropic/opus", "claude anthropic"]) {
    assert.equal(matchesModelSearch(text, query), true, query);
  }
  assert.equal(matchesModelSearch(text, "opus missing"), false);
  assert.equal(matchesModelSearch(modelSearchText(models[1]!), "opus"), false);
});

test("launch selection prefers a valid choice then default then first configured model", () => {
  assert.equal(resolveLaunchModel(models, "local/fast", "gateway/anthropic/opus"), models[1]);
  assert.equal(resolveLaunchModel(models, "removed/id", "local/fast"), models[1]);
  assert.equal(resolveLaunchModel(models, "", "excluded/default"), models[0]);
  assert.equal(resolveLaunchModel([], "local/fast", "gateway/anthropic/opus"), undefined);
});

const named = (provider: string, id: string, name: string) => ({ provider, id, name });

test("a model name keeps one copy of a note its catalog repeated", () => {
  assert.equal(
    formatModelDisplayName(named("ai-gw-google", "gemini-4-neon", "Gemini 4 Neon (AI Gateway) (AI Gateway)")),
    "Gemini 4 Neon (AI Gateway)",
  );
  assert.equal(
    formatModelDisplayName(named("local", "m", "Qwen4 35B (Q5_K_M) (Q5_K_M) (Q5_K_M)")),
    "Qwen4 35B (Q5_K_M)",
  );
  assert.equal(formatModelDisplayName(named("local", "m", "Gemini 4 Neon (AI Gateway)")), "Gemini 4 Neon (AI Gateway)");
  assert.equal(formatModelDisplayName(named("local", "m", "Gemini 4 Neon (AI Gateway, chat only)")), "Gemini 4 Neon (AI Gateway, chat only)");
  assert.equal(formatModelDisplayName(named("local", "m", "Vendor (A) (B) (A)")), "Vendor (A) (B) (A)",
    "only a repeated note at the end collapses; distinct notes are not reordered or dropped");
});

test("a model name names its model even when its catalog spelled the spacing oddly", () => {
  assert.equal(formatModelDisplayName(named("local", "m", "  Inkling   2  Mini ")), "Inkling 2 Mini");
  assert.equal(formatModelDisplayName(named("local", "m", "Inkling ( Q5_K_M )")), "Inkling (Q5_K_M)");
  // A name with nothing else to show is not emptied by a dedupe or a provider strip.
  assert.equal(formatModelDisplayName(named("local", "m", "(AI Gateway) (AI Gateway)")), "(AI Gateway)");
  assert.equal(formatModelDisplayName(named("local", "m", "")), "m", "an unnamed model reads as its id");
});

test("a note that only repeats the provider is dropped inside that provider's group, and nowhere else", () => {
  const carbon = named("ai-gw-google", "gemini-4-carbon", "Gemini 4 Carbon (AI Gateway)");
  assert.equal(formatModelDisplayName(carbon, { providerLabel: "AI Gateway" }), "Gemini 4 Carbon");
  assert.equal(formatModelDisplayName(carbon), "Gemini 4 Carbon (AI Gateway)", "outside a group the note still says where it runs");
  // A note that disambiguates two models of the same provider survives the strip.
  const chatOnly = formatModelDisplayName(named("ai-gw-gemini", "g", "Gemini 3.5 Flash-Lite (AI Gateway, chat only)"), { providerLabel: "AI Gateway" });
  assert.equal(chatOnly, "Gemini 3.5 Flash-Lite (AI Gateway, chat only)");
  assert.equal(formatModelDisplayName(named("ai-gw-google", "g", "Gemini 4 (ai-gw-google)"), { providerLabel: "AI Gateway" }),
    "Gemini 4", "the provider's own id is a redundant note too");
});

test("a provider reads as its name, and an unknown one as its capitalized id", () => {
  assert.equal(providerLabel("openai-codex"), "OpenAI Codex");
  assert.equal(providerLabel("zai-coding-cn"), "Z.ai Coding CN");
  assert.equal(providerLabel("xai"), "xAI");
  assert.equal(providerLabel("inkling-mini"), "Inkling Mini");
  assert.equal(providerLabel("ai-gw-google"), "AI Gw Google");
  assert.equal(providerLabel(""), "");
});

test("grouping keeps the catalog's provider order and each provider's model order", () => {
  const catalog = [
    named("ai-gw-google", "gemini-4-neon", "Gemini 4 Neon (AI Gateway) (AI Gateway)"),
    named("inkling-mini", "inkling2-mini", "Inkling 2 Mini"),
    named("ai-gw-google", "gemini-4-carbon", "Gemini 4 Carbon (AI Gateway)"),
  ];
  assert.deepEqual(groupModelsByProvider(catalog), [
    {
      provider: "ai-gw-google",
      label: "AI Gw Google",
      models: [catalog[0], catalog[2]],
    },
    { provider: "inkling-mini", label: "Inkling Mini", models: [catalog[1]] },
  ]);
  assert.deepEqual(groupModelsByProvider([]), []);
  // Search still matches every model the groups hold, across providers.
  const rows = groupModelsByProvider(catalog).flatMap((group) => group.models);
  assert.equal(rows.filter((model) => matchesModelSearch(modelSearchText(model), "gemini gateway")).length, 2);
});

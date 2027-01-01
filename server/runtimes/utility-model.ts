/**
 * One-shot calls to a configured utility model (`provider/id`) through the gateway's Durable models, the provider
 * accounts and resilience included. Used by the export reviewer and the live call's handoff note.
 */
import { clampThinkingLevel, type Api, type Model } from "@earendil-works/pi-ai";
import { durableHost } from "./durable-host.ts";
import { lowestThinkingLevel as leastLevel, withUpstreamThinkingMap } from "./thinking-level.ts";

export type UtilityCompletion = (model: string, request: { system: string; prompt: string; signal: AbortSignal; session: string; least?: boolean }) => Promise<string>;

/** Resolves one configured `provider/id` against the gateway's models, refreshing the catalog once if needed. */
export async function resolveUtilityModel(ref: string): Promise<Model<Api>> {
  const host = durableHost();
  await host.open();
  const slash = ref.indexOf("/");
  if (slash <= 0 || slash === ref.length - 1) throw new Error(`Unknown model: ${ref}`);
  let model = host.models.getModel(ref.slice(0, slash), ref.slice(slash + 1));
  if (!model) {
    await host.refreshModels();
    model = host.models.getModel(ref.slice(0, slash), ref.slice(slash + 1));
  }
  if (!model) throw new Error(`Unknown model: ${ref}`);
  return model;
}

/** One completion at low thinking (`least`: as little as the model allows, for a quick retry). */
export const utilityCompletion: UtilityCompletion = async (ref, { system, prompt, signal, session, least }) => {
  const host = durableHost();
  const model = await resolveUtilityModel(ref);
  const sent = least ? withUpstreamThinkingMap(model, (provider, id) => host.models.getModel(provider, id)) : model;
  const level = least ? leastLevel(sent) : clampThinkingLevel(model, "low");
  const reply = await host.models.completeSimple(sent, {
    systemPrompt: system,
    messages: [{ role: "user", content: [{ type: "text", text: prompt }], timestamp: Date.now() }],
  }, { signal, sessionId: session, ...(level === "off" ? {} : { reasoning: level }) });
  if (reply.stopReason === "error" || reply.stopReason === "aborted") throw new Error(reply.errorMessage || `The model stopped: ${reply.stopReason}`);
  return reply.content.flatMap((part) => part.type === "text" ? [part.text] : []).join("");
};

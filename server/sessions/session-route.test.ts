/**
 * What a lead or a child starts on: a route's model and level, or a raw model HUI's Settings selects, else the saved
 * primary. A model the operator never chose, an unknown route or a bad level is refused before a session exists, and a
 * caller's own model and level are never inherited.
 */
import assert from "node:assert/strict";
import { test } from "vitest";
import type { Settings } from "../api/settings.ts";
import { assertModelAvailable, leadRouting, resolveSubagentRoute } from "./session-route.ts";

type Models = Settings["models"];

const worker = { name: "worker", description: "Implements one scoped change.", model: "deepseek/deepseek-v4", thinking: "high" as const };
const reviewer = { name: "reviewer", description: "Tries to break a diff.", model: "google/gemini-9" };
const inheriting = { name: "explorer", description: "Read-only investigation.", model: "" };

function models(overrides: Partial<Models> = {}): Models {
  return {
    primary: "deepseek/deepseek-v4",
    fallback: "openai/gpt-6",
    fallbacks: ["openai/gpt-6"],
    utility: "openai/gpt-6-mini",
    thinking: "medium",
    retryAttempts: 0,
    routes: [worker, reviewer, inheriting],
    ...overrides,
  };
}

test("a lead refuses a raw model HUI's Settings does not select, naming the selected ones", () => {
  assert.throws(
    () => leadRouting({ models: models(), model: "anthropic/claude-opus-5-5" }),
    (error: Error) => {
      assert.equal(error.name, "AgentToolInputError");
      assert.equal(
        error.message,
        "The lead runs on a model selected in HUI's Settings → Models. Selected: deepseek/deepseek-v4, openai/gpt-6, openai/gpt-6-mini, google/gemini-9, or a route (worker, reviewer, explorer).",
      );
      return true;
    },
  );
});

test("a lead refuses a raw model when Settings selects nothing, and says so", () => {
  assert.throws(
    () => leadRouting({ models: models({ primary: "", fallback: "", utility: "", thinking: "", routes: [] }), model: "deepseek/deepseek-v4" }),
    (error: Error) => {
      assert.equal(
        error.message,
        "The lead runs on a model selected in HUI's Settings → Models. Selected: none yet.",
      );
      return true;
    },
  );
});

test("a refusal offers no route while none is configured", () => {
  assert.throws(
    () => leadRouting({ models: models({ routes: [] }), model: "anthropic/claude-opus-5-5" }),
    {
      name: "AgentToolInputError",
      message: "The lead runs on a model selected in HUI's Settings → Models. Selected: deepseek/deepseek-v4, openai/gpt-6, openai/gpt-6-mini.",
    },
  );
});

test("a route lands the lead on its own model and thinking level, not the saved default", () => {
  assert.deepEqual(
    leadRouting({ models: models({ thinking: "low" }), route: "worker", available: ["deepseek/deepseek-v4"] }),
    { model: "deepseek/deepseek-v4", thinking: "high" },
  );
});

test("a call that names nothing starts on the primary with the saved reasoning level", () => {
  assert.deepEqual(leadRouting({ models: models(), available: ["deepseek/deepseek-v4"] }), {
    model: "deepseek/deepseek-v4",
    thinking: "medium",
  });
});

test("a call that names nothing with no primary starts on the runtime's own model", () => {
  assert.deepEqual(leadRouting({ models: models({ primary: "", thinking: "" }), available: ["deepseek/deepseek-v4"] }), {});
});

test("an explicit thinking level wins over the route's and the saved default", () => {
  assert.deepEqual(
    leadRouting({ models: models({ thinking: "low" }), route: "worker", thinking: "minimal" }),
    { model: "deepseek/deepseek-v4", thinking: "minimal" },
  );
});

test("a route with no model falls back to the primary", () => {
  assert.deepEqual(leadRouting({ models: models(), route: "explorer" }), {
    model: "deepseek/deepseek-v4",
    thinking: "medium",
  });
});

test("a route sent with a model is refused: the route already names one", () => {
  assert.throws(
    () => leadRouting({ models: models(), route: "worker", model: "deepseek/deepseek-v4" }),
    { name: "AgentToolInputError", message: "Pass route or model, not both: a route already names a model." },
  );
});

test("a raw model Settings selects through the utility or a configured route is accepted", () => {
  assert.deepEqual(leadRouting({ models: models(), model: "openai/gpt-6-mini" }), {
    model: "openai/gpt-6-mini",
    thinking: "medium",
  });
  assert.deepEqual(leadRouting({ models: models(), model: "google/gemini-9" }), {
    model: "google/gemini-9",
    thinking: "medium",
  });
});

test("a raw model must use provider/id format", () => {
  assert.throws(
    () => leadRouting({ models: models(), model: "deepseek-v4" }),
    { name: "AgentToolInputError", message: "model must use provider/id format." },
  );
});

test("a selected raw model the catalog does not hold is refused with the catalog's sentence", () => {
  assert.throws(
    () => leadRouting({ models: models({ primary: "anthropic/gpt-6" }), model: "anthropic/gpt-6", available: ["openai/gpt-6", "openai/gpt-6-mini"] }),
    { name: "AgentToolInputError", message: "Unknown model: anthropic/gpt-6. Did you mean openai/gpt-6?" },
  );
  assert.throws(
    () => leadRouting({ models: models({ primary: "openai/gpt-7", fallback: "", utility: "", routes: [] }), available: ["openai/gpt-6", "openai/gpt-6-mini"] }),
    { name: "AgentToolInputError", message: "Unknown model: openai/gpt-7. Available models include openai/gpt-6, openai/gpt-6-mini." },
  );
});

test("an empty catalog never blocks a selected model", () => {
  assert.deepEqual(leadRouting({ models: models(), model: "openai/gpt-6", available: [] }), {
    model: "openai/gpt-6",
    thinking: "medium",
  });
});

test("a lead never inherits the calling chat's reasoning level", () => {
  const routed = leadRouting({ models: models({ thinking: "", routes: [{ ...worker, thinking: undefined }] }), route: "worker" });
  assert.equal("thinking" in routed, false);
  assert.equal("thinking" in leadRouting({ models: models({ thinking: "" }) }), false);
});

test("a thinking level HUI does not accept is refused", () => {
  assert.throws(
    () => leadRouting({ models: models(), thinking: "extreme" }),
    { name: "AgentToolInputError", message: "Unsupported thinking level: extreme" },
  );
});

test("an unknown route names the configured ones, or says none are", () => {
  assert.throws(
    () => leadRouting({ models: models(), route: "verifier" }),
    { name: "AgentToolInputError", message: "Unknown route: verifier. Configured routes are worker, reviewer, explorer." },
  );
  assert.throws(
    () => leadRouting({ models: models({ routes: [] }), route: "verifier" }),
    {
      name: "AgentToolInputError",
      message: "Unknown route: verifier. No subagent routes are configured yet; add one in HUI's Settings → Models → Subagent routes.",
    },
  );
});

test("a route whose model the catalog does not hold names the route to fix", () => {
  assert.throws(
    () => leadRouting({ models: models(), route: "worker", available: ["openai/gpt-6"] }),
    {
      name: "AgentToolInputError",
      message: "Route worker names an unavailable model; update it in HUI's Settings → Models → Subagent routes.",
    },
  );
});

test("a route with no model never blames the route for an unavailable primary", () => {
  assert.throws(
    () => leadRouting({
      models: models({ primary: "openai/missing", fallback: "", utility: "", routes: [inheriting] }),
      route: "explorer",
      available: ["openai/gpt-6"],
    }),
    { name: "AgentToolInputError", message: "Unknown model: openai/missing. Available models include openai/gpt-6." },
  );
});

test("Ultra is the operator's own level, so a call never delegates it", () => {
  assert.throws(
    () => leadRouting({ models: models(), thinking: "ultra" }),
    { name: "AgentToolInputError", message: "Unsupported thinking level: ultra" },
  );
});

test("the moved helpers keep their contract", () => {
  assert.equal(resolveSubagentRoute(models().routes, "worker"), worker);
  assert.doesNotThrow(() => assertModelAvailable([], "nobody/nothing"));
  assert.doesNotThrow(() => assertModelAvailable(["deepseek/deepseek-v4"], "deepseek/deepseek-v4"));
});

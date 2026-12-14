import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { resolveConnectorIcon } from "./connector-icons.ts";

describe("connector icons", () => {
  it("auto-matches well-known MCP brands from URL, id or name", () => {
    const linear = resolveConnectorIcon({ id: "linear", name: "Linear", transport: "http", url: "https://mcp.linear.app/mcp" });
    assert.equal(linear.kind, "svg");
    if (linear.kind === "svg") assert.equal(linear.brand, "linear");

    const sentry = resolveConnectorIcon({ id: "errors", name: "Production Errors", transport: "http", url: "https://mcp.sentry.dev/mcp" });
    assert.equal(sentry.kind, "svg");
    if (sentry.kind === "svg") assert.equal(sentry.brand, "sentry");

    const notes = resolveConnectorIcon({ id: "notes-mcp", name: "Notes MCP", transport: "stdio" });
    assert.equal(notes.kind, "svg");
    if (notes.kind === "svg") assert.equal(notes.brand, "files");
  });

  it("falls back to clean transport glyphs when no brand matches and honors custom emoji/preset overrides", () => {
    const stdio = resolveConnectorIcon({ id: "custom-cli", name: "My Tool", transport: "stdio" });
    assert.equal(stdio.kind, "svg");
    if (stdio.kind === "svg") assert.equal(stdio.brand, undefined);

    const emoji = resolveConnectorIcon({ id: "custom-cli", name: "My Tool", transport: "stdio", icon: "🚀" });
    assert.deepEqual(emoji, { kind: "emoji", text: "🚀" });

    const preset = resolveConnectorIcon({ id: "custom-cli", name: "My Tool", transport: "stdio", icon: "github" });
    assert.equal(preset.kind, "svg");
    if (preset.kind === "svg") assert.equal(preset.brand, "github");
  });
});

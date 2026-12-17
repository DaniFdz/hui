import assert from "node:assert/strict";
import { test } from "vitest";
import { formatRecoveryCountdown, recoveryBannerCopy, recoveryWorkingLabel } from "./recovery.ts";

test("formatRecoveryCountdown formats seconds, minutes and hours concisely", () => {
  const now = 1_700_000_000_000;
  assert.equal(formatRecoveryCountdown(now - 500, now), "now");
  assert.equal(formatRecoveryCountdown(now + 34_000, now), "34s");
  assert.equal(formatRecoveryCountdown(now + 135_000, now), "2m 15s");
  assert.equal(formatRecoveryCountdown(now + 12 * 60_000, now), "12m");
  assert.equal(formatRecoveryCountdown(now + 72 * 60_000, now), "1h 12m");
});

test("recoveryWorkingLabel replaces Working with live rate-limit and reconnect countdowns", () => {
  const now = 1_700_000_000_000;
  assert.equal(
    recoveryWorkingLabel({
      kind: "rate_limit",
      phase: "retrying",
      provider: "anthropic",
      attempt: 2,
      retryAt: now + 42_000,
      message: "Rate limited",
    }, now),
    "Rate limited on anthropic · retrying in 42s (attempt 2)",
  );
  assert.equal(
    recoveryWorkingLabel({
      kind: "gateway_disconnected",
      phase: "retrying",
      provider: "corp-proxy",
      retryAt: now + 2_000,
      message: "Reconnecting",
    }, now),
    "Reconnecting to corp-proxy · retrying in 2s",
  );
});

test("recoveryBannerCopy derives distinct actions for gateway disconnect and quota exhaustion", () => {
  const now = 1_700_000_000_000;
  const models = [
    { provider: "openai", id: "gpt-5.4", name: "GPT-5.4" },
    { provider: "anthropic", id: "claude-sonnet-4-6", name: "Claude Sonnet 4.6" },
  ];

  const disconnected = recoveryBannerCopy({
    kind: "gateway_disconnected",
    phase: "paused",
    provider: "corp-proxy",
    retryAt: now + 240_000,
    message: "Waiting",
  }, models, now);
  assert.match(disconnected.title, /waiting for corp-proxy to reconnect/i);
  assert.match(disconnected.subtitle, /Next automatic check in 4m/);
  assert.equal(disconnected.canAutoResume, false);

  const quota = recoveryBannerCopy({
    kind: "quota",
    phase: "paused",
    provider: "openai",
    model: "openai/gpt-5.4",
    retryAt: now + 72 * 60_000,
    suggestedFallback: "anthropic/claude-sonnet-4-6",
    message: "Quota reached",
  }, models, now);
  assert.equal(quota.title, "Quota reached on GPT-5.4");
  assert.equal(quota.fallbackLabel, "Claude Sonnet 4.6");
  assert.equal(quota.canAutoResume, true);
  assert.equal(quota.hasAutoResume, false);
});

/**
 * Pure presentation helpers for session recovery state: formats live retry countdowns that replace the generic
 * "Working…" label while a request backs off, and derives the paused-banner title, subtitle, 1-click fallback label
 * and auto-resume copy without holding timers or talking to the API.
 */
import type { RuntimeModel, RuntimeRecovery } from "../api/sessions.ts";

/** Formats a future timestamp relative to `now` into a compact countdown (`34s`, `2m 15s`, `1h 12m`). */
export function formatRecoveryCountdown(targetAt: number, now: number): string {
  const remainingSec = Math.ceil((targetAt - now) / 1_000);
  if (remainingSec <= 0) return "now";
  if (remainingSec < 60) return `${remainingSec}s`;
  const totalMin = Math.floor(remainingSec / 60);
  const sec = remainingSec % 60;
  if (totalMin < 60) return sec > 0 && totalMin < 10 ? `${totalMin}m ${sec}s` : `${totalMin}m`;
  const hours = Math.floor(totalMin / 60);
  const min = totalMin % 60;
  return min > 0 ? `${hours}h ${min}m` : `${hours}h`;
}

/** Formats a local wall-clock time (`15:30`) for reset / auto-resume timestamps. */
export function formatRecoveryClockTime(targetAt: number): string {
  return new Date(targetAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
}

/** Replaces the generic "Working…" indicator while a session is actively waiting on a retry or reconnect. */
export function recoveryWorkingLabel(recovery: RuntimeRecovery, now: number): string {
  const attempt = recovery.attempt && recovery.attempt > 0 ? ` (attempt ${recovery.attempt})` : "";
  const countdown = recovery.retryAt ? formatRecoveryCountdown(recovery.retryAt, now) : undefined;
  const timing = countdown && countdown !== "now" ? `in ${countdown}` : "now…";

  if (recovery.kind === "gateway_disconnected") {
    return `Reconnecting to ${recovery.provider} · retrying ${timing}`;
  }
  if (recovery.kind === "rate_limit") {
    return `Rate limited on ${recovery.provider} · retrying ${timing}${attempt}`;
  }
  return `Retrying ${recovery.provider} · ${timing}${attempt}`;
}

export type RecoveryBannerView = {
  title: string;
  subtitle: string;
  fallbackRef?: string;
  fallbackLabel?: string;
  canAutoResume: boolean;
  hasAutoResume: boolean;
  autoResumeLabel?: string;
};

function displayModelName(ref: string | undefined, models: readonly RuntimeModel[]): string {
  if (!ref) return "";
  const found = models.find((m) => `${m.provider}/${m.id}` === ref);
  return found?.name || ref;
}

/** Builds the paused recovery card's copy and available primary actions for the composer neighbor banner. */
export function recoveryBannerCopy(
  recovery: RuntimeRecovery,
  models: readonly RuntimeModel[],
  now: number,
): RecoveryBannerView {
  const fallbackRef = recovery.suggestedFallback;
  const fallbackLabel = fallbackRef ? displayModelName(fallbackRef, models) : undefined;
  const hasFutureReset = typeof recovery.retryAt === "number" && recovery.retryAt > now;
  const hasAutoResume = typeof recovery.autoResumeAt === "number" && recovery.autoResumeAt > now;
  const autoResumeLabel = hasAutoResume
    ? `Auto-resuming at ${formatRecoveryClockTime(recovery.autoResumeAt!)} (${formatRecoveryCountdown(recovery.autoResumeAt!, now)})`
    : hasFutureReset
      ? `Auto-resume at ${formatRecoveryClockTime(recovery.retryAt!)}`
      : undefined;

  if (recovery.kind === "gateway_disconnected") {
    const countdown = recovery.retryAt ? formatRecoveryCountdown(recovery.retryAt, now) : undefined;
    const nextCheck = countdown && countdown !== "now" ? `Next automatic check in ${countdown}.` : "Checking connection…";
    return {
      title: `Paused — waiting for ${recovery.provider} to reconnect`,
      subtitle: `${nextCheck} Sending a message or clicking Retry now wakes every waiting session once connected.`,
      ...(fallbackRef ? { fallbackRef, fallbackLabel } : {}),
      canAutoResume: false,
      hasAutoResume: false,
    };
  }

  if (recovery.kind === "quota") {
    const modelName = displayModelName(recovery.model, models) || recovery.provider;
    let subtitle = "Switch to another model to continue immediately, or retry once quota resets.";
    if (hasAutoResume) {
      subtitle = `${autoResumeLabel}. Or switch models now without losing context.`;
    } else if (hasFutureReset) {
      subtitle = `Resets at ${formatRecoveryClockTime(recovery.retryAt!)} (in ${formatRecoveryCountdown(recovery.retryAt!, now)}).`;
    }
    return {
      title: `Quota reached on ${modelName}`,
      subtitle,
      ...(fallbackRef ? { fallbackRef, fallbackLabel } : {}),
      canAutoResume: hasFutureReset,
      hasAutoResume,
      ...(autoResumeLabel ? { autoResumeLabel } : {}),
    };
  }

  // Stage-2 rate limit paused state
  const countdown = recovery.retryAt ? formatRecoveryCountdown(recovery.retryAt, now) : undefined;
  const nextCheck = countdown && countdown !== "now" ? `Next automatic check in ${countdown}.` : "Checking rate limit…";
  return {
    title: `Paused — rate limited on ${recovery.provider}`,
    subtitle: `${nextCheck} You can retry now or switch to another model.`,
    ...(fallbackRef ? { fallbackRef, fallbackLabel } : {}),
    canAutoResume: false,
    hasAutoResume: false,
  };
}

/**
 * The browser side of offline reading: the build id this page was compiled
 * with, best-effort production-only service-worker registration that recovers a
 * registration the browser reports with no worker in any slot, and the check
 * that keeps an old cached page from restoring live controls against a newer
 * gateway build. Development has no build id and never registers the worker.
 */
import { GatewayHttpError } from "./gateway-error.ts";

declare const __HUI_BUILD_ID__: string | undefined;

const BUILD_URL = "/offline-build.json";
const WORKER_URL = "/offline-worker.js";
const CHECK_TIMEOUT_MS = 4_000;

const BUILD_ID = typeof __HUI_BUILD_ID__ === "string" ? __HUI_BUILD_ID__ : undefined;

export class OutdatedBuildError extends Error {
  constructor(message = "HUI has a newer build. Reload HUI to continue.") {
    super(message);
    this.name = "OutdatedBuildError";
  }
}

export async function assertCurrentBuild(signal?: AbortSignal): Promise<void> {
  if (!BUILD_ID) return;
  const deadline = AbortSignal.any([AbortSignal.timeout(CHECK_TIMEOUT_MS), ...(signal ? [signal] : [])]);
  const response = await fetch(BUILD_URL, { cache: "no-store", signal: deadline });
  if (!response.ok) throw new GatewayHttpError(response.status, `HUI could not confirm this page's build (${response.status}).`);
  const payload: unknown = await response.json().catch(() => undefined);
  if (payload === null || typeof payload !== "object" || !("build" in payload) || typeof payload.build !== "string" || !payload.build) {
    throw new OutdatedBuildError("HUI could not confirm this page's build. Reload HUI to continue.");
  }
  if (payload.build !== BUILD_ID) throw new OutdatedBuildError();
}

/** A registration the browser hands back with no worker in any slot: nothing is installing, waiting or active. */
export function workerless(registration: Pick<ServiceWorkerRegistration, "installing" | "waiting" | "active">): boolean {
  return !(registration.installing ?? registration.waiting ?? registration.active);
}

/**
 * Registers the offline worker, and recovers the registration WebKit can resolve to while an earlier document's
 * `unregister()` is still landing: that one reports no worker in any slot and never gets one by itself, which leaves
 * the page unable to serve itself offline. Every step is decided from the state the browser reports afterwards, so a
 * registration that installed is left alone and one that cannot install is reported once instead of being retried:
 * `update()` makes the browser re-fetch the worker script and install it, and when that still leaves nothing, a fresh
 * `register()` after `unregister()` replaces the registration that is on its way out. A rejected step is no worse than
 * the workerless registration it ran on, so its outcome is read from the next state, not from its own promise.
 */
/** How long one registration call may stay unanswered before the browser's previous worker teardown is tried again. */
const REGISTER_ATTEMPT_MS = 1_500;
const REGISTER_ATTEMPTS = 2;

class RegisterTimeout extends Error {}

async function registerWorker(
  container: Pick<ServiceWorkerContainer, "register">,
  url: string,
): Promise<ServiceWorkerRegistration> {
  for (let attempt = 1; ; attempt += 1) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        container.register(url),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new RegisterTimeout("offline worker registration timed out")), REGISTER_ATTEMPT_MS);
        }),
      ]);
    } catch (error) {
      if (!(error instanceof RegisterTimeout) || attempt >= REGISTER_ATTEMPTS) throw error;
    } finally {
      clearTimeout(timer);
    }
  }
}

/** Bounds one browser bookkeeping call: a step WebKit leaves unanswered must not stall the recovery. */
async function settle(action: Promise<unknown>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      action.catch(() => {}),
      new Promise<void>((resolve) => { timer = setTimeout(resolve, ms); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

const REGISTRATION_STEP_MS = 500;

async function recoverOfflineWorker(
  container: Pick<ServiceWorkerContainer, "register">,
  url: string,
  report: boolean,
): Promise<ServiceWorkerRegistration> {
  let registration = await registerWorker(container, url);
  if (!workerless(registration)) return registration;
  await settle(registration.update(), REGISTRATION_STEP_MS);
  if (!workerless(registration)) return registration;
  await settle(registration.unregister(), REGISTRATION_STEP_MS);
  registration = await registerWorker(container, url);
  if (!workerless(registration)) return registration;
  if (report) console.warn("[hui.offlineWorker] the browser kept a registration with no worker after a second install: this page cannot serve itself offline.");
  return registration;
}

export async function ensureOfflineWorker(
  container: Pick<ServiceWorkerContainer, "register">,
  url: string,
): Promise<ServiceWorkerRegistration> {
  return recoverOfflineWorker(container, url, true);
}

/** How often and how long `prepareOffline` retries a registration the browser handed back with no worker at all. */
const WORKERLESS_RETRY_MS = 500;
const WORKERLESS_RETRIES = 8;

export function prepareOffline(): void {
  if (!BUILD_ID || globalThis.isSecureContext !== true) return;
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
  const container = navigator.serviceWorker;
  const url = `${WORKER_URL}?build=${encodeURIComponent(BUILD_ID)}`;
  const attempt = (remaining: number) => {
    const retry = () => {
      if (remaining > 0) {
        setTimeout(() => attempt(remaining - 1), WORKERLESS_RETRY_MS);
        return;
      }
      console.warn("[hui.offlineWorker] the browser kept a registration with no worker after a second install: this page cannot serve itself offline.");
    };
    void recoverOfflineWorker(container, url, false).then((registration) => {
      if (!workerless(registration)) return;
      retry();
    }, retry);
  };
  attempt(WORKERLESS_RETRIES);
}

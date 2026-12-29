/**
 * `hui doctor` reports state an upgraded HUI needs changed, and `hui doctor --fix` changes it. Every check only reads,
 * so a report is safe while a gateway runs. Fixes run under the lifecycle lock, after the gateway is confirmed
 * stopped, so none starts meanwhile. A breaking change to persisted state ships with a check here (CONTRIBUTING.md).
 */
import { gatewayStatus as currentGatewayStatus, type GatewayStatus } from "./gateway.ts";
import { appCheck } from "./doctor-app.ts";
import { appearanceCheck } from "./doctor-appearance.ts";
import { speechCheck } from "./doctor-speech.ts";
import { fallbackCheck } from "./doctor-fallback.ts";
import { autonomyCheck } from "./doctor-autonomy.ts";
import { botsCheck } from "./doctor-bots.ts";
import { chiefsCheck } from "./doctor-chiefs.ts";
import { optChatCheck } from "./doctor-optchat.ts";
import { staffCheck } from "./doctor-staff.ts";
import { datadogCheck } from "./doctor-datadog.ts";
import { kanbanCheck } from "./doctor-kanban.ts";
import { piSessionsCheck } from "./doctor-pi-sessions.ts";
import { triggersCheck } from "./doctor-triggers.ts";
import { extensionsCheck } from "./doctor-extensions.ts";
import { coordinationCheck } from "./doctor-coordination.ts";
import { connectorsCheck } from "./doctor-connectors.ts";
import { factoryCheck } from "./doctor-factory.ts";
import { withLifecycleLock } from "./state.ts";
import type { Installation } from "./installation.ts";
import type { DoctorCheck, DoctorItem, DoctorResult } from "./doctor-types.ts";

export type DoctorReport = { ok: boolean; checks: DoctorResult[] };

/** Every check, in report order. The app check needs the installation: `--fix` reinstalls the app from it. */
export function doctorChecks(installation: Installation): readonly DoctorCheck[] {
  return [piSessionsCheck, triggersCheck, botsCheck, chiefsCheck, optChatCheck, staffCheck, datadogCheck, kanbanCheck, appearanceCheck, speechCheck, fallbackCheck, autonomyCheck, coordinationCheck, connectorsCheck, factoryCheck, extensionsCheck(installation.packageRoot), appCheck(installation)];
}

export async function runDoctor(options: {
  installation: Installation;
  fix?: boolean;
  checks?: readonly DoctorCheck[];
  gatewayStatus?: () => Promise<GatewayStatus>;
  lock?: <T>(operation: () => Promise<T>) => Promise<T>;
}): Promise<DoctorReport> {
  const checks = options.checks ?? doctorChecks(options.installation);
  let results: DoctorResult[] = [];
  for (const check of checks) results.push(await check.inspect());
  const fixable = checks.filter((check, index) => check.fix && results[index]!.items.some((item) => item.status === "issue"));
  if (options.fix && fixable.length) {
    results = await (options.lock ?? withLifecycleLock)(async () => {
      const gateway = await (options.gatewayStatus ?? currentGatewayStatus)();
      if (gateway.status !== "stopped") {
        throw new Error(`Stop the gateway before hui doctor --fix${gateway.status === "unresponsive" ? " (it is not responding)" : ""}: run hui gateway stop, and stop any development gateway too.`);
      }
      const fixed = [...results];
      for (const check of fixable) fixed[checks.indexOf(check)] = await check.fix!();
      return fixed;
    });
  }
  return { ok: results.every((result) => result.status !== "issue"), checks: results };
}

const MARKS: Record<DoctorItem["status"], string> = { issue: "•", blocked: "!", fixed: "✓", failed: "✗" };

export function formatDoctorReport(report: DoctorReport): string {
  return report.checks.flatMap((check) => [
    `${check.status === "issue" ? "✗" : "✓"} ${check.title}: ${check.summary}`,
    ...check.items.map((item) => `    ${MARKS[item.status]} ${item.label}${item.detail ? `: ${item.detail}` : ""}`),
    ...check.notes.map((note) => `  ${note}`),
  ]).join("\n");
}

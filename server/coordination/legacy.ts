/**
 * What HUI's previous builds left in a bot chat and no longer writes: the `Heartbeat` routine each Chief of Staff was
 * given, and the escalate-to-the-chief push it used to make. A gateway that upgrades keeps those records, so this module names them
 * once, and `cli/doctor-coordination.ts` is what reports them and takes them away under `hui doctor --fix`.
 */

/** The description on the routines a previous HUI build added to every Chief of Staff; only those are reported and
 * removed, so the string is the one those builds wrote and never a Captain's. */
export const LEGACY_HEARTBEAT_DESCRIPTION = "HUI's check of the sessions this chief watches.";

/** The name a previous build gave that routine; a task with any other name or description is the operator's. */
export const LEGACY_HEARTBEAT_NAME = "Heartbeat";

/** The smallest part of an automation task this module reads: enough to tell HUI's old routine from the operator's. */
export type LegacyRoutine = { id: string; name: string; description?: string };

/** Whether a task is the routine a previous build provisioned in a Chief of Staff's chat. */
export function isLegacyHeartbeatRoutine(task: LegacyRoutine): boolean {
  return task.name === LEGACY_HEARTBEAT_NAME && task.description === LEGACY_HEARTBEAT_DESCRIPTION;
}

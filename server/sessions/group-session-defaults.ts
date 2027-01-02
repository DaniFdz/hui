/**
 * The New session defaults a group lends to a session a Captain creates with `create_session`. A value the group
 * stores wins over the Captain's argument and over the caller's context, so the group's directory, machine, Git mode,
 * base ref and Autonomous mode hold for every session it owns. An argument fills in only what the group leaves unset.
 *
 * A Captain works in its own bot folder, which belongs to no project: a grouped session never falls back to it, and a
 * group that names no directory refuses with one sentence rather than place work in the bot's home.
 */
import type { AutonomousMode } from "../api/sessions.ts";
import type { SessionGroupConfig } from "./sessions.ts";

/** A Captain named `local` explicitly, or a worker to place the session on. */
export type RequestedWorker = { kind: "local" } | { kind: "worker"; worker: string };

/** What a grouped Captain reads when neither its group nor its call names the project its sessions belong to. */
export const GROUP_PROJECT_MISSING = "This group has no project directory. Set it in the group's New session defaults.";

/** The stored group a Captain's call names, by its label exactly as the registry keeps it. Undefined when no group carries
 * it: a call that names its own directory may open a session under a new label, and one that names none is refused by
 * name (`createSessionFromAgent`), never placed in the Captain's own folder. */
export function groupNamed<Group extends { label: string }>(label: string, groups: readonly Group[]): Group | undefined {
  return groups.find((group) => group.label === label);
}

/**
 * Where a session a Captain starts works: its group's directory, or the one the call named. It is never the Captain's own
 * folder, which belongs to the bot rather than to a project: a group that names neither refuses with
 * `GROUP_PROJECT_MISSING`. Without a group there is no project, and the caller's own directory stands.
 */
export function projectDirectory(group: { cwd?: string } | undefined, requestedCwd: string | undefined, callerCwd: string): string {
  const named = group?.cwd ?? requestedCwd;
  if (named) return named;
  if (group) throw new Error(GROUP_PROJECT_MISSING);
  return callerCwd;
}

export type GroupSessionDefaults = {
  cwd: string;
  worker?: string;
  worktree: boolean;
  baseRef?: string;
  /** The mode the group starts its sessions in; absent leaves the session on the mode its creator's own defaults give. */
  autonomousMode?: AutonomousMode;
};

export function groupSessionDefaults(options: {
  group?: Pick<SessionGroupConfig, "cwd" | "workspaceMode" | "baseRef" | "worker" | "autonomousMode">;
  caller: { cwd: string; worker?: string };
  requested?: { cwd?: string; worker?: RequestedWorker; worktree?: boolean; baseRef?: string };
}): GroupSessionDefaults {
  const { group, caller, requested = {} } = options;
  const cwd = projectDirectory(group, requested.cwd, caller.cwd);
  const worker = group?.worker
    ?? (requested.worker?.kind === "local" ? undefined
      : requested.worker ? requested.worker.worker : caller.worker);
  // A group's Git choices describe its own directory; without one they cannot apply to another checkout.
  const groupGit = group?.cwd ? group : undefined;
  const worktree = groupGit?.workspaceMode
    ? groupGit.workspaceMode === "worktree"
    : requested.worktree === true;
  const baseRef = (groupGit?.baseRef ?? requested.baseRef) || undefined;
  const autonomousMode = group?.autonomousMode;
  return {
    cwd, ...(worker ? { worker } : {}), worktree, ...(baseRef ? { baseRef } : {}),
    ...(autonomousMode ? { autonomousMode } : {}),
  };
}

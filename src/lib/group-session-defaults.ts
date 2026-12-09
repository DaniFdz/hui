/**
 * Which workspace defaults a session group lends to New Session. A group's worktree mode and base ref apply
 * only when the chosen directory is the group's own and is a real Git checkout. Without a group, New Session
 * keeps the current checkout. Its Autonomous default is the mode a session opened from the group starts on.
 */
import type { AutonomousMode, GitCheckoutInfo, SessionGroup } from "../api/sessions.ts";

/** Apply group defaults only to its original directory and an actual checkout. */
export function groupCheckoutDefaults(directory: string, checkout: GitCheckoutInfo,
  group?: Pick<SessionGroup, "cwd" | "workspaceMode" | "baseRef">) {
  if (!checkout.available || !group) return { worktree: false, baseRef: "" };
  const matching = group.cwd?.trim() === directory.trim();
  return {
    worktree: matching && group.workspaceMode === "worktree",
    baseRef: (matching ? group.baseRef : "") || checkout.defaultBranch || checkout.headBranch || "HEAD",
  };
}

/**
 * The Autonomous mode New Session opens on for this group: the group's own default when it sets one, else the caller's
 * fallback — Settings' Autonomous default in the app, and `off` for a group that states nothing and a caller that names
 * no fallback.
 */
export function groupAutonomyDefault(
  group: Pick<SessionGroup, "autonomousMode"> | undefined,
  fallback: AutonomousMode = "off",
): AutonomousMode {
  return group?.autonomousMode ?? fallback;
}

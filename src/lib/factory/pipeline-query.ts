/**
 * Owns the queries a Factory pipeline read carries: which repositories `GET /__hui/factory/pipelines` resolves its
 * layers for. The browser resolves a repository from the session groups it already holds (`SessionGroup.factory.cwd`,
 * then `SessionGroup.cwd`), because a group's Factory repository is the checkout its lanes run in; the Factory screens
 * name every distinct repository their groups use, after the global layers. Nothing here fetches: the controller issues
 * the reads these queries describe.
 */
import type { SessionGroup } from "../../api/schema/sessions.ts";

/** The query one pipeline read carries: the repository whose `.hui/factory.yaml` is read, and the group whose binding is checked. */
export type FactoryPipelineQuery = { cwd?: string; group?: string };

/** The repository a group names for Factory: its own Factory repository wins over the directory its sessions share. */
export function repositoryOfGroup(group: SessionGroup | undefined): string {
  return group?.factory?.cwd?.trim() || group?.cwd?.trim() || "";
}

/**
 * The queries a Factory screen reads: the global layers first, then one per distinct repository any group names, in
 * group order. The screens cover every group, so they name repositories rather than one group's binding.
 */
export function pipelineQueriesForGroups(groups: readonly SessionGroup[]): readonly FactoryPipelineQuery[] {
  const queries: FactoryPipelineQuery[] = [{}];
  const seen = new Set<string>();
  for (const group of groups) {
    const repo = repositoryOfGroup(group);
    if (!repo || seen.has(repo)) continue;
    seen.add(repo);
    queries.push({ cwd: repo });
  }
  return queries;
}

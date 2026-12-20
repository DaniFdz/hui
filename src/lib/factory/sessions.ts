/**
 * Which sessions belong to the Software Factory and how ordinary session lists keep them out: a lane's leader
 * (`factoryLane`), every worker subagent of that lane (`parentId` below it) and General Chief's one conversation
 * (`factoryChief`) are the Factory page's, never a row of the Agents sidebar, a session picker or the command palette.
 *
 * The rule mirrors the bot chats' (`withoutBotSessions` in `lib/bots/bots.ts`): the registry the browser holds keeps
 * every session, so the Factory page can embed General Chief's chat and a takeover can open a lane's conversation,
 * and only the lists hide them. A list that takes over a lane's session and selects it draws that one row while it is
 * the conversation in front, so the operator keeps a way back to what they just opened.
 */
import type { SessionGroup, SessionView } from "../../api/sessions.ts";
import { sessionTreeIds } from "../session/tree.ts";

/** Whether a session is the Software Factory's own: a lane leader, or General Chief's conversation. A worker subagent
 * of a lane is not marked itself — its `parentId` chain reaches the leader, which `factorySessionIds` resolves. */
export function isFactorySession(session: Pick<SessionView, "factoryLane" | "factoryChief">): boolean {
  return Boolean(session.factoryLane) || session.factoryChief === true;
}

/** Every session id that belongs to the Factory: the lane leaders, General Chief, and every session below a leader. */
export function factorySessionIds(sessions: readonly SessionView[]): Set<string> {
  const roots = sessions.filter(isFactorySession).map((session) => session.id);
  return sessionTreeIds(sessions, roots);
}

/**
 * The session lists without any Factory session: no lane leader, no worker subagent of a lane and no General Chief.
 * Configured groups stay even when emptied, as they would without Factory; the ungrouped group exists only for the
 * sessions it holds, so it goes when the Factory's were all it held. Groups the Factory does not touch keep their
 * identity, so a list built from this reads the same every time.
 */
export function withoutFactorySessions(groups: readonly SessionGroup[]): SessionGroup[] {
  const all = groups.flatMap((group) => group.sessions);
  const factory = factorySessionIds(all);
  if (factory.size === 0) return [...groups];
  return groups.flatMap((group) => {
    if (!group.sessions.some((session) => factory.has(session.id))) return [group];
    const sessions = group.sessions.filter((session) => !factory.has(session.id));
    return sessions.length || (group.label && group.label !== "ungrouped") ? [{ ...group, sessions }] : [];
  });
}

/**
 * The sidebar's groups with the selected Factory session's row kept: a taken-over lane conversation is drawn while it
 * is the one in front, in the group it belongs to, and everything else stays hidden. `listed` is the filtered list
 * the sidebar would draw, `all` the unfiltered registry; a selection that is not a hidden Factory session — or one
 * the list already holds — answers `listed` unchanged.
 */
export function withSelectedFactorySession(
  listed: readonly SessionGroup[],
  all: readonly SessionGroup[],
  selectedId: string,
): readonly SessionGroup[] {
  if (!selectedId) return listed;
  if (listed.some((group) => group.sessions.some((session) => session.id === selectedId))) return listed;
  const selected = all.flatMap((group) => group.sessions).find((session) => session.id === selectedId);
  if (!selected || !factorySessionIds(all.flatMap((group) => group.sessions)).has(selected.id)) return listed;
  const label = selected.group || "ungrouped";
  if (listed.some((group) => group.label === label)) {
    return listed.map((group) => (group.label === label ? { ...group, sessions: [...group.sessions, selected] } : group));
  }
  // The group itself was emptied by the Factory filter: it keeps its place in the registry's order.
  const source = all.find((group) => group.label === label);
  const restored: SessionGroup = { ...(source ?? { label, sessions: [] }), sessions: [selected] };
  const index = all.findIndex((group) => group.label === label);
  const before = index === -1 ? listed : listed.filter((group) => all.findIndex((entry) => entry.label === group.label) < index);
  return [...before, restored, ...listed.filter((group) => !before.includes(group))];
}

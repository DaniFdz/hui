/** Which bots are chiefs of staff, which group a chief's chat belongs to, and which chief supervises a session. */

/** Whether a bot's title marks it as a Chief of Staff: the seeded title, or a group chief's `Chief of Staff · <group>`. */
export function isChiefTitle(title: string | undefined): boolean {
  const value = title?.trim() ?? "";
  return value === "Chief of Staff" || /^Chief of Staff · .+$/u.test(value);
}

/** Whether a bot is a Chief of Staff: its record's `chief`, else what its title marks. HUI writes the field when a chief
 * title is given and keeps it when the operator renames the bot, so the role survives a rename; a record written before
 * the field reads by its title, and the next write of it adopts the role (`hui doctor --fix` adopts it too). */
export function isChiefBot(bot: { chief?: true; title?: string } | undefined): boolean {
  return bot?.chief === true || isChiefTitle(bot?.title);
}

/** The group whose project and machine a bot's chat belongs to: a Chief of Staff's own group, and no one else's. A group
 * is an ordinary field the operator can set on any bot, so only the chief's chat works in its group's project and
 * starts its work on the group's machine; an ordinary bot filed under a group keeps its own directory and machine. */
export function chiefGroupLabel(bot: { chief?: true; group?: string; title?: string } | undefined): string | undefined {
  return bot && isChiefBot(bot) ? bot.group || undefined : undefined;
}

/** The chief that should start watching an Autonomous session: none while a chief's chat already watches it, else the
 * chief of its group, else a Chief of Staff of no group. Archived bots are never chiefs here. */
export function chiefToWatch<Bot extends { chief?: true; title?: string; group?: string; archived?: boolean; sessionId: string }>(
  bots: readonly Bot[],
  records: readonly { id: string; watches?: readonly string[] }[],
  session: { id: string; group: string },
): Bot | undefined {
  const chiefs = bots.filter((bot) => !bot.archived && isChiefBot(bot));
  const watching = new Set(records.filter((record) => record.watches?.includes(session.id)).map((record) => record.id));
  if (chiefs.some((bot) => watching.has(bot.sessionId))) return undefined;
  return chiefs.find((bot) => session.group !== "" && bot.group === session.group) ?? chiefs.find((bot) => !bot.group);
}

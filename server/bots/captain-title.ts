/**
 * Which bots are Captains, which group a Captain's chat belongs to, which Captain supervises a session, and which bots
 * are the Chief of Staff bots the Captain pack replaced.
 *
 * A Captain is the bot the staff pack (`staff/`, now the Captain pack) is seeded into: one home Captain of no group and
 * one Captain per custom session group. It carries the role in its record (`captain: true`), written with a Captain
 * title and kept when the operator renames the bot, so the role survives a rename; a record written before the field
 * reads by its title, and the next write of it adopts the role (`hui doctor --fix` adopts it too).
 *
 * The Chief of Staff role before Captains is read only to archive and report those bots (`isLegacyChiefBot`): no
 * Captain predicate reads the old `chief` field, so a bot that still carries it is never a Captain.
 */

/** Whether a bot's title marks a Chief of Staff from before Captains: the legacy seed's title, or `Chief of Staff ·
 * <group>`. Read only by the migration that archives those bots and by `hui doctor`. */
export function isLegacyChiefTitle(title: string | undefined): boolean {
  const value = title?.trim() ?? "";
  return value === "Chief of Staff" || /^Chief of Staff · .+$/u.test(value);
}

/** Whether a bot is a Chief of Staff from before Captains: its record's `chief`, else what its legacy title marks. HUI
 * archives every one of them once when it seeds Captains (`staff/service.ts`), and `hui doctor` reports the ones still
 * active and archives them under `--fix`. */
export function isLegacyChiefBot(bot: { captain?: true; chief?: true; title?: string } | undefined): boolean {
  return bot?.chief === true || isLegacyChiefTitle(bot?.title);
}

/** Whether a bot's title marks it as a Captain: the shipped title, or a group Captain's `Captain · <group>`. */
export function isCaptainTitle(title: string | undefined): boolean {
  const value = title?.trim() ?? "";
  return value === "Captain" || /^Captain · .+$/u.test(value);
}

/** Whether a bot is a Captain: its record's `captain`, else what its title marks. A record carrying the legacy `chief`
 * field is a Chief of Staff being archived and never a Captain, whatever its title says now. */
export function isCaptainBot(bot: { captain?: true; chief?: true; title?: string } | undefined): boolean {
  if (bot?.chief === true) return false;
  return bot?.captain === true || isCaptainTitle(bot?.title);
}

/** The group whose project and machine a bot's chat belongs to: a Captain's own group, and no one else's. A group is an
 * ordinary field the operator can set on any bot, so only the Captain's chat works in its group's project and starts
 * its work on the group's machine; an ordinary bot filed under a group keeps its own directory and machine. */
export function captainGroupLabel(bot: { captain?: true; chief?: true; group?: string; title?: string } | undefined): string | undefined {
  return bot && isCaptainBot(bot) ? bot.group || undefined : undefined;
}

/** The Captain that should start watching an Autonomous session: none while a Captain's chat already watches it, else
 * the Captain of its group, else the home Captain of no group. Archived bots are never Captains here. */
export function captainToWatch<Bot extends { captain?: true; chief?: true; title?: string; group?: string; archived?: boolean; sessionId: string }>(
  bots: readonly Bot[],
  records: readonly { id: string; watches?: readonly string[] }[],
  session: { id: string; group: string },
): Bot | undefined {
  const captains = bots.filter((bot) => !bot.archived && isCaptainBot(bot));
  const watching = new Set(records.filter((record) => record.watches?.includes(session.id)).map((record) => record.id));
  if (captains.some((bot) => watching.has(bot.sessionId))) return undefined;
  return captains.find((bot) => session.group !== "" && bot.group === session.group) ?? captains.find((bot) => !bot.group);
}

/** Port of cl8n/osu-wiki-status missing-article exclusion rules (OsuWiki.js). */

const ALWAYS_EXCLUDED = [
  /(?:^|\/)legal\/sctl$/i,
  /(?:^|\/)news_styling_criteria$/i,
  /(?:^|\/)staff_log(?:$|\/)/i,
];

const CONTESTS_KEEP = /(?:^|\/)contests\/(?:contest_points|official_support)(?:$|\/)/i;
const TOURNAMENTS_KEEP = /(?:^|\/)tournaments\/(?:badge-weighted_seeding|common_seeding_methods|countries_that_participated_in_osu!_tournaments|official_support)(?:$|\/)/i;

/** True when an EN article should never be listed as missing a translation. */
export function isExcludedFromTranslation(articlePath: string): boolean {
  if (ALWAYS_EXCLUDED.some((re) => re.test(articlePath))) return true;
  if (/(?:^|\/)contests\//i.test(articlePath) && !CONTESTS_KEEP.test(articlePath)) return true;
  if (/(?:^|\/)tournaments\//i.test(articlePath) && !TOURNAMENTS_KEEP.test(articlePath)) return true;
  return false;
}

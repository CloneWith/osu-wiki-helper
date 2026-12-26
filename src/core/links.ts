/** External web links for articles. */

/** osu! wiki page on the official osu! website, e.g. https://osu.ppy.sh/wiki/zh/Beatmap/Title_text */
export function osuWikiPageUrl(locale: string, articlePath: string): string {
  const path = articlePath
    .split('/')
    .filter((segment) => segment.length > 0)
    .map((segment) => encodeURIComponent(segment))
    .join('/');
  return `https://osu.ppy.sh/wiki/${encodeURIComponent(locale)}/${path}`;
}

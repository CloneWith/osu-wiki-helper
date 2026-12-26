/** Formatting helpers shared by the tree view and tooltips (pure, locale-aware via Intl). */

const DAY_MS = 86_400_000;

export type DateFormatMode = 'relative' | 'absolute';

export interface RelativeDate {
  iso: string;
  days: number;
  months: number;
  years: number;
}

export function parseIsoDateParts(iso: string): { y: number; m: number; d: number } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (!m) return null;
  return { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) };
}

/** Days between an ISO date (YYYY-MM-DD, UTC midnight) and "now"; positive when in the past. */
export function ageInDays(iso: string, now: Date = new Date()): number | null {
  const p = parseIsoDateParts(iso);
  if (!p) return null;
  const t = Date.UTC(p.y, p.m - 1, p.d);
  return Math.floor((now.getTime() - t) / DAY_MS);
}

/**
 * Formats an ISO date as absolute (YYYY-MM-DD) or relative ("3 天前" / "3 days ago").
 * Relative formatting picks day / month / year units automatically.
 */
export function formatStatusDate(iso: string, mode: DateFormatMode, langTag: string, now: Date = new Date()): string {
  if (mode === 'absolute') return iso;
  const p = parseIsoDateParts(iso);
  if (!p) return iso;
  const days = Math.floor((now.getTime() - Date.UTC(p.y, p.m - 1, p.d)) / DAY_MS);
  let unit: Intl.RelativeTimeFormatUnit = 'day';
  let value = -days;
  if (days >= 365) {
    unit = 'year';
    value = -Math.floor(days / 365);
  } else if (days >= 30) {
    unit = 'month';
    value = -Math.floor(days / 30);
  }
  try {
    const rtf = new Intl.RelativeTimeFormat(langTag || 'en', { numeric: 'auto' });
    return rtf.format(value, unit);
  } catch {
    return iso;
  }
}

export function formatMinutes(minutes: number): string {
  const m = Math.max(1, Math.round(minutes));
  if (m < 60) return `${m}m`;
  const h = m / 60;
  if (h < 10) return `${(Math.round(h * 10) / 10).toString().replace(/\.0$/, '')}h`;
  return `${Math.round(h)}h`;
}

export function formatNumber(n: number): string {
  return n.toLocaleString('en-US');
}

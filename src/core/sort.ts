import type { Article } from '../model/types';

export type SortBy = 'date' | 'path' | 'workload';
export type SortOrder = 'asc' | 'desc';

export interface SortOptions {
  sortBy: SortBy;
  order: SortOrder;
}

function byPath(a: Article, b: Article): number {
  return a.articlePath.localeCompare(b.articlePath, 'en', { sensitivity: 'base' });
}

/**
 * Sorts articles inside a section.
 * Items lacking the sort key (no date, no estimate) always go last; ties fall back to path.
 */
export function sortArticles(items: readonly Article[], options: SortOptions): Article[] {
  const dir = options.order === 'desc' ? -1 : 1;
  const copy = [...items];
  copy.sort((a, b) => {
    let primary = 0;
    let aMissing = false;
    let bMissing = false;

    if (options.sortBy === 'date') {
      aMissing = !a.outdatedSince;
      bMissing = !b.outdatedSince;
      if (!aMissing && !bMissing) primary = (a.outdatedSince as string).localeCompare(b.outdatedSince as string);
    } else if (options.sortBy === 'workload') {
      aMissing = !a.estimate;
      bMissing = !b.estimate;
      if (!aMissing && !bMissing) primary = (a.estimate as NonNullable<Article['estimate']>).minutes - (b.estimate as NonNullable<Article['estimate']>).minutes;
    }

    if (options.sortBy === 'path') {
      const p = byPath(a, b);
      return p === 0 ? 0 : p * dir;
    }
    if (aMissing !== bMissing) return aMissing ? 1 : -1;
    if (primary !== 0) return primary * dir;
    return byPath(a, b);
  });
  return copy;
}

export interface SortChoice {
  label: string;
  description?: string;
  sortBy: SortBy;
  order: SortOrder;
}

export function parseSort(sortBy: string | undefined, order: string | undefined): SortOptions {
  const by: SortBy = sortBy === 'path' || sortBy === 'workload' || sortBy === 'date' ? sortBy : 'date';
  const ord: SortOrder = order === 'asc' || order === 'desc' ? order : by === 'path' ? 'asc' : 'desc';
  return { sortBy: by, order: ord };
}

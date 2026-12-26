import type { SectionId } from '../core/sections';
import type { WorkloadEstimate, WorkloadInput, WorkloadKind } from '../core/workload';

export type DataSourceMode = 'auto' | 'remote' | 'local';

export interface Article {
  /** Stable identity across refreshes: `${locale}|${section}|${articlePath}`. */
  key: string;
  locale: string;
  section: SectionId;
  kind: WorkloadKind;
  /** e.g. `Beatmap/Title_text`, or `meta/group-info` for meta files. */
  articlePath: string;
  /** Path of the translation file relative to the repo root (posix separators). */
  targetGitPath: string;
  /** Path of the EN source file relative to the repo root (posix separators). */
  sourceGitPath: string;
  /** Committer date (YYYY-MM-DD) of the commit that made the translation outdated. */
  outdatedSince?: string;
  /** SHA recorded in `outdated_since` front matter (enables the EN diff). */
  outdatedSha?: string;
  /** Absolute URL of the osu.wiki EN diff page. */
  diffUrl?: string;
  /** Lines as defined upstream (or as printed in the status page "Lines" column). */
  lines?: number;
  /** Open PR numbers touching the file (remote source only). */
  prs: number[];
  estimate: WorkloadEstimate | null;
  /** Inputs kept so the estimate can be recomputed once diff stats arrive. */
  workloadInput: WorkloadInput;
  /** Local source: EN diff stats are being computed in the background. */
  statsPending?: boolean;
  source: 'remote' | 'local';
}

export interface SectionData {
  id: SectionId;
  articles: Article[];
}

export interface StatusReport {
  locale: string;
  source: 'remote' | 'local';
  fetchedAt: number;
  /** e.g. "Fri, 25 Dec 2026 19:08:43 GMT" (remote page footer). */
  lastUpdatedText?: string;
  sections: SectionData[];
  /** Local source: repository root and base ref used for diffs. */
  repoRoot?: string;
  baseRef?: string;
}

export function makeArticleKey(locale: string, section: SectionId, articlePath: string): string {
  return `${locale}|${section}|${articlePath}`;
}

export function allArticles(report: StatusReport): Article[] {
  const out: Article[] = [];
  for (const s of report.sections) out.push(...s.articles);
  return out;
}

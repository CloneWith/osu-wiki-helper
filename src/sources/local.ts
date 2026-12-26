import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { flag, splitFrontMatter, type FrontMatter } from '../core/frontmatter';
import { countLines, countWords } from '../core/metrics';
import { isExcludedFromTranslation } from '../core/exclusion';
import { sectionsForLocale, type SectionId } from '../core/sections';
import {
  DEFAULT_WORKLOAD_CONFIG,
  estimateWorkload,
  type WorkloadConfig,
  type WorkloadInput,
  type WorkloadKind,
} from '../core/workload';
import { makeArticleKey, type Article, type SectionData, type StatusReport } from '../model/types';
import { tryGit } from '../git/cli';
import { computeEnDiffStats } from '../git/diff';
import { CancelledError, mapPool, type CancelToken } from '../util/pool';

export { CancelledError };

export interface LocalLoadOptions {
  repoRoot: string;
  locale: string;
  /** Ref used as the "current upstream" side of diffs (usually `master`). */
  diffRef: string;
  /** e.g. https://osu.wiki/status; used to build EN diff links. */
  statusUrl: string;
  workloadConfig?: WorkloadConfig;
  token?: CancelToken;
  concurrency?: number;
  /** Called as background EN diff stats arrive (and once when they fail). */
  onStats?: (updated: Article[]) => void;
}

export interface LocalLoadResult {
  report: StatusReport;
  /** Resolves when all background diff stats have been computed. */
  statsDone: Promise<void>;
}

interface FileInfo {
  relPath: string;
  articlePath: string;
  data: FrontMatter;
  lines: number;
  content: string;
  wordsCache?: number;
}

function wordsOf(f: FileInfo): number {
  if (f.wordsCache === undefined) f.wordsCache = countWords(f.content);
  return f.wordsCache;
}

function articlePathOf(relPath: string): string {
  // wiki/Beatmap/Title_text/zh.md -> Beatmap/Title_text
  return relPath.replace(/^wiki\//, '').replace(/\/[^/]+$/, '');
}

async function listWikiArticles(repoRoot: string): Promise<string[]> {
  const wikiDir = join(repoRoot, 'wiki');
  const result: string[] = [];
  async function walk(absDir: string, relDir: string): Promise<void> {
    let entries;
    try {
      entries = await readdir(absDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const abs = join(absDir, e.name);
      const rel = relDir ? `${relDir}/${e.name}` : e.name;
      if (e.isDirectory()) await walk(abs, rel);
      else if (e.isFile() && /^[a-z-]{2,5}\.md$/.test(e.name)) result.push(`wiki/${rel}`);
    }
  }
  await walk(wikiDir, '');
  result.sort();
  return result;
}

async function readIfExists(absPath: string): Promise<string | null> {
  try {
    const st = await stat(absPath);
    if (!st.isFile()) return null;
    return await readFile(absPath, 'utf8');
  } catch {
    return null;
  }
}

function isSha(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{7,40}$/i.test(value.trim());
}

/**
 * Re-computes the osu-wiki status report from a local clone (port of
 * cl8n/osu-wiki-status OsuWiki.js + build-page.js semantics).
 */
export async function loadLocalReport(options: LocalLoadOptions): Promise<LocalLoadResult> {
  const { repoRoot, locale, diffRef, statusUrl } = options;
  const workloadConfig = options.workloadConfig ?? DEFAULT_WORKLOAD_CONFIG;
  const token = options.token;
  const concurrency = options.concurrency ?? 6;
  const statusBase = statusUrl.replace(/\/+$/, '');

  const cancelled = (): boolean => token?.cancelled === true;

  const commitDateCache = new Map<string, string | undefined>();
  const pickaxeCache = new Map<string, string | undefined>();

  async function commitDate(sha: string): Promise<string | undefined> {
    if (commitDateCache.has(sha)) return commitDateCache.get(sha);
    const out = await tryGit(repoRoot, ['log', '-1', '--pretty=%cs', sha], { timeoutMs: 15_000 });
    const date = out?.trim() || undefined;
    commitDateCache.set(sha, date);
    return date;
  }

  async function pickaxeDate(relPath: string): Promise<string | undefined> {
    if (pickaxeCache.has(relPath)) return pickaxeCache.get(relPath);
    const out = await tryGit(
      repoRoot,
      ['log', '-1', '--pickaxe-regex', '--pretty=%cs', '-S^outdated(_translation)?: true', '--', relPath],
      { timeoutMs: 30_000 },
    );
    const date = out?.trim() || undefined;
    pickaxeCache.set(relPath, date);
    return date;
  }

  const relPaths = await listWikiArticles(repoRoot);
  if (cancelled()) throw new CancelledError();

  const enPaths = relPaths.filter((p) => /\/en\.md$/.test(p));
  const localePaths = locale === 'en' ? [] : relPaths.filter((p) => p.endsWith(`/${locale}.md`));

  async function readInfo(relPath: string): Promise<FileInfo | null> {
    const content = await readIfExists(join(repoRoot, relPath));
    if (content === null) return null;
    return {
      relPath,
      articlePath: articlePathOf(relPath),
      data: splitFrontMatter(content).data,
      lines: countLines(content),
      content,
    };
  }

  const enInfos = (await mapPool(enPaths, 16, (p) => readInfo(p))).filter((x): x is FileInfo => x !== null);
  const localeInfos = (await mapPool(localePaths, 16, (p) => readInfo(p))).filter((x): x is FileInfo => x !== null);
  if (cancelled()) throw new CancelledError();

  const enByArticle = new Map(enInfos.map((f) => [f.articlePath, f]));
  const localeByArticle = new Map(localeInfos.map((f) => [f.articlePath, f]));

  const articles: Article[] = [];
  const pending: { article: Article; sha: string; enPath: string }[] = [];

  function pushArticle(args: {
    section: SectionId;
    kind: WorkloadKind;
    articlePath: string;
    targetGitPath: string;
    sourceGitPath: string;
    input: WorkloadInput;
    outdatedSince?: string;
    outdatedSha?: string;
    diffUrl?: string;
    lines?: number;
  }): Article {
    const article: Article = {
      key: makeArticleKey(locale, args.section, args.articlePath),
      locale,
      section: args.section,
      kind: args.kind,
      articlePath: args.articlePath,
      targetGitPath: args.targetGitPath,
      sourceGitPath: args.sourceGitPath,
      outdatedSince: args.outdatedSince,
      outdatedSha: args.outdatedSha,
      diffUrl: args.diffUrl,
      lines: args.lines,
      prs: [],
      estimate: estimateWorkload(args.input, workloadConfig),
      workloadInput: args.input,
      source: 'local',
    };
    articles.push(article);
    return article;
  }

  // ---------------------------------------------------------------- meta files
  const metaEnRel = 'meta/group-info/en.yaml';
  const metaLocaleRel = `meta/group-info/${locale}.yaml`;
  const metaEnContent = await readIfExists(join(repoRoot, metaEnRel));
  const metaEnLines = metaEnContent === null ? undefined : countLines(metaEnContent);

  if (locale !== 'en') {
    const metaLocaleContent = await readIfExists(join(repoRoot, metaLocaleRel));
    if (metaLocaleContent === null) {
      pushArticle({
        section: 'metaMissing',
        kind: 'meta',
        articlePath: 'meta/group-info',
        targetGitPath: metaLocaleRel,
        sourceGitPath: metaEnRel,
        input: { kind: 'meta', lines: metaEnLines },
        lines: metaEnLines,
      });
    } else {
      let metaData: FrontMatter = {};
      try {
        const parsed: unknown = parseYaml(metaLocaleContent);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) metaData = parsed as FrontMatter;
      } catch {
        metaData = {};
      }
      if (flag(metaData, 'outdated_translation')) {
        const shaRaw = metaData.outdated_since;
        const sha = isSha(shaRaw) ? shaRaw.trim() : undefined;
        const date = sha ? await commitDate(sha) : await pickaxeDate(metaLocaleRel);
        pushArticle({
          section: 'metaOutdated',
          kind: 'meta',
          articlePath: 'meta/group-info',
          targetGitPath: metaLocaleRel,
          sourceGitPath: metaEnRel,
          input: { kind: 'meta', lines: countLines(metaLocaleContent) },
          outdatedSince: date,
          outdatedSha: sha,
          diffUrl: sha ? `${statusBase}/diff/${sha}/${metaEnRel}` : undefined,
          lines: countLines(metaLocaleContent),
        });
      }
    }
  }

  // ---------------------------------------------------------------- locale == en
  if (locale === 'en') {
    for (const f of enInfos) {
      const ap = f.articlePath;
      if (flag(f.data, 'outdated')) {
        pushArticle({
          section: 'enOutdated',
          kind: 'update',
          articlePath: ap,
          targetGitPath: f.relPath,
          sourceGitPath: f.relPath,
          input: { kind: 'update', targetWords: wordsOf(f), lines: f.lines, hasDiff: false },
          lines: f.lines,
        });
      }
      if (flag(f.data, 'needs_cleanup')) {
        pushArticle({
          section: 'cleanup',
          kind: 'cleanup',
          articlePath: ap,
          targetGitPath: f.relPath,
          sourceGitPath: f.relPath,
          input: { kind: 'cleanup', lines: f.lines, targetWords: wordsOf(f) },
          lines: f.lines,
        });
      }
      if (flag(f.data, 'stub')) {
        pushArticle({
          section: 'enStub',
          kind: 'translate',
          articlePath: ap,
          targetGitPath: f.relPath,
          sourceGitPath: f.relPath,
          input: { kind: 'translate', lines: f.lines, sourceWords: wordsOf(f) },
          lines: f.lines,
        });
      }
    }
  } else {
    // ------------------------------------------------------ existing translations
    for (const f of localeInfos) {
      const ap = f.articlePath;
      const sourceRel = `wiki/${ap}/en.md`;

      if (flag(f.data, 'outdated_translation')) {
        const shaRaw = f.data.outdated_since;
        const sha = isSha(shaRaw) ? shaRaw.trim() : undefined;
        const date = sha ? await commitDate(sha) : await pickaxeDate(f.relPath);
        const section: SectionId = flag(f.data, 'outdated') ? 'outdatedInEn' : 'outdated';
        const input: WorkloadInput = {
          kind: 'update',
          targetWords: wordsOf(f),
          lines: f.lines,
          hasDiff: false,
        };
        const article = pushArticle({
          section,
          kind: 'update',
          articlePath: ap,
          targetGitPath: f.relPath,
          sourceGitPath: sourceRel,
          input,
          outdatedSince: date,
          outdatedSha: sha,
          diffUrl: sha ? `${statusBase}/diff/${sha}/${sourceRel}` : undefined,
          lines: f.lines,
        });
        if (sha) {
          article.statsPending = true;
          pending.push({ article, sha, enPath: sourceRel });
        }
      }

      if (flag(f.data, 'needs_cleanup')) {
        pushArticle({
          section: 'cleanup',
          kind: 'cleanup',
          articlePath: ap,
          targetGitPath: f.relPath,
          sourceGitPath: sourceRel,
          input: { kind: 'cleanup', lines: f.lines, targetWords: wordsOf(f) },
          lines: f.lines,
        });
      }

      if (flag(f.data, 'no_native_review') || flag(f.data, 'no_native_review_since')) {
        pushArticle({
          section: 'review',
          kind: 'review',
          articlePath: ap,
          targetGitPath: f.relPath,
          sourceGitPath: sourceRel,
          input: { kind: 'review', lines: f.lines, targetWords: wordsOf(f) },
          lines: f.lines,
        });
      }
    }

    // --------------------------------------------------------------- missing
    for (const f of enInfos) {
      const ap = f.articlePath;
      if (localeByArticle.has(ap)) continue;
      if (isExcludedFromTranslation(ap)) continue;
      const outdated = flag(f.data, 'outdated');
      const stub = flag(f.data, 'stub');
      const section: SectionId = outdated ? (stub ? 'stubInEn' : 'missingInEn') : stub ? 'stub' : 'missing';
      pushArticle({
        section,
        kind: 'translate',
        articlePath: ap,
        targetGitPath: `wiki/${ap}/${locale}.md`,
        sourceGitPath: f.relPath,
        input: { kind: 'translate', lines: f.lines, sourceWords: wordsOf(f) },
        lines: f.lines,
      });
    }
  }

  // ------------------------------------------------------------ background stats
  const statsDone = (async () => {
    if (pending.length === 0 || cancelled()) return;
    await mapPool(pending, concurrency, async (p) => {
      if (cancelled()) return;
      const stat = await computeEnDiffStats(repoRoot, diffRef, p.sha, p.enPath);
      if (cancelled()) return;
      const a = p.article;
      a.statsPending = false;
      if (stat) {
        a.workloadInput.hasDiff = true;
        a.workloadInput.addedLines = stat.addedLines;
        a.workloadInput.removedLines = stat.removedLines;
        a.workloadInput.addedWords = stat.addedWords;
        a.workloadInput.removedWords = stat.removedWords;
        a.estimate = estimateWorkload(a.workloadInput, workloadConfig);
      }
      options.onStats?.([a]);
    });
  })();

  // ---------------------------------------------------------------- sections
  const sections: SectionData[] = [];
  for (const id of sectionsForLocale(locale)) {
    const list = articles.filter((a) => a.section === id);
    if (list.length > 0) sections.push({ id, articles: list });
  }

  const report: StatusReport = {
    locale,
    source: 'local',
    fetchedAt: Date.now(),
    sections,
    repoRoot,
    baseRef: diffRef,
  };

  return { report, statsDone };
}

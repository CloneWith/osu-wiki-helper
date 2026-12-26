import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { removeFrontMatterKeys, STRIPPED_ON_COPY } from '../core/frontmatter';
import { isCreateSection, type SectionId } from '../core/sections';
import type { SizeLabel, WorkloadKind } from '../core/workload';
import type { Article } from '../model/types';
import { git, tryGit } from './cli';
import { parseGitHubRemote, type RepoInfo } from './repo';

export type BatchMedium = 'create' | 'open';

/** Snapshot of a selected article (persisted in workspaceState, survives reloads). */
export interface SelectedArticle {
  key: string;
  locale: string;
  articlePath: string;
  section: SectionId;
  kind: WorkloadKind;
  targetGitPath: string;
  sourceGitPath: string;
  diffUrl?: string;
  outdatedSha?: string;
  outdatedSince?: string;
  minutes?: number;
  sizeLabel?: SizeLabel;
  medium: BatchMedium;
}

export function mediumFor(section: SectionId): BatchMedium {
  return isCreateSection(section) ? 'create' : 'open';
}

export function toSelected(article: Article): SelectedArticle {
  return {
    key: article.key,
    locale: article.locale,
    articlePath: article.articlePath,
    section: article.section,
    kind: article.kind,
    targetGitPath: article.targetGitPath,
    sourceGitPath: article.sourceGitPath,
    diffUrl: article.diffUrl,
    outdatedSha: article.outdatedSha,
    outdatedSince: article.outdatedSince,
    minutes: article.estimate?.minutes,
    sizeLabel: article.estimate?.sizeLabel,
    medium: mediumFor(article.section),
  };
}

export class BatchError extends Error {
  constructor(
    readonly code: string,
    message?: string,
  ) {
    super(message ?? code);
    this.name = 'BatchError';
  }
}

export function hashContent(content: string): string {
  return createHash('sha1').update(content, 'utf8').digest('hex');
}

/** Content written for a freshly copied translation file. */
export function contentForCopy(raw: string, targetGitPath: string): string {
  if (targetGitPath.endsWith('.md')) return removeFrontMatterKeys(raw, STRIPPED_ON_COPY);
  return raw;
}

const BAD_BRANCH_RE = /[\s~^:?*[\\]|\.\.|\/\/|@\{|^\/|\/$|\.lock$|^\./;

/** Checks a branch name against git's branch naming rules (shared with the input box validator). */
export function isValidBranchName(name: string): boolean {
  return name.length > 0 && !name.startsWith('-') && !BAD_BRANCH_RE.test(name) && !name.endsWith('.') && !name.endsWith('/');
}

export function renderBranchName(template: string, locale: string, now: Date, count: number): string {
  const date = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`;
  const name = template.replaceAll('{locale}', locale).replaceAll('{date}', date).replaceAll('{count}', String(count)).trim();
  if (!isValidBranchName(name)) {
    throw new BatchError('BAD_BRANCH_NAME');
  }
  return name;
}

export interface BatchPlanItem {
  key: string;
  articlePath: string;
  section: SectionId;
  medium: BatchMedium;
  sourceGitPath: string;
  targetGitPath: string;
  targetExists: boolean;
}

export interface BatchPlan {
  locale: string;
  branch: string;
  baseRef: string;
  /** Full SHA of the base ref when the plan was made. */
  baseCommit: string;
  baseShort: string;
  /** Items whose translation file will be created from the EN source. */
  createItems: BatchPlanItem[];
  /** Create items whose target file already exists and would be skipped. */
  skippedItems: BatchPlanItem[];
  /** Items that only need the editor / diff opened. */
  openItems: BatchPlanItem[];
  totalMinutes: number;
  shallow: boolean;
}

export interface PlanBatchInput {
  locale: string;
  selection: readonly SelectedArticle[];
  repo: RepoInfo;
  branchTemplate: string;
  /**
   * Branch name typed by the user in the input box. When non-empty it is used
   * verbatim (no placeholder substitution) and overrides branchTemplate.
   */
  branchName?: string;
  now?: Date;
}

export async function planBatch(input: PlanBatchInput): Promise<BatchPlan> {
  const { locale, selection, repo } = input;
  const items: BatchPlanItem[] = selection.map((s) => {
    const medium = mediumFor(s.section);
    return {
      key: s.key,
      articlePath: s.articlePath,
      section: s.section,
      medium,
      sourceGitPath: s.sourceGitPath,
      targetGitPath: s.targetGitPath,
      targetExists: medium === 'create' && existsSync(join(repo.root, s.targetGitPath)),
    };
  });

  const customName = input.branchName?.trim() ?? '';
  let branch: string;
  if (customName.length > 0) {
    if (!isValidBranchName(customName)) throw new BatchError('BAD_BRANCH_NAME');
    branch = customName;
  } else {
    branch = renderBranchName(input.branchTemplate, locale, input.now ?? new Date(), selection.length);
  }
  const baseRef = repo.batchRef;
  const baseFull = (await tryGit(repo.root, ['rev-parse', '--verify', `${baseRef}^{commit}`]))?.trim();
  if (!baseFull) throw new BatchError('BAD_BASE', `Cannot resolve base ref: ${baseRef}`);

  return {
    locale,
    branch,
    baseRef,
    baseCommit: baseFull,
    baseShort: baseFull.slice(0, 7),
    createItems: items.filter((i) => i.medium === 'create' && !i.targetExists),
    skippedItems: items.filter((i) => i.medium === 'create' && i.targetExists),
    openItems: items.filter((i) => i.medium === 'open'),
    totalMinutes: selection.reduce((sum, s) => sum + (s.minutes ?? 0), 0),
    shallow: repo.isShallow,
  };
}

export interface BatchState {
  locale: string;
  branch: string;
  baseRef: string;
  baseCommit: string;
  baseShort: string;
  previousBranch: string;
  createdAt: number;
  created: { key: string; articlePath: string; targetGitPath: string; writtenHash: string }[];
  skipped: { key: string; articlePath: string; targetGitPath: string }[];
  open: { key: string; articlePath: string; section: SectionId; targetGitPath: string; sourceGitPath: string }[];
}

export async function branchExists(repoRoot: string, branch: string): Promise<boolean> {
  const out = await tryGit(repoRoot, ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`]);
  return out !== null;
}

export interface ExecuteBatchOptions {
  /** Skip safety checks (used by tests only). */
  skipChecks?: boolean;
}

/**
 * Creates the translation branch, copies EN files to new translation files
 * (`wx` flag: never overwrites), and rolls back on failure.
 * Never commits or pushes.
 */
export async function executeBatch(plan: BatchPlan, repo: RepoInfo, options: ExecuteBatchOptions = {}): Promise<BatchState> {
  if (!options.skipChecks) {
    if (repo.dirty) throw new BatchError('DIRTY');
    if (repo.detached || !repo.currentBranch) throw new BatchError('DETACHED');
    if (await branchExists(repo.root, plan.branch)) throw new BatchError('BRANCH_EXISTS');
  }
  const previousBranch = repo.currentBranch ?? (await git(repo.root, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim();

  await git(repo.root, ['switch', '-c', plan.branch, plan.baseRef], { timeoutMs: 120_000 });

  const created: BatchState['created'] = [];
  const skipped: BatchState['skipped'] = plan.skippedItems.map((i) => ({ key: i.key, articlePath: i.articlePath, targetGitPath: i.targetGitPath }));

  try {
    for (const item of plan.createItems) {
      const sourceAbs = join(repo.root, item.sourceGitPath);
      const targetAbs = join(repo.root, item.targetGitPath);
      const raw = await readFile(sourceAbs, 'utf8');
      const content = contentForCopy(raw, item.targetGitPath);
      await mkdir(dirname(targetAbs), { recursive: true });
      try {
        await writeFile(targetAbs, content, { encoding: 'utf8', flag: 'wx' });
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'EEXIST') {
          skipped.push({ key: item.key, articlePath: item.articlePath, targetGitPath: item.targetGitPath });
          continue;
        }
        throw err;
      }
      created.push({ key: item.key, articlePath: item.articlePath, targetGitPath: item.targetGitPath, writtenHash: hashContent(content) });
    }
  } catch (err) {
    // Roll back everything this call created and return to the previous branch.
    for (const c of created) {
      await rm(join(repo.root, c.targetGitPath), { force: true }).catch(() => undefined);
    }
    await tryGit(repo.root, ['switch', previousBranch], { timeoutMs: 120_000 });
    await tryGit(repo.root, ['branch', '-D', plan.branch]);
    throw new BatchError('COPY_FAILED', err instanceof Error ? err.message : String(err));
  }

  return {
    locale: plan.locale,
    branch: plan.branch,
    baseRef: plan.baseRef,
    baseCommit: plan.baseCommit,
    baseShort: plan.baseShort,
    previousBranch,
    createdAt: Date.now(),
    created,
    skipped,
    open: plan.openItems.map((i) => ({
      key: i.key,
      articlePath: i.articlePath,
      section: i.section,
      targetGitPath: i.targetGitPath,
      sourceGitPath: i.sourceGitPath,
    })),
  };
}

export class CancelBatchError extends Error {
  constructor(
    readonly code: 'NOT_ON_BRANCH' | 'HAS_COMMITS' | 'MODIFIED_FILES' | 'DIRTY',
    readonly paths: string[] = [],
  ) {
    super(code);
    this.name = 'CancelBatchError';
  }
}

/** Undoes a batch that has not been committed to yet. Refuses when the user already edited files. */
export async function cancelBatch(repo: RepoInfo, batch: BatchState): Promise<void> {
  const head = (await tryGit(repo.root, ['rev-parse', '--abbrev-ref', 'HEAD']))?.trim();
  if (head !== batch.branch) throw new CancelBatchError('NOT_ON_BRANCH');

  const countOut = await tryGit(repo.root, ['rev-list', '--count', `${batch.baseCommit}..HEAD`]);
  const count = Number((countOut ?? '1').trim());
  if (!Number.isFinite(count) || count !== 0) throw new CancelBatchError('HAS_COMMITS');

  const modified: string[] = [];
  for (const c of batch.created) {
    try {
      const content = await readFile(join(repo.root, c.targetGitPath), 'utf8');
      if (hashContent(content) !== c.writtenHash) modified.push(c.targetGitPath);
    } catch {
      // already removed – nothing to protect
    }
  }
  if (modified.length > 0) throw new CancelBatchError('MODIFIED_FILES', modified);

  // Refuse when there are changes other than the files this batch created.
  const allowed = new Set(batch.created.map((c) => c.targetGitPath));
  const statusOut = (await tryGit(repo.root, ['status', '--porcelain'])) ?? '';
  const others = statusOut
    .split(/\r?\n/)
    .filter((l) => l.trim().length > 0)
    .map((l) => l.slice(3).trim().replace(/^"(.*)"$/, '$1'))
    .filter((p) => !allowed.has(p));
  if (others.length > 0) throw new CancelBatchError('DIRTY', others);

  await git(repo.root, ['switch', batch.previousBranch], { timeoutMs: 120_000 });
  for (const c of batch.created) {
    await rm(join(repo.root, c.targetGitPath), { force: true });
  }
  await git(repo.root, ['branch', '-D', batch.branch]);
}

/** Pushes the batch branch to `origin` and returns the GitHub compare URL for opening a PR. */
export async function pushAndOpenPr(repo: RepoInfo, batch: BatchState): Promise<string> {
  const head = (await tryGit(repo.root, ['rev-parse', '--abbrev-ref', 'HEAD']))?.trim();
  if (head !== batch.branch) throw new BatchError('NOT_ON_BRANCH');
  const originUrl = (await tryGit(repo.root, ['remote', 'get-url', 'origin']))?.trim();
  if (!originUrl) throw new BatchError('NO_ORIGIN');

  await git(repo.root, ['push', '-u', 'origin', batch.branch], { timeoutMs: 300_000 });
  const parsed = parseGitHubRemote(originUrl);
  if (!parsed) throw new BatchError('NO_GITHUB');
  return `${parsed.webUrl}/compare/master...${batch.branch}?expand=1`;
}

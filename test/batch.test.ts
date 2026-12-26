import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { contentForCopy, executeBatch, CancelBatchError, cancelBatch, BatchError, isValidBranchName, mediumFor, planBatch, pushAndOpenPr, renderBranchName, type SelectedArticle } from '../src/git/batch';
import { git, tryGit } from '../src/git/cli';
import { computeEnDiffStats } from '../src/git/diff';
import { inspectRepo, parseGitHubRemote, type RepoInfo } from '../src/git/repo';

const EN_FOO = [
  '---',
  'outdated: true',
  'outdated_translation: true',
  'outdated_since: 0123456789abcdef0123456789abcdef01234567',
  'tags:',
  '  - foo',
  '---',
  '# Foo',
  '',
  'Foo body.',
  '',
].join('\n');

const EN_BAR = [
  '---',
  'stub: true',
  'tags:',
  '  - bar',
  '---',
  '# Bar',
  '',
].join('\n');

function sel(articlePath: string, section: SelectedArticle['section'], minutes?: number): SelectedArticle {
  return {
    key: `zh|${section}|${articlePath}`,
    locale: 'zh',
    articlePath,
    section,
    kind: section === 'outdated' ? 'update' : 'translate',
    targetGitPath: `wiki/${articlePath}/zh.md`,
    sourceGitPath: `wiki/${articlePath}/en.md`,
    minutes,
    medium: mediumFor(section),
  };
}

describe('renderBranchName / contentForCopy', () => {
  it('renders template placeholders', () => {
    const d = new Date(2026, 11, 5);
    expect(renderBranchName('translate/{locale}-{date}-{count}', 'zh', d, 3)).toBe('translate/zh-20261205-3');
  });

  it('rejects invalid branch names', () => {
    expect(() => renderBranchName('bad name/{locale}', 'zh', new Date(), 1)).toThrow(BatchError);
    expect(() => renderBranchName('   ', 'zh', new Date(), 1)).toThrow(BatchError);
    expect(() => renderBranchName('a..b/{locale}', 'zh', new Date(), 1)).toThrow(BatchError);
    expect(isValidBranchName('translate/zh-custom')).toBe(true);
    expect(isValidBranchName('')).toBe(false);
    expect(isValidBranchName('-leading-dash')).toBe(false);
    expect(isValidBranchName('trailing.')).toBe(false);
    expect(isValidBranchName('has space')).toBe(false);
  });

  it('strips outdated keys from markdown copies and keeps other front matter', () => {
    const out = contentForCopy(EN_FOO, 'wiki/Foo/zh.md');
    expect(out).not.toMatch(/^outdated/m);
    expect(out).toMatch(/^tags:/m);
    expect(out).toMatch(/# Foo/);
    expect(contentForCopy('a: 1\n', 'meta/group-info/zh.yaml')).toBe('a: 1\n');
  });
});

describe('batch workflow against a real git repository', () => {
  let root: string;
  let repo: RepoInfo;
  let diffBaseSha: string;

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'osu-wiki-helper-batch-'));
    await writeFile(join(root, 'README.md'), '# fixture\n');
    await git(root, ['init', '-b', 'master']);
    await git(root, ['config', 'user.email', 'test@example.com']);
    await git(root, ['config', 'user.name', 'Test']);
    await git(root, ['add', '.']);
    await git(root, ['commit', '-m', 'init']);

  });

  afterAll(async () => {
    await rm(root, { recursive: true, force: true }).catch(() => undefined);
  });

  it('sets up commits', async () => {
    const { mkdir } = await import('node:fs/promises');
    await mkdir(join(root, 'wiki', 'Foo'), { recursive: true });
    await mkdir(join(root, 'wiki', 'Bar'), { recursive: true });
    await mkdir(join(root, 'wiki', 'Existing'), { recursive: true });
    await mkdir(join(root, 'meta', 'group-info'), { recursive: true });
    await writeFile(join(root, 'wiki', 'Foo', 'en.md'), EN_FOO);
    await writeFile(join(root, 'wiki', 'Bar', 'en.md'), EN_BAR);
    await writeFile(join(root, 'wiki', 'Existing', 'zh.md'), 'existing translation\n');
    await writeFile(join(root, 'meta', 'group-info', 'en.yaml'), 'outdated_translation: false\n');
    await git(root, ['add', '-A']);
    await git(root, ['commit', '-m', 'wiki files']);
    // second commit: +1 line in Foo/en.md (this is the outdated_since commit)
    await writeFile(join(root, 'wiki', 'Foo', 'en.md'), EN_FOO + 'New paragraph for the diff.\n');
    await git(root, ['add', '-A']);
    await git(root, ['commit', '-m', 'update Foo']);
    diffBaseSha = (await git(root, ['rev-parse', 'HEAD'])).trim();

    // third commit: one more line, so master is ahead of the outdated translation
    await writeFile(join(root, 'wiki', 'Foo', 'en.md'), EN_FOO + 'New paragraph for the diff.\nSecond upstream change.\n');
    await git(root, ['add', '-A']);
    await git(root, ['commit', '-m', 'update Foo again']);
    repo = await inspectRepo(root);
    expect(repo.currentBranch).toBe('master');
    expect(repo.dirty).toBe(false);
    expect(repo.diffRef).toBe('master');
    expect(repo.batchRef).toBe('master');
  });

  it('computes EN diff stats (mirrors upstream enDiff)', async () => {
    const stat = await computeEnDiffStats(root, 'master', diffBaseSha, 'wiki/Foo/en.md');
    expect(stat).not.toBeNull();
    expect(stat!.addedLines).toBe(2); // both upstream commits are after outdated_since^
    expect(stat!.removedLines).toBe(0);
    expect(stat!.addedWords).toBeGreaterThan(0);
  });

  it('plans create / skip / open items', async () => {
    const plan = await planBatch({
      locale: 'zh',
      selection: [sel('Foo', 'outdated', 30), sel('Bar', 'stub', 12), sel('Existing', 'missing')],
      repo,
      branchTemplate: 'translate/{locale}-{date}-{count}',
      now: new Date(2026, 11, 26),
    });
    expect(plan.branch).toBe('translate/zh-20261226-3');
    expect(plan.baseCommit).toHaveLength(40);
    expect(plan.createItems.map((i) => i.articlePath)).toEqual(['Bar']);
    expect(plan.skippedItems.map((i) => i.articlePath)).toEqual(['Existing']);
    expect(plan.openItems.map((i) => i.articlePath)).toEqual(['Foo']);
    expect(plan.totalMinutes).toBe(42);
    expect(plan.shallow).toBe(false);
  });

  it('uses a typed branch name verbatim, and falls back to the template when blank', async () => {
    const selection = [sel('Foo', 'outdated', 30)];
    const templated = await planBatch({ locale: 'zh', selection, repo, branchTemplate: 'translate/{locale}-{date}-{count}', now: new Date(2026, 11, 26) });

    const custom = await planBatch({ locale: 'zh', selection, repo, branchTemplate: 'translate/{locale}-{date}-{count}', branchName: '  my/feature-branch  ' });
    expect(custom.branch).toBe('my/feature-branch'); // no template expansion, whitespace trimmed

    const blank = await planBatch({ locale: 'zh', selection, repo, branchTemplate: 'translate/{locale}-{date}-{count}', branchName: '   ', now: new Date(2026, 11, 26) });
    expect(blank.branch).toBe(templated.branch);
    expect(blank.branch).toBe('translate/zh-20261226-1');

    await expect(
      planBatch({ locale: 'zh', selection, repo, branchTemplate: 'translate/{locale}-{date}-{count}', branchName: 'bad name' }),
    ).rejects.toMatchObject({ code: 'BAD_BRANCH_NAME' });
  });

  it('executes a batch: new branch, copied file without outdated keys, never overwrites', async () => {
    const selection = [sel('Foo', 'outdated', 30), sel('Bar', 'stub', 12), sel('Existing', 'missing')];
    const plan = await planBatch({ locale: 'zh', selection, repo, branchTemplate: 'translate/{locale}-{count}', now: new Date(2026, 11, 26) });
    const state = await executeBatch(plan, repo);

    expect((await git(root, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim()).toBe(plan.branch);
    expect(state.previousBranch).toBe('master');
    expect(state.created.map((c) => c.targetGitPath)).toEqual(['wiki/Bar/zh.md']);
    expect(state.skipped.map((s) => s.articlePath)).toEqual(['Existing']);
    expect(state.open.map((o) => o.articlePath)).toEqual(['Foo']);

    const copied = await readFile(join(root, 'wiki', 'Bar', 'zh.md'), 'utf8');
    expect(copied).toMatch(/^stub: true$/m); // stub is kept: the translation is a stub as well
    expect(copied).toMatch(/# Bar/);
    expect(copied).not.toMatch(/^outdated/m);
    // Source file is untouched
    expect(await readFile(join(root, 'wiki', 'Bar', 'en.md'), 'utf8')).toBe(EN_BAR);
    // Existing translation wasn't overwritten
    expect(await readFile(join(root, 'wiki', 'Existing', 'zh.md'), 'utf8')).toBe('existing translation\n');

    // Re-executing on a dirty tree is refused
    const dirtyRepo = await inspectRepo(root);
    expect(dirtyRepo.dirty).toBe(true);
    await expect(executeBatch(plan, dirtyRepo)).rejects.toMatchObject({ code: 'DIRTY' });

    // Same branch name is refused
    await expect(executeBatch(plan, { ...dirtyRepo, dirty: false })).rejects.toMatchObject({ code: 'BRANCH_EXISTS' });

    // Cancel restores master and deletes the created file and branch
    await cancelBatch({ ...repo, dirty: true }, state);
    expect((await git(root, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim()).toBe('master');
    expect(await tryGit(root, ['rev-parse', '--verify', '--quiet', `refs/heads/${plan.branch}`])).toBeNull();
    expect(await tryGit(root, ['cat-file', '-e', 'HEAD:wiki/Bar/zh.md'])).toBeNull();
    try {
      await readFile(join(root, 'wiki', 'Bar', 'zh.md'), 'utf8');
      throw new Error('file should have been removed');
    } catch (err) {
      expect((err as NodeJS.ErrnoException).code).toBe('ENOENT');
    }
  });

  it('protects user edits when cancelling', async () => {
    const plan = await planBatch({ locale: 'zh', selection: [sel('Bar', 'stub')], repo, branchTemplate: 'b/{locale}' });
    const state = await executeBatch(plan, repo);

    await writeFile(join(root, 'wiki', 'Bar', 'zh.md'), 'my translation in progress\n');
    await expect(cancelBatch(repo, state)).rejects.toBeInstanceOf(CancelBatchError);
    await expect(cancelBatch(repo, state)).rejects.toMatchObject({ code: 'MODIFIED_FILES', paths: ['wiki/Bar/zh.md'] });

    // Restore original copy, then add an unrelated change
    await writeFile(join(root, 'wiki', 'Bar', 'zh.md'), contentForCopy(EN_BAR, 'wiki/Bar/zh.md'));
    await writeFile(join(root, 'notes.txt'), 'unrelated\n');
    await expect(cancelBatch(repo, state)).rejects.toMatchObject({ code: 'DIRTY', paths: ['notes.txt'] });
    await rm(join(root, 'notes.txt'));

    await cancelBatch(repo, state);
    expect((await git(root, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim()).toBe('master');
  });

  it('refuses to cancel once commits exist on the branch', async () => {
    const plan = await planBatch({ locale: 'zh', selection: [sel('Bar', 'stub')], repo, branchTemplate: 'c/{locale}' });
    const state = await executeBatch(plan, repo);
    await git(root, ['add', 'wiki/Bar/zh.md']);
    await git(root, ['commit', '-m', 'translate Bar']);
    await expect(cancelBatch(repo, state)).rejects.toMatchObject({ code: 'HAS_COMMITS' });

    // Clean up manually for subsequent tests
    await git(root, ['switch', 'master']);
    await git(root, ['branch', '-D', plan.branch]);
  });

  it('pushes and builds the compare URL only for GitHub remotes', async () => {
    expect(parseGitHubRemote('git@github.com:ppy/osu-wiki.git')).toEqual({ owner: 'ppy', repo: 'osu-wiki', webUrl: 'https://github.com/ppy/osu-wiki' });
    expect(parseGitHubRemote('https://github.com/ppy/osu-wiki')).toEqual({ owner: 'ppy', repo: 'osu-wiki', webUrl: 'https://github.com/ppy/osu-wiki' });
    expect(parseGitHubRemote('https://example.com/x/y.git')).toBeNull();

    // Without origin
    const plan = await planBatch({ locale: 'zh', selection: [sel('Bar', 'stub')], repo, branchTemplate: 'p/{locale}' });
    const state = await executeBatch(plan, repo);
    await expect(pushAndOpenPr(repo, state)).rejects.toMatchObject({ code: 'NO_ORIGIN' });

    // With a local bare remote: push succeeds but it is not a GitHub repo
    const bare = await mkdtemp(join(tmpdir(), 'osu-wiki-helper-bare-'));
    try {
      await git(bare, ['init', '--bare']);
      await git(root, ['remote', 'add', 'origin', bare]);
      await expect(pushAndOpenPr(repo, state)).rejects.toMatchObject({ code: 'NO_GITHUB' });
      const refs = await git(bare, ['for-each-ref', '--format=%(refname:short)', 'refs/heads']);
      expect(refs.trim()).toBe(plan.branch);
    } finally {
      await git(root, ['remote', 'remove', 'origin']).catch(() => undefined);
      await git(root, ['switch', 'master']).catch(() => undefined);
      await git(root, ['branch', '-D', plan.branch]).catch(() => undefined);
      await rm(bare, { recursive: true, force: true }).catch(() => undefined);
    }
  });
});

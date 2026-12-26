import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { git } from '../src/git/cli';
import { loadLocalReport } from '../src/sources/local';
import { allArticles, type StatusReport } from '../src/model/types';

function fm(lines: string[], body = '# Body\n'): string {
  return ['---', ...lines, '---', body].join('\n');
}

describe('local repository source (upstream osu-wiki-status semantics)', () => {
  let root: string;
  let updatedSha: string;
  let report: StatusReport;

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'osu-wiki-helper-local-'));
    await git(root, ['init', '-b', 'master']);
    await git(root, ['config', 'user.email', 'test@example.com']);
    await git(root, ['config', 'user.name', 'Test']);
    await writeFile(join(root, 'README.md'), '# fixture\n');
    await git(root, ['add', '.']);
    await git(root, ['commit', '-m', 'init']);

    const files: Record<string, string> = {
      'wiki/Foo/en.md': fm(['outdated_translation: true', 'tags:', '  - foo'], '# Foo\n\nOld text.\n'),
      'wiki/Bar/en.md': fm(['stub: true'], '# Bar\n'),
      'wiki/Legal/sctl/en.md': '# Staff control\n',
      'wiki/Out/en.md': fm(['outdated: true'], '# Outdated in EN\n'),
      'wiki/Clean/en.md': '# Clean\n',
      'wiki/Clean/zh.md': fm(['needs_cleanup: true'], '# 清理\n'),
      'wiki/Rev/en.md': '# Review me\n',
      'wiki/Rev/zh.md': fm(['no_native_review: true'], '# 待审核\n'),
      'meta/group-info/en.yaml': 'outdated_translation: false\n',
      'meta/group-info/zh.yaml': 'outdated_translation: true\n',
    };
    for (const [rel, content] of Object.entries(files)) {
      await mkdir(dirname(join(root, rel)), { recursive: true });
      await writeFile(join(root, rel), content);
    }
    await git(root, ['add', '-A']);
    await git(root, ['commit', '-m', 'add wiki fixture']);

    // EN file changed upstream
    await writeFile(join(root, 'wiki/Foo/en.md'), fm(['outdated_translation: true', 'tags:', '  - foo'], '# Foo\n\nOld text.\n\nNew upstream line.\n'));
    await git(root, ['add', '-A']);
    await git(root, ['commit', '-m', 'update Foo']);
    updatedSha = (await git(root, ['rev-parse', 'HEAD'])).trim();

    // Translation marked outdated since that EN commit (upstream diffs from outdated_since^)
    await mkdir(dirname(join(root, 'wiki/Foo/zh.md')), { recursive: true });
    await writeFile(join(root, 'wiki/Foo/zh.md'), fm(['outdated_translation: true', `outdated_since: ${updatedSha}`], '# Foo\n\n旧文本。\n'));
    await git(root, ['add', '-A']);
    await git(root, ['commit', '-m', 'mark zh outdated']);

    const result = await loadLocalReport({
      repoRoot: root,
      locale: 'zh',
      diffRef: 'master',
      statusUrl: 'https://osu.wiki/status',
      concurrency: 2,
    });
    await result.statsDone;
    report = result.report;
  });

  afterAll(async () => {
    await rm(root, { recursive: true, force: true }).catch(() => undefined);
  });

  it('orders sections like the upstream page and omits empty ones', () => {
    expect(report.locale).toBe('zh');
    expect(report.source).toBe('local');
    expect(report.repoRoot).toBe(root);
    expect(report.sections.map((s) => s.id)).toEqual([
      'metaOutdated',
      'outdated',
      'stub',
      'cleanup',
      'review',
      'missingInEn',
    ]);
  });

  it('computes outdated translation dates and background EN diff stats', () => {
    const foo = report.sections.find((s) => s.id === 'outdated')!.articles[0];
    expect(foo.articlePath).toBe('Foo');
    expect(foo.key).toBe('zh|outdated|Foo');
    expect(foo.targetGitPath).toBe('wiki/Foo/zh.md');
    expect(foo.sourceGitPath).toBe('wiki/Foo/en.md');
    expect(foo.outdatedSha).toBe(updatedSha);
    expect(foo.outdatedSince).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(foo.diffUrl).toBe(`https://osu.wiki/status/diff/${updatedSha}/wiki/Foo/en.md`);
    expect(foo.statsPending).toBe(false);
    expect(foo.workloadInput.hasDiff).toBe(true);
    expect(foo.workloadInput.addedLines).toBe(2); // blank line + new sentence
    expect(foo.estimate).not.toBeNull();
    expect(foo.estimate!.approximate).toBe(false);
  });

  it('classifies stub, cleanup, review and missing-in-EN articles', () => {
    const stub = report.sections.find((s) => s.id === 'stub')!.articles[0];
    expect(stub.articlePath).toBe('Bar');
    expect(stub.targetGitPath).toBe('wiki/Bar/zh.md');
    expect(stub.kind).toBe('translate');
    expect(stub.lines).toBe(4);
    expect(stub.estimate!.approximate).toBe(false); // local clone knows exact EN word count

    const cleanup = report.sections.find((s) => s.id === 'cleanup')!.articles[0];
    expect(cleanup.articlePath).toBe('Clean');
    expect(cleanup.kind).toBe('cleanup');
    expect(cleanup.estimate!.approximate).toBe(false);

    const review = report.sections.find((s) => s.id === 'review')!.articles[0];
    expect(review.articlePath).toBe('Rev');
    expect(review.kind).toBe('review');

    const missingInEn = report.sections.find((s) => s.id === 'missingInEn')!.articles[0];
    expect(missingInEn.articlePath).toBe('Out');
    expect(missingInEn.kind).toBe('translate');
  });

  it('applies the missing-article exclusion rules (legal/sctl)', () => {
    expect(allArticles(report).some((a) => a.articlePath === 'Legal/sctl')).toBe(false);
  });

  it('handles meta/group-info translations', () => {
    const meta = report.sections.find((s) => s.id === 'metaOutdated')!.articles[0];
    expect(meta.articlePath).toBe('meta/group-info');
    expect(meta.kind).toBe('meta');
    expect(meta.targetGitPath).toBe('meta/group-info/zh.yaml');
    expect(meta.sourceGitPath).toBe('meta/group-info/en.yaml');
    expect(meta.estimate).not.toBeNull();
  });
});

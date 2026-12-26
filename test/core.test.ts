import { describe, expect, it } from 'vitest';
import { isExcludedFromTranslation } from '../src/core/exclusion';
import { formatMinutes, formatStatusDate, ageInDays } from '../src/core/format';
import { flag, removeFrontMatterKeys, splitFrontMatter } from '../src/core/frontmatter';
import { countLines, countWords, parseUnifiedDiffWords } from '../src/core/metrics';
import { parseSort, sortArticles } from '../src/core/sort';
import { estimateWorkload, formatEstimateInline, formatWorkTime, formatWorkloadSize, sizeLabelFor } from '../src/core/workload';
import type { Article } from '../src/model/types';

describe('workload model', () => {
  it('buckets equivalent lines like upstream size labels', () => {
    expect(sizeLabelFor(0)).toBe('XS');
    expect(sizeLabelFor(9)).toBe('XS');
    expect(sizeLabelFor(10)).toBe('S');
    expect(sizeLabelFor(29)).toBe('S');
    expect(sizeLabelFor(30)).toBe('M');
    expect(sizeLabelFor(99)).toBe('M');
    expect(sizeLabelFor(100)).toBe('L');
    expect(sizeLabelFor(499)).toBe('L');
    expect(sizeLabelFor(500)).toBe('XL');
    expect(sizeLabelFor(999)).toBe('XL');
    expect(sizeLabelFor(1000)).toBe('XXL');
  });

  it('estimates a full translation from source words', () => {
    const est = estimateWorkload({ kind: 'translate', lines: 100, sourceWords: 460 });
    expect(est).not.toBeNull();
    expect(est!.minutes).toBe(65); // 5 + 460 * 60/460
    expect(est!.sizeLabel).toBe('L');
    expect(est!.equivalentLines).toBe(100);
    expect(est!.approximate).toBe(false);
  });

  it('estimates a translation from lines only and marks it approximate', () => {
    const est = estimateWorkload({ kind: 'translate', lines: 10 });
    expect(est!.approximate).toBe(true);
    expect(est!.minutes).toBe(17); // 5 + 90 words * 60/460 = 16.7 -> 17
    expect(est!.sizeLabel).toBe('S');
    expect(estimateWorkload({ kind: 'translate' }, { translationWordsPerHour: 460, reviewWordsPerHour: 240, updateMinutesPerWord: 0.12, cleanupMinutesPerLine: 0.6 })).toBeNull();
  });

  it('estimates outdated updates from EN diff stats', () => {
    const est = estimateWorkload({ kind: 'update', hasDiff: true, addedLines: 4, removedLines: 2, addedWords: 50, removedWords: 20 })!;
    expect(est.minutes).toBe(10); // 3 + (50 + 10) * 0.12 = 10.2
    expect(est.equivalentLines).toBe(5); // 4 + 0.5 * 2
    expect(est.sizeLabel).toBe('XS');
    expect(est.approximate).toBe(false);
  });

  it('falls back to target words when diff stats are unavailable', () => {
    const est = estimateWorkload({ kind: 'update', targetWords: 400 })!;
    expect(est.approximate).toBe(true);
    expect(est.minutes).toBe(29); // 3 + 400 * 60/460 * 0.5
    expect(est.equivalentLines).toBe(32);
    expect(est.sizeLabel).toBe('M');
  });

  it('handles cleanup, review and meta kinds', () => {
    const cleanup = estimateWorkload({ kind: 'cleanup', lines: 50 })!;
    expect(cleanup.minutes).toBe(33);
    expect(cleanup.equivalentLines).toBe(25);
    expect(cleanup.approximate).toBe(false);

    const review = estimateWorkload({ kind: 'review', targetWords: 240, lines: 30 })!;
    expect(review.minutes).toBe(62); // 2 + 240 * 60/240
    expect(review.equivalentLines).toBe(6);
    expect(review.approximate).toBe(false);

    const meta = estimateWorkload({ kind: 'meta', lines: 40 })!;
    expect(meta.minutes).toBe(17);
    expect(meta.sizeLabel).toBe('M');
  });

  it('formats an inline estimate', () => {
    const est = estimateWorkload({ kind: 'translate', lines: 100, sourceWords: 460 });
    expect(formatEstimateInline(est)).toBe('~1.1h · size/L');
    expect(formatEstimateInline(est, true)).toBe('~1.1h · size/L…');
    expect(formatEstimateInline(null)).toBe('');
    expect(formatWorkTime(est)).toBe('~1.1h');
    expect(formatWorkloadSize(est)).toBe('size/L');
    expect(formatWorkTime(null)).toBe('');
    expect(formatWorkloadSize(null)).toBe('');
  });
});

describe('metrics', () => {
  it('counts newlines like upstream', () => {
    expect(countLines('a\nb\n')).toBe(2);
    expect(countLines('abc')).toBe(0);
    expect(countLines('a\r\nb\r\n')).toBe(2);
  });

  it('counts CJK characters and latin tokens', () => {
    expect(countWords('中文测试')).toBe(4);
    expect(countWords('hello world 123')).toBe(3);
    expect(countWords('使用 API 调用 getValue 方法')).toBe(8);
  });

  it('ignores front matter, images, URLs and markup', () => {
    expect(countWords('---\ntitle: Hello World\n---\nBody text')).toBe(2);
    expect(countWords('![alt text](img.png) [link text](https://example.com/a b) https://example.com/x')).toBe(2);
    expect(countWords('# Heading\n- one\n- two')).toBe(3);
  });

  it('parses changed lines and words from a unified diff', () => {
    const patch = [
      'diff --git a/wiki/X/en.md b/wiki/X/en.md',
      'index 1111111..2222222 100644',
      '--- a/wiki/X/en.md',
      '+++ b/wiki/X/en.md',
      '@@ -1,2 +1,3 @@',
      ' # Title',
      '+Added one two three',
      '-Removed old line here',
      '+Added again',
      '',
    ].join('\n');
    const stat = parseUnifiedDiffWords(patch);
    expect(stat).toEqual({ addedLines: 2, removedLines: 1, addedWords: 6, removedWords: 4 });
  });
});

describe('front matter', () => {
  const doc = ['---', 'outdated_translation: true', 'outdated_since: abc123', 'tags:', '  - a', '---', '# Body', ''].join('\n');

  it('splits and parses YAML front matter', () => {
    const { data, body } = splitFrontMatter(doc);
    expect(flag(data, 'outdated_translation')).toBe(true);
    expect(flag(data, 'outdated')).toBe(false);
    expect(data.tags).toEqual(['a']);
    expect(body.startsWith('# Body')).toBe(true);
  });

  it('handles documents without front matter', () => {
    const { data, body } = splitFrontMatter('# Hello\n\ntext');
    expect(data).toEqual({});
    expect(body).toBe('# Hello\n\ntext');
  });

  it('removes selected keys but keeps everything else verbatim', () => {
    const content = [
      '---',
      'outdated: true',
      'outdated_translation: true',
      'outdated_since: abc',
      'tags:',
      '  - a',
      'notes: |',
      '  outdated: keep me',
      '---',
      '# Body',
      '',
    ].join('\n');
    const out = removeFrontMatterKeys(content, ['outdated', 'outdated_translation', 'outdated_since']);
    expect(out).toBe(['---', 'tags:', '  - a', 'notes: |', '  outdated: keep me', '---', '# Body', ''].join('\n'));
  });

  it('removes nested continuation lines of removed keys', () => {
    const content = ['---', 'outdated_since:', '  nested: 1', 'tags:', '  - a', '---', 'Body', ''].join('\n');
    const out = removeFrontMatterKeys(content, ['outdated_since']);
    expect(out).toBe(['---', 'tags:', '  - a', '---', 'Body', ''].join('\n'));
  });

  it('returns content unchanged when there is no front matter', () => {
    expect(removeFrontMatterKeys('# Body', ['outdated'])).toBe('# Body');
  });
});

describe('missing-article exclusion rules', () => {
  it.each([
    ['Legal/SCTL', true],
    ['Legal/Privacy', false],
    ['News_styling_criteria', true],
    ['News_styling_criteria/Formatting', false], // upstream only excludes the exact article path
    ['Staff_log', true],
    ['Staff_log/2019', true],
    ['Contests/Contest_points', false],
    ['Contests/Official_support', false],
    ['Contests/Other', true],
    ['Contests/Other/Sub', true],
    ['Tournaments/Official_support', false],
    ['Tournaments/Common_seeding_methods', false],
    ['Tournaments/Badge-weighted_seeding', false],
    ['Tournaments/Countries_that_participated_in_osu!_tournaments', false],
    ['Tournaments/CWC/2015', true],
    ['Tournaments/CWC', true],
    ['Beatmap/Title_text', false],
  ])('%s -> excluded=%s', (path, expected) => {
    expect(isExcludedFromTranslation(path)).toBe(expected);
  });
});

describe('dates and durations', () => {
  const now = new Date('2026-12-26T10:00:00Z');

  it('computes the age in days', () => {
    expect(ageInDays('2026-12-26', now)).toBe(0);
    expect(ageInDays('2026-12-23', now)).toBe(3);
    expect(ageInDays('not-a-date', now)).toBeNull();
  });

  it('formats absolute and relative dates', () => {
    expect(formatStatusDate('2026-12-23', 'absolute', 'zh-CN', now)).toBe('2026-12-23');
    expect(formatStatusDate('2026-12-23', 'relative', 'en', now)).toBe('3 days ago');
    expect(formatStatusDate('2026-12-23', 'relative', 'zh-CN', now)).toMatch(/3\s*天前/);
    expect(formatStatusDate('2026-12-26', 'relative', 'en', now)).toMatch(/today/i);
    expect(formatStatusDate('2025-12-01', 'relative', 'en', now)).toMatch(/last year/i);
  });

  it('formats minutes compactly', () => {
    expect(formatMinutes(1)).toBe('1m');
    expect(formatMinutes(45)).toBe('45m');
    expect(formatMinutes(59)).toBe('59m');
    expect(formatMinutes(60)).toBe('1h');
    expect(formatMinutes(65)).toBe('1.1h');
    expect(formatMinutes(600)).toBe('10h');
    expect(formatMinutes(720)).toBe('12h');
  });
});

describe('sorting', () => {
  function art(p: Partial<Article> & { articlePath: string }): Article {
    return {
      key: p.articlePath,
      locale: 'zh',
      section: 'outdated',
      kind: 'update',
      targetGitPath: 't',
      sourceGitPath: 's',
      prs: [],
      estimate: null,
      workloadInput: { kind: 'update' },
      source: 'remote',
      ...p,
    };
  }

  const a = art({ articlePath: 'A/one', outdatedSince: '2026-01-01', estimate: { minutes: 10, sizeLabel: 'S', equivalentLines: 15, approximate: false } });
  const b = art({ articlePath: 'B/two', outdatedSince: '2026-03-01', estimate: { minutes: 60, sizeLabel: 'L', equivalentLines: 200, approximate: false } });
  const c = art({ articlePath: 'C/three' });

  it('sorts by outdated date and keeps items without a date last', () => {
    expect(sortArticles([a, b, c], { sortBy: 'date', order: 'desc' }).map((x) => x.articlePath)).toEqual(['B/two', 'A/one', 'C/three']);
    expect(sortArticles([a, b, c], { sortBy: 'date', order: 'asc' }).map((x) => x.articlePath)).toEqual(['A/one', 'B/two', 'C/three']);
  });

  it('sorts by workload and keeps items without an estimate last', () => {
    expect(sortArticles([a, b, c], { sortBy: 'workload', order: 'desc' }).map((x) => x.articlePath)).toEqual(['B/two', 'A/one', 'C/three']);
    expect(sortArticles([a, b, c], { sortBy: 'workload', order: 'asc' }).map((x) => x.articlePath)).toEqual(['A/one', 'B/two', 'C/three']);
  });

  it('sorts by path in both directions', () => {
    expect(sortArticles([c, a, b], { sortBy: 'path', order: 'asc' }).map((x) => x.articlePath)).toEqual(['A/one', 'B/two', 'C/three']);
    expect(sortArticles([c, a, b], { sortBy: 'path', order: 'desc' }).map((x) => x.articlePath)).toEqual(['C/three', 'B/two', 'A/one']);
  });

  it('normalises sort settings', () => {
    expect(parseSort(undefined, undefined)).toEqual({ sortBy: 'date', order: 'desc' });
    expect(parseSort('path', undefined)).toEqual({ sortBy: 'path', order: 'asc' });
    expect(parseSort('workload', 'asc')).toEqual({ sortBy: 'workload', order: 'asc' });
    expect(parseSort('bogus', 'bogus')).toEqual({ sortBy: 'date', order: 'desc' });
  });
});

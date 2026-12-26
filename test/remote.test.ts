import { describe, expect, it } from 'vitest';
import { DEFAULT_WORKLOAD_CONFIG } from '../src/core/workload';
import { parseStatusHtml, RemoteSourceError, statusPageUrl } from '../src/sources/remote';

const SHA = '9135b3ebf4f6b34bd0501f7f9c7a629c21b0a2e1';

const HTML = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>osu-wiki ZH status</title></head>
<body>
<h1>osu-wiki ZH status last updated Fri, 25 Dec 2026 19:08:43 GMT</h1>
<h2>Outdated translations</h2>
<table>
  <thead><tr><th>Article path</th><th>Outdated since</th><th></th><th></th></tr></thead>
  <tbody>
    <tr>
      <td><a href="https://github.com/ppy/osu-wiki/blob/master/wiki/Beatmap/Title_text/zh.md">Beatmap/Title_text</a></td>
      <td>2026-12-21</td>
      <td><a href="/status/diff/${SHA}/wiki/Beatmap/Title_text/en.md">EN diff</a></td>
      <td><a href="https://github.com/ppy/osu-wiki/pull/12200">PR #12200</a></td>
    </tr>
    <tr>
      <td><a href="https://github.com/ppy/osu-wiki/blob/master/wiki/Help_centre/zh.md">Help_centre</a></td>
      <td>2026-12-18</td>
    </tr>
  </tbody>
</table>
<h2>Missing articles</h2>
<table><tbody>
  <tr>
    <td><a href="https://github.com/ppy/osu-wiki/blob/master/wiki/History_of_osu!/2015/en.md">History_of_osu!/2015</a></td>
    <td>177</td>
    <td><a href="https://github.com/ppy/osu-wiki/pull/99">PR #99</a></td>
  </tr>
  <tr>
    <td><a href="https://github.com/ppy/osu-wiki/blob/master/wiki/Gameplay/Game_modifier/Relax_%28lazer%29/en.md">Gameplay/Game_modifier/Relax_(lazer)</a></td>
    <td>42</td>
  </tr>
</tbody></table>
<h2>Missing meta files</h2>
<table><tbody>
  <tr><td><a href="https://github.com/ppy/osu-wiki/blob/master/meta/group-info/en.yaml">group-info</a></td><td>12</td></tr>
</tbody></table>
<h2>Needs cleanup</h2>
<table><tbody>
  <tr><td><a href="https://github.com/ppy/osu-wiki/blob/master/wiki/Gameplay/Combo_%28score_multiplier%29/zh.md">Gameplay/Combo_(score_multiplier)</a></td><td>99</td></tr>
</tbody></table>
<h2>Something unknown</h2>
<table><tbody><tr><td><a href="https://github.com/ppy/osu-wiki/blob/master/wiki/Foo/zh.md">Foo</a></td></tr></tbody></table>
</body>
</html>`;

function parsed() {
  return parseStatusHtml(HTML, 'zh', {
    statusUrl: 'https://osu.wiki/status',
    workloadConfig: DEFAULT_WORKLOAD_CONFIG,
    fetchedAt: 1000,
  });
}

describe('remote status page parser', () => {
  it('builds the status url', () => {
    expect(statusPageUrl('https://osu.wiki/status/', 'zh')).toBe('https://osu.wiki/status/zh');
  });

  it('keeps sections in canonical order and hides unknown headings', () => {
    const report = parsed();
    expect(report.source).toBe('remote');
    expect(report.fetchedAt).toBe(1000);
    expect(report.lastUpdatedText).toBe('Fri, 25 Dec 2026 19:08:43 GMT');
    expect(report.sections.map((s) => s.id)).toEqual(['metaMissing', 'outdated', 'missing', 'cleanup']);
  });

  it('parses outdated rows with sha, diff link, date and PRs', () => {
    const outdated = parsed().sections.find((s) => s.id === 'outdated')!.articles;
    expect(outdated).toHaveLength(2);

    const first = outdated[0];
    expect(first.key).toBe('zh|outdated|Beatmap/Title_text');
    expect(first.articlePath).toBe('Beatmap/Title_text');
    expect(first.targetGitPath).toBe('wiki/Beatmap/Title_text/zh.md');
    expect(first.sourceGitPath).toBe('wiki/Beatmap/Title_text/en.md');
    expect(first.kind).toBe('update');
    expect(first.outdatedSince).toBe('2026-12-21');
    expect(first.outdatedSha).toBe(SHA);
    expect(first.diffUrl).toBe(`https://osu.wiki/status/diff/${SHA}/wiki/Beatmap/Title_text/en.md`);
    expect(first.prs).toEqual([12200]);
    expect(first.estimate).toBeNull(); // remote page has no line/word data for outdated rows

    const second = outdated[1];
    expect(second.articlePath).toBe('Help_centre');
    expect(second.outdatedSince).toBe('2026-12-18');
    expect(second.outdatedSha).toBeUndefined();
    expect(second.diffUrl).toBeUndefined();
    expect(second.prs).toEqual([]);
  });

  it('parses missing rows with EN line counts and approximate estimates', () => {
    const missing = parsed().sections.find((s) => s.id === 'missing')!.articles;
    expect(missing.map((a) => a.articlePath)).toEqual(['History_of_osu!/2015', 'Gameplay/Game_modifier/Relax_(lazer)']); // document order

    const hist = missing[0];
    expect(hist.key).toBe('zh|missing|History_of_osu!/2015');
    expect(hist.lines).toBe(177);
    expect(hist.prs).toEqual([99]);
    expect(hist.targetGitPath).toBe('wiki/History_of_osu!/2015/zh.md');
    expect(hist.sourceGitPath).toBe('wiki/History_of_osu!/2015/en.md');
    expect(hist.kind).toBe('translate');
    expect(hist.estimate).not.toBeNull();
    expect(hist.estimate!.approximate).toBe(true);
    expect(hist.estimate!.equivalentLines).toBe(177);
    expect(hist.estimate!.sizeLabel).toBe('L');
    expect(hist.workloadInput).toEqual({ kind: 'translate', lines: 177 });

    expect(missing[1].articlePath).toBe('Gameplay/Game_modifier/Relax_(lazer)');
expect(missing[1].lines).toBe(42);
expect(missing[1].estimate!.sizeLabel).toBe('M');
  });

  it('parses meta files', () => {
    const meta = parsed().sections.find((s) => s.id === 'metaMissing')!.articles[0];
    expect(meta.articlePath).toBe('meta/group-info');
    expect(meta.kind).toBe('meta');
    expect(meta.sourceGitPath).toBe('meta/group-info/en.yaml');
    expect(meta.targetGitPath).toBe('meta/group-info/zh.yaml');
    expect(meta.lines).toBe(12);
    expect(meta.estimate!.minutes).toBe(9); // 5 + 12 * 0.3 = 8.6 -> 9
  });

  it('parses cleanup rows', () => {
    const cleanup = parsed().sections.find((s) => s.id === 'cleanup')!.articles[0];
    expect(cleanup.articlePath).toBe('Gameplay/Combo_(score_multiplier)');
    expect(cleanup.kind).toBe('cleanup');
    expect(cleanup.lines).toBe(99);
    expect(cleanup.estimate!.approximate).toBe(false); // lines is a real input, not a guess
  });

  it('throws on pages without any known section', () => {
    expect(() =>
      parseStatusHtml('<html><body><h2>Nothing here</h2><table><tr><td>x</td></tr></table></body></html>', 'zh', {
        statusUrl: 'https://osu.wiki/status',
        workloadConfig: DEFAULT_WORKLOAD_CONFIG,
      }),
    ).toThrow(RemoteSourceError);
  });

  it('supports the EN page section titles', () => {
    const html = `<html><body>
      <h2>Outdated</h2>
      <table><tbody><tr><td><a href="https://github.com/ppy/osu-wiki/blob/master/wiki/Beatmap/Title_text/en.md">Beatmap/Title_text</a></td><td>88</td></tr></tbody></table>
      <h2>Stubs</h2>
      <table><tbody><tr><td><a href="https://github.com/ppy/osu-wiki/blob/master/wiki/X/en.md">X</a></td><td>3</td></tr></tbody></table>
    </body></html>`;
    const report = parseStatusHtml(html, 'en', { statusUrl: 'https://osu.wiki/status', workloadConfig: DEFAULT_WORKLOAD_CONFIG });
    expect(report.sections.map((s) => s.id)).toEqual(['enOutdated', 'enStub']);
    expect(report.sections[0].articles[0].targetGitPath).toBe('wiki/Beatmap/Title_text/en.md');
  });
});

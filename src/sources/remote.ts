import { parse } from 'parse5';
import { HttpError, httpGetText } from '../util/http';
import type { CancelToken } from '../util/pool';
import {
  isCreateSection,
  sectionDef,
  sectionIdFromTitle,
  sectionsForLocale,
  type SectionId,
} from '../core/sections';
import { estimateWorkload, type WorkloadConfig, type WorkloadInput } from '../core/workload';
import { makeArticleKey, type Article, type SectionData, type StatusReport } from '../model/types';

/** Minimal parse5 tree shape (we only need tags, attributes, children and text). */
interface HNode {
  nodeName: string;
  tagName?: string;
  attrs?: { name: string; value: string }[];
  childNodes?: HNode[];
  value?: string;
}

export interface RemoteParseOptions {
  statusUrl: string;
  workloadConfig: WorkloadConfig;
  fetchedAt?: number;
}

export class RemoteSourceError extends Error {}

const DEFAULT_UA = 'osu-wiki-helper (VS Code extension)';

function textOf(node: HNode): string {
  if (node.nodeName === '#text') return node.value ?? '';
  if (node.tagName === 'script' || node.tagName === 'style') return '';
  let out = '';
  for (const c of node.childNodes ?? []) out += textOf(c);
  return out;
}

function getAttr(node: HNode, name: string): string | undefined {
  return node.attrs?.find((a) => a.name === name)?.value;
}

function collect(node: HNode, tagName: string, out: HNode[] = []): HNode[] {
  for (const c of node.childNodes ?? []) {
    if (c.tagName === tagName) out.push(c);
    collect(c, tagName, out);
  }
  return out;
}

function decodePath(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function collectTables(doc: HNode): { heading: string; table: HNode }[] {
  const tables: { heading: string; table: HNode }[] = [];
  let heading = '';
  const visit = (node: HNode): void => {
    for (const c of node.childNodes ?? []) {
      if (!c.tagName) {
        visit(c);
        continue;
      }
      if (/^h[1-6]$/.test(c.tagName)) {
        heading = textOf(c).trim();
        continue;
      }
      if (c.tagName === 'table') {
        tables.push({ heading, table: c });
        continue;
      }
      visit(c);
    }
  };
  visit(doc);
  return tables;
}

interface ParsedRow {
  blobPath?: string;
  date?: string;
  diffHref?: string;
  diffSha?: string;
  lines?: number;
  prs: number[];
}

function parseTableRows(table: HNode, absolute: (href: string) => string): ParsedRow[] {
  const rows: ParsedRow[] = [];
  for (const tr of collect(table, 'tr')) {
    const cells = (tr.childNodes ?? []).filter((c) => c.tagName === 'td' || c.tagName === 'th');
    if (!cells.some((c) => c.tagName === 'td')) continue; // header row
    const row: ParsedRow = { prs: [] };
    let rowText = '';

    for (const cell of cells) {
      const cellText = textOf(cell).trim();
      rowText += ' ' + cellText;
      const anchors = collect(cell, 'a');
      const cellHasLink = anchors.length > 0;

      for (const a of anchors) {
        const href = getAttr(a, 'href');
        if (!href) continue;
        const blob = /^https?:\/\/(?:www\.)?github\.com\/ppy\/osu-wiki\/blob\/[^/]+\/(.+)$/.exec(href);
        if (blob && row.blobPath === undefined) {
          row.blobPath = decodePath(blob[1]);
          continue;
        }
        const diff = /\/status\/diff\/([0-9a-f]{7,40})\/(.+?)(?:#.*)?$/.exec(href);
        if (diff) {
          row.diffHref = absolute(href);
          row.diffSha = diff[1];
          continue;
        }
        const pr = /\/pull\/(\d+)/.exec(href);
        if (pr) {
          const num = Number(pr[1]);
          if (!row.prs.includes(num)) row.prs.push(num);
        }
      }

      if (!cellHasLink && /^\d+$/.test(cellText)) {
        row.lines = Number(cellText);
      }
    }

    const dateMatch = /\b(\d{4}-\d{2}-\d{2})\b/.exec(rowText);
    if (dateMatch) row.date = dateMatch[1];
    rows.push(row);
  }
  return rows;
}

interface BuildContext {
  locale: string;
  sectionId: SectionId;
  statusUrl: string;
  workloadConfig: WorkloadConfig;
  fetchedAt: number;
}

function buildArticle(sectionId: SectionId, row: ParsedRow, ctx: BuildContext): Article | null {
  if (!row.blobPath) return null;
  const def = sectionDef(sectionId);
  const blobPath = row.blobPath;
  let articlePath: string;
  let targetGitPath: string;
  let sourceGitPath: string;

  if (def.meta) {
    if (!/(^|\/)group-info\//.test(blobPath)) return null;
    articlePath = 'meta/group-info';
    sourceGitPath = 'meta/group-info/en.yaml';
    targetGitPath = isCreateSection(sectionId) ? `meta/group-info/${ctx.locale}.yaml` : blobPath;
  } else {
    if (!blobPath.startsWith('wiki/')) return null;
    const rel = blobPath.slice('wiki/'.length);
    const dir = rel.replace(/\/[^/]+$/, '');
    if (!dir) return null;
    articlePath = dir;
    sourceGitPath = `wiki/${dir}/en.md`;
    targetGitPath = isCreateSection(sectionId) ? `wiki/${dir}/${ctx.locale}.md` : blobPath;
  }

  const kind = def.kind;
  let input: WorkloadInput;
  if (kind === 'translate') {
    input = { kind, lines: row.lines };
  } else if (kind === 'cleanup' || kind === 'review') {
    input = { kind, lines: row.lines };
  } else if (kind === 'meta') {
    input = { kind, lines: row.lines };
  } else {
    // outdated: the remote page has no line/word data; only the date is available.
    input = { kind: 'update' };
  }

  const diffUrl = row.diffHref ?? (row.diffSha && !def.meta ? absoluteDiff(ctx.statusUrl, row.diffSha, sourceGitPath) : undefined);

  return {
    key: makeArticleKey(ctx.locale, sectionId, articlePath),
    locale: ctx.locale,
    section: sectionId,
    kind,
    articlePath,
    targetGitPath,
    sourceGitPath,
    outdatedSince: row.date,
    outdatedSha: row.diffSha,
    diffUrl,
    lines: row.lines,
    prs: row.prs,
    estimate: estimateWorkload(input, ctx.workloadConfig),
    workloadInput: input,
    source: 'remote',
  };
}

function absoluteDiff(statusUrl: string, sha: string, enPath: string): string {
  const base = statusUrl.replace(/\/+$/, '');
  return `${base}/diff/${sha}/${enPath}`;
}

/**
 * Parses one status page (e.g. https://osu.wiki/status/zh) into the shared report model.
 * The page is plain HTML: a sequence of headings followed by tables.
 */
export function parseStatusHtml(html: string, locale: string, options: RemoteParseOptions): StatusReport {
  const statusUrl = options.statusUrl;
  const fetchedAt = options.fetchedAt ?? Date.now();
  const doc = parse(html) as unknown as HNode;

  const absolute = (href: string): string => {
    if (/^https?:\/\//i.test(href)) return href;
    try {
      return new URL(href, statusUrl.replace(/\/+$/, '') + '/').toString();
    } catch {
      return href;
    }
  };

  const fullText = textOf(doc);
  const updated = /last updated\s+((?:Mon|Tue|Wed|Thu|Fri|Sat|Sun),\s+\d{1,2}\s+[A-Z][a-z]{2}\s+\d{4}\s+\d{2}:\d{2}:\d{2}\s+GMT)/.exec(fullText)?.[1];

  const grouped = new Map<SectionId, Article[]>();
  let recognizedSections = 0;

  for (const { heading, table } of collectTables(doc)) {
    const sectionId = sectionIdFromTitle(heading);
    if (!sectionId) continue;
    recognizedSections++;
    const rows = parseTableRows(table, absolute);
    const list = grouped.get(sectionId) ?? [];
    for (const row of rows) {
      const article = buildArticle(sectionId, row, {
        locale,
        sectionId,
        statusUrl,
        workloadConfig: options.workloadConfig,
        fetchedAt,
      });
      if (article) list.push(article);
    }
    grouped.set(sectionId, list);
  }

  if (recognizedSections === 0) {
    throw new RemoteSourceError('Unexpected status page structure: no known section heading was found.');
  }

  const sections: SectionData[] = [];
  for (const id of sectionsForLocale(locale)) {
    const articles = grouped.get(id);
    if (articles && articles.length > 0) sections.push({ id, articles });
  }

  return {
    locale,
    source: 'remote',
    fetchedAt,
    lastUpdatedText: updated,
    sections,
  };
}

export interface LoadRemoteOptions {
  locale: string;
  statusUrl: string;
  workloadConfig: WorkloadConfig;
  timeoutMs?: number;
  token?: CancelToken;
}

export function statusPageUrl(statusUrl: string, locale: string): string {
  return `${statusUrl.replace(/\/+$/, '')}/${locale}`;
}

export async function loadRemoteReport(options: LoadRemoteOptions): Promise<StatusReport> {
  const url = statusPageUrl(options.statusUrl, options.locale);
  let html: string;
  try {
    html = await httpGetText(url, { Accept: 'text/html,application/xhtml+xml' }, options.timeoutMs ?? 20_000, options.token);
  } catch (err) {
    if (options.token?.cancelled) throw err;
    throw new RemoteSourceError(err instanceof HttpError ? err.message : `${url}: ${err instanceof Error ? err.message : String(err)}`);
  }
  return parseStatusHtml(html, options.locale, {
    statusUrl: options.statusUrl,
    workloadConfig: options.workloadConfig,
  });
}

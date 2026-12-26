import * as vscode from 'vscode';
import { l10n } from 'vscode';
import { formatMinutes, formatNumber, formatStatusDate } from '../core/format';
import { type SectionId } from '../core/sections';
import { sortArticles } from '../core/sort';
import { formatWorkTime, formatWorkloadSize } from '../core/workload';
import type { Article, SectionData } from '../model/types';
import type { Controller, Settings } from '../controller';

export interface SectionNode {
  type: 'section';
  section: SectionData;
}

export interface ArticleNode {
  type: 'article';
  article: Article;
}

export interface MessageNode {
  type: 'message';
  label: string;
  description?: string;
  tooltip?: string;
  icon?: string;
  command?: vscode.Command;
  contextValue?: string;
}

export type StatusNode = SectionNode | ArticleNode | MessageNode;

/** Localised section headings. Written as literal message calls so the l10n extraction script finds them. */
export function sectionTitle(id: SectionId): string {
  switch (id) {
    case 'metaOutdated':
      return l10n.t('Outdated translations of meta files');
    case 'metaMissing':
      return l10n.t('Missing meta files');
    case 'outdated':
      return l10n.t('Outdated translations');
    case 'missing':
      return l10n.t('Missing articles');
    case 'stub':
      return l10n.t('Missing stubs');
    case 'cleanup':
      return l10n.t('Needs cleanup');
    case 'review':
      return l10n.t('No native review');
    case 'outdatedInEn':
      return l10n.t('Outdated translations (outdated in EN)');
    case 'missingInEn':
      return l10n.t('Missing articles (outdated in EN)');
    case 'stubInEn':
      return l10n.t('Missing stubs (outdated in EN)');
    case 'enOutdated':
      return l10n.t('Outdated');
    case 'enStub':
      return l10n.t('Stubs');
  }
}

export function articleContextValue(article: Article, selected: boolean): string {
  const parts = ['article', article.kind];
  // meta/group-info has no page on the osu! website
  if (article.kind !== 'meta') parts.push('web');
  if (article.outdatedSha) parts.push('diffable');
  if (selected) parts.push('selected');
  return parts.join('.');
}

function escapeMd(text: string): string {
  return text.replace(/[\\`*_{}[\]()#+\-.!|<>]/g, '\\$&');
}

export function describeArticle(article: Article, settings: Settings, langTag: string, now: Date): string {
  const parts: string[] = [];
  if (settings.showOutdatedDate && article.outdatedSince) {
    parts.push(formatStatusDate(article.outdatedSince, settings.dateFormat, langTag, now));
  }
  let text = '';
  if (article.estimate) {
    if (settings.showWorkTime) parts.push(formatWorkTime(article.estimate));
    if (settings.showWorkload) parts.push(formatWorkloadSize(article.estimate));
    text = parts.join(' · ');
    if (text && article.statsPending) text += '…';
  } else {
    text = parts.join(' · ');
  }
  return text;
}

export function articleTooltip(article: Article, settings: Settings, langTag: string, now: Date): vscode.MarkdownString {
  const md = new vscode.MarkdownString();
  md.supportThemeIcons = true;
  md.appendMarkdown(`**${escapeMd(article.articlePath)}**  \n`);
  md.appendMarkdown(`${l10n.t('Section: {0}', sectionTitle(article.section))}  \n`);
  if (settings.showOutdatedDate && article.outdatedSince) {
    const rel = formatStatusDate(article.outdatedSince, 'relative', langTag, now);
    let line = l10n.t('Outdated since: {0} ({1})', article.outdatedSince, rel);
    if (article.outdatedSha) line += ` · \`${article.outdatedSha.slice(0, 7)}\``;
    md.appendMarkdown(`${line}  \n`);
  }
  if (article.lines !== undefined) {
    md.appendMarkdown(`${l10n.t('Lines: {0}', formatNumber(article.lines))}  \n`);
  }
  const input = article.workloadInput;
  const bits: string[] = [];
  if (input.addedLines !== undefined || input.removedLines !== undefined) {
    bits.push(`+${input.addedLines ?? 0}/-${input.removedLines ?? 0} ${l10n.t('lines')}`);
  }
  if (input.addedWords !== undefined || input.removedWords !== undefined) {
    bits.push(`+${input.addedWords ?? 0}/-${input.removedWords ?? 0} ${l10n.t('words')}`);
  }
  if (bits.length > 0) md.appendMarkdown(`${l10n.t('EN diff: {0}', bits.join(', '))}  \n`);

  const showEstimate = settings.showWorkTime || settings.showWorkload;
  if (showEstimate && article.estimate) {
    const minutes = formatMinutes(article.estimate.minutes);
    const eqLines = Math.round(article.estimate.equivalentLines);
    let line: string;
    if (settings.showWorkTime && settings.showWorkload) {
      line = l10n.t('Estimate: ~{0} · size/{1} · ~{2} equivalent lines', minutes, article.estimate.sizeLabel, eqLines);
    } else if (settings.showWorkTime) {
      line = l10n.t('Estimate: ~{0}', minutes);
    } else {
      line = l10n.t('Estimate: size/{0} · ~{1} equivalent lines', article.estimate.sizeLabel, eqLines);
    }
    if (article.statsPending) line += `  \n${l10n.t('Computing EN diff stats…')}`;
    else if (article.estimate.approximate) line += `  \n${l10n.t('Approximate: some inputs were estimated.')}`;
    md.appendMarkdown(`${line}  \n`);
  } else if (showEstimate) {
    md.appendMarkdown(`${l10n.t('No workload estimate yet: EN diff stats need a local osu! wiki clone.')}  \n`);
  }

  if (article.prs.length > 0) {
    md.appendMarkdown(`${l10n.t('Open PRs: {0}', article.prs.map((n) => `#${n}`).join(', '))}  \n`);
  }
  md.appendMarkdown(`\`${article.targetGitPath}\`  \n`);
  md.appendMarkdown(l10n.t('Source: {0}', article.source === 'local' ? l10n.t('local repository') : l10n.t('osu.wiki status page')));
  return md;
}

export class StatusTreeProvider implements vscode.TreeDataProvider<StatusNode>, vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<StatusNode | undefined>();
  readonly onDidChangeTreeData = this.emitter.event;

  constructor(private readonly controller: Controller) {}

  fire(node?: StatusNode): void {
    this.emitter.fire(node);
  }

  dispose(): void {
    this.emitter.dispose();
  }

  getChildren(element?: StatusNode): vscode.ProviderResult<StatusNode[]> {
    const report = this.controller.getReport();
    if (!element) {
      if (report) {
        return report.sections.map((section) => ({ type: 'section', section }) as SectionNode);
      }
      const error = this.controller.getLoadError();
      if (error) {
        return [
          {
            type: 'message',
            label: l10n.t('Failed to load osu! wiki status'),
            description: error.message.split(/\r?\n/)[0],
            tooltip: error.message,
            icon: 'error',
            contextValue: 'message.error',
            command: { command: 'osu-wiki-helper.refresh', title: l10n.t('Refresh') },
          },
        ];
      }
      if (this.controller.isLoadCancelled()) {
        return [
          {
            type: 'message',
            label: l10n.t('Loading cancelled.'),
            description: l10n.t('Click to retry'),
            icon: 'refresh',
            contextValue: 'message.cancelled',
            command: { command: 'osu-wiki-helper.refresh', title: l10n.t('Refresh') },
          },
        ];
      }
      this.controller.ensureLoaded();
      return [{ type: 'message', label: l10n.t('Loading osu! wiki status…'), icon: 'loading~spin' }];
    }
    if (element.type === 'section') {
      const settings = this.controller.getSettings();
      return sortArticles(element.section.articles, { sortBy: settings.sortBy, order: settings.sortOrder }).map((article) => ({ type: 'article', article }) as ArticleNode);
    }
    return [];
  }

  getTreeItem(node: StatusNode): vscode.TreeItem {
    const langTag = this.controller.getLanguageTag();
    const now = new Date();

    if (node.type === 'message') {
      const item = new vscode.TreeItem(node.label, vscode.TreeItemCollapsibleState.None);
      item.description = node.description;
      item.tooltip = node.tooltip;
      item.iconPath = new vscode.ThemeIcon(node.icon ?? 'info');
      item.command = node.command;
      if (node.contextValue) item.contextValue = node.contextValue;
      return item;
    }

    if (node.type === 'section') {
      const report = this.controller.getReport();
      const settings = this.controller.getSettings();
      const minutes = node.section.articles.reduce((sum, a) => sum + (a.estimate?.minutes ?? 0), 0);
      const item = new vscode.TreeItem(sectionTitle(node.section.id), vscode.TreeItemCollapsibleState.Expanded);
      item.id = `section:${report?.locale ?? ''}:${node.section.id}`;
      item.contextValue = 'section';
      item.description =
        settings.showWorkTime && minutes > 0 ? `(${node.section.articles.length}) · ~${formatMinutes(minutes)}` : `(${node.section.articles.length})`;
      item.iconPath = new vscode.ThemeIcon(sectionIcon(node.section.id));
      item.tooltip = l10n.t('{0} article(s) in this section', node.section.articles.length);
      return item;
    }

    const article = node.article;
    const settings = this.controller.getSettings();
    const selected = this.controller.isSelected(article.key);
    const item = new vscode.TreeItem(article.articlePath, vscode.TreeItemCollapsibleState.None);
    item.id = article.key;
    item.description = describeArticle(article, settings, langTag, now);
    item.tooltip = articleTooltip(article, settings, langTag, now);
    item.contextValue = articleContextValue(article, selected);
    item.command = { command: 'osu-wiki-helper.openInEditor', title: l10n.t('Open'), arguments: [node] };

    if (this.controller.supportsNativeCheckbox()) {
      item.checkboxState = {
        state: selected ? vscode.TreeItemCheckboxState.Checked : vscode.TreeItemCheckboxState.Unchecked,
        tooltip: l10n.t('Select for a translation batch'),
      };
    } else {
      item.iconPath = new vscode.ThemeIcon(selected ? 'check' : 'circle-outline');
    }
    return item;
  }

  getParent(_element: StatusNode): vscode.ProviderResult<StatusNode> {
    return undefined;
  }
}

function sectionIcon(id: SectionId): string {
  switch (id) {
    case 'outdated':
    case 'outdatedInEn':
    case 'metaOutdated':
    case 'enOutdated':
      return 'history';
    case 'missing':
    case 'missingInEn':
    case 'stub':
    case 'stubInEn':
    case 'metaMissing':
      return 'diff-added';
    case 'cleanup':
      return 'edit';
    case 'review':
      return 'comment-draft';
    case 'enStub':
      return 'diff-added';
    default:
      return 'list-unordered';
  }
}

import * as vscode from 'vscode';
import { l10n } from 'vscode';
import { formatMinutes } from '../core/format';
import type { BatchState, SelectedArticle } from '../git/batch';
import type { Controller } from '../controller';
import { sectionTitle } from './statusTree';

export interface SelectedHeaderNode {
  type: 'selectedHeader';
  items: SelectedArticle[];
}
export interface SelectedNode {
  type: 'selected';
  item: SelectedArticle;
}
export interface BatchHeaderNode {
  type: 'batchHeader';
  batch: BatchState;
}
export interface BatchFileNode {
  type: 'batchFile';
  item: BatchState['created'][number];
}
export interface BatchSkippedNode {
  type: 'batchSkipped';
  item: BatchState['skipped'][number];
}
export interface BatchOpenNode {
  type: 'batchOpen';
  item: BatchState['open'][number];
}

export type BatchNode = SelectedHeaderNode | SelectedNode | BatchHeaderNode | BatchFileNode | BatchSkippedNode | BatchOpenNode;

export class BatchTreeProvider implements vscode.TreeDataProvider<BatchNode>, vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<BatchNode | undefined>();
  readonly onDidChangeTreeData = this.emitter.event;

  constructor(private readonly controller: Controller) {}

  fire(node?: BatchNode): void {
    this.emitter.fire(node);
  }

  dispose(): void {
    this.emitter.dispose();
  }

  getChildren(element?: BatchNode): vscode.ProviderResult<BatchNode[]> {
    if (!element) {
      const nodes: BatchNode[] = [];
      const selected = this.controller.getSelectionForLocale();
      if (selected.length > 0) nodes.push({ type: 'selectedHeader', items: selected });
      const batch = this.controller.getBatch();
      if (batch) nodes.push({ type: 'batchHeader', batch });
      return nodes;
    }
    if (element.type === 'selectedHeader') {
      return element.items.map((item) => ({ type: 'selected', item }) as SelectedNode);
    }
    if (element.type === 'batchHeader') {
      const { batch } = element;
      return [
        ...batch.created.map((item) => ({ type: 'batchFile', item }) as BatchFileNode),
        ...batch.skipped.map((item) => ({ type: 'batchSkipped', item }) as BatchSkippedNode),
        ...batch.open.map((item) => ({ type: 'batchOpen', item }) as BatchOpenNode),
      ];
    }
    return [];
  }

  getTreeItem(node: BatchNode): vscode.TreeItem {
    switch (node.type) {
      case 'selectedHeader': {
        const minutes = node.items.reduce((sum, i) => sum + (i.minutes ?? 0), 0);
        const item = new vscode.TreeItem(l10n.t('Selected ({0})', node.items.length), vscode.TreeItemCollapsibleState.Expanded);
        item.id = 'selectedHeader';
        item.iconPath = new vscode.ThemeIcon('checklist');
        item.contextValue = 'batch.header';
        item.description = minutes > 0 ? `~${formatMinutes(minutes)}` : undefined;
        return item;
      }
      case 'selected': {
        const a = node.item;
        const item = new vscode.TreeItem(a.articlePath, vscode.TreeItemCollapsibleState.None);
        item.id = `selected:${a.key}`;
        item.contextValue = 'batch.item';
        item.iconPath = new vscode.ThemeIcon(a.medium === 'create' ? 'new-file' : 'edit');
        const kindText = a.medium === 'create' ? l10n.t('new file') : l10n.t('update');
        const est = a.minutes ? ` · ~${formatMinutes(a.minutes)}` : '';
        item.description = `${kindText}${est}`;
        item.tooltip = `${a.articlePath}  \n${sectionTitle(a.section)}  \n\`${a.targetGitPath}\``;
        item.command = { command: 'osu-wiki-helper.openInEditor', title: l10n.t('Open'), arguments: [node] };
        return item;
      }
      case 'batchHeader': {
        const b = node.batch;
        const item = new vscode.TreeItem(l10n.t('Branch: {0}', b.branch), vscode.TreeItemCollapsibleState.Expanded);
        item.id = `batchHeader:${b.branch}`;
        item.contextValue = 'batch.header';
        item.iconPath = new vscode.ThemeIcon('git-branch');
        item.description = l10n.t('{0} created · {1} skipped · {2} to edit', b.created.length, b.skipped.length, b.open.length);
        item.tooltip = l10n.t('Started from {0} @ {1}; previous branch: {2}', b.baseRef, b.baseShort, b.previousBranch);
        return item;
      }
      case 'batchFile': {
        const item = new vscode.TreeItem(node.item.targetGitPath, vscode.TreeItemCollapsibleState.None);
        item.id = `created:${node.item.targetGitPath}`;
        item.contextValue = 'batch.file';
        item.iconPath = new vscode.ThemeIcon('new-file');
        item.description = l10n.t('created');
        item.tooltip = `${node.item.articlePath}  \n\`${node.item.targetGitPath}\``;
        item.command = { command: 'osu-wiki-helper.openBatchFile', title: l10n.t('Open'), arguments: [node] };
        return item;
      }
      case 'batchSkipped': {
        const item = new vscode.TreeItem(node.item.targetGitPath, vscode.TreeItemCollapsibleState.None);
        item.id = `skipped:${node.item.targetGitPath}`;
        item.contextValue = 'batch.file';
        item.iconPath = new vscode.ThemeIcon('warning');
        item.description = l10n.t('already exists, skipped');
        item.tooltip = `${node.item.articlePath}  \n\`${node.item.targetGitPath}\``;
        item.command = { command: 'osu-wiki-helper.openBatchFile', title: l10n.t('Open'), arguments: [node] };
        return item;
      }
      case 'batchOpen': {
        const item = new vscode.TreeItem(node.item.articlePath, vscode.TreeItemCollapsibleState.None);
        item.id = `open:${node.item.key}`;
        item.contextValue = 'batch.open';
        item.iconPath = new vscode.ThemeIcon('edit');
        item.description = l10n.t('update');
        item.tooltip = `${node.item.articlePath}  \n${sectionTitle(node.item.section)}  \n\`${node.item.targetGitPath}\``;
        item.command = { command: 'osu-wiki-helper.openInEditor', title: l10n.t('Open'), arguments: [node] };
        return item;
      }
    }
  }
}

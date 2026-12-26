import { existsSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { l10n } from 'vscode';
import { osuWikiPageUrl } from './core/links';
import { DEFAULT_LOCALE, LOCALES, localeName } from './core/locales';
import { parseSort, type SortBy, type SortOrder } from './core/sort';
import type { WorkloadConfig } from './core/workload';
import {
  BatchError,
  CancelBatchError,
  branchExists,
  cancelBatch,
  executeBatch,
  isValidBranchName,
  planBatch,
  pushAndOpenPr,
  renderBranchName,
  toSelected,
  type BatchState,
  type SelectedArticle,
} from './git/batch';
import { readEnDiffSides } from './git/diff';
import { detectWikiRepo, type RepoInfo } from './git/repo';
import type { Article, DataSourceMode, StatusReport } from './model/types';
import { allArticles } from './model/types';
import { DiffContentProvider } from './diff/provider';
import { loadLocalReport } from './sources/local';
import { loadRemoteReport } from './sources/remote';
import { fetchRemoteDiffSides } from './sources/remoteDiff';
import { CancellationSource, CancelledError, withCancellation } from './util/cancel';
import { BatchTreeProvider } from './views/batchTree';
import { StatusTreeProvider, type ArticleNode, type StatusNode } from './views/statusTree';

export type DateFormat = 'relative' | 'absolute';

export interface Settings {
  locale: string;
  dataSource: DataSourceMode;
  repoPath: string;
  dateFormat: DateFormat;
  /** Display toggles for the status view (menu checkboxes). */
  showOutdatedDate: boolean;
  showWorkTime: boolean;
  showWorkload: boolean;
  sortBy: SortBy;
  sortOrder: SortOrder;
  statusUrl: string;
  branchTemplate: string;
  baseRef: string;
  workload: WorkloadConfig;
}

function numberOr(value: unknown, fallback: number, min: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= min ? value : fallback;
}

export function readSettings(): Settings {
  const cfg = vscode.workspace.getConfiguration('osu-wiki-helper');
  const rawLocale = cfg.get<string>('locale', DEFAULT_LOCALE);
  const locale = LOCALES.some((l) => l.code === rawLocale) ? rawLocale : DEFAULT_LOCALE;
  const rawSource = cfg.get<string>('dataSource', 'auto');
  const dataSource: DataSourceMode = rawSource === 'remote' || rawSource === 'local' ? rawSource : 'auto';
  const sort = parseSort(cfg.get<string>('sortBy'), cfg.get<string>('sortOrder'));
  return {
    locale,
    dataSource,
    repoPath: (cfg.get<string>('repoPath', '') ?? '').trim(),
    dateFormat: cfg.get<string>('dateFormat') === 'absolute' ? 'absolute' : 'relative',
    showOutdatedDate: cfg.get<boolean>('showOutdatedDate', true) !== false,
    showWorkTime: cfg.get<boolean>('showWorkTime', true) !== false,
    showWorkload: cfg.get<boolean>('showWorkload', true) !== false,
    sortBy: sort.sortBy,
    sortOrder: sort.order,
    statusUrl: (cfg.get<string>('statusUrl', 'https://osu.wiki/status') ?? '').trim() || 'https://osu.wiki/status',
    branchTemplate: (cfg.get<string>('branchTemplate', '') ?? '').trim() || 'translate/{locale}-{date}-{count}',
    baseRef: (cfg.get<string>('baseRef', '') ?? '').trim(),
    workload: {
      translationWordsPerHour: numberOr(cfg.get('translationWordsPerHour'), 460, 50),
      reviewWordsPerHour: numberOr(cfg.get('reviewWordsPerHour'), 240, 50),
      updateMinutesPerWord: numberOr(cfg.get('updateMinutesPerWord'), 0.12, 0.01),
      cleanupMinutesPerLine: numberOr(cfg.get('cleanupMinutesPerLine'), 0.6, 0.01),
    },
  };
}

const KEY_SELECTION = 'osu-wiki-helper.selection';
const KEY_BATCH = 'osu-wiki-helper.batch';

function encodeGitPath(path: string): string {
  return path.split('/').map(encodeURIComponent).join('/');
}

function isArticle(value: unknown): value is Article {
  return !!value && typeof value === 'object' && 'articlePath' in value && 'sourceGitPath' in value && 'key' in value;
}

export class Controller implements vscode.Disposable {
  readonly diffProvider = new DiffContentProvider();
  readonly statusTree: StatusTreeProvider;
  readonly batchTree: BatchTreeProvider;

  private readonly disposables: vscode.Disposable[] = [];
  private readonly output = vscode.window.createOutputChannel('osu! wiki Helper');

  private statusView?: vscode.TreeView<StatusNode>;
  private batchView?: vscode.TreeView<unknown>;
  private nativeCheckbox = false;

  private cachedSettings?: Settings;
  private report?: StatusReport;
  private repoInfo?: RepoInfo;
  private loadError?: { message: string };
  /** Set when the last load was cancelled by the user or superseded before any report existed. */
  private loadCancelled = false;
  /** The load currently showing a progress notification (at most one). */
  private activeLoad?: { token: CancellationSource; done: Promise<void> };
  /** Latest queued load request; coalesces rapid settings changes into one run. */
  private pendingLoad: { force: boolean } | null = null;
  private pumpPromise?: Promise<void>;

  private selection: SelectedArticle[];
  private batch?: BatchState;
  private statsRefreshTimer?: ReturnType<typeof setTimeout>;

  constructor(private readonly context: vscode.ExtensionContext) {
    this.selection = context.workspaceState.get<SelectedArticle[]>(KEY_SELECTION, []);
    this.batch = context.workspaceState.get<BatchState | undefined>(KEY_BATCH, undefined);
    this.statusTree = new StatusTreeProvider(this);
    this.batchTree = new BatchTreeProvider(this);

    this.disposables.push(
      vscode.workspace.registerTextDocumentContentProvider('osu-wiki-diff', this.diffProvider),
      vscode.workspace.onDidChangeConfiguration((e) => this.onConfigChanged(e)),
      this.diffProvider,
      this.statusTree,
      this.batchTree,
      this.output,
    );
  }

  // ------------------------------------------------------------------ views

  attachViews(): void {
    this.nativeCheckbox = typeof (vscode as unknown as { TreeItemCheckboxState?: unknown }).TreeItemCheckboxState !== 'undefined';

    this.statusView = vscode.window.createTreeView<StatusNode>('osu-wiki-helper.status', {
      treeDataProvider: this.statusTree,
      showCollapseAll: true,
      manageCheckboxStateManually: true,
    });
    if (this.nativeCheckbox && typeof this.statusView.onDidChangeCheckboxState === 'function') {
      this.disposables.push(
        this.statusView.onDidChangeCheckboxState((event) => {
          for (const [node, state] of event.items) {
            if (node && typeof node === 'object' && (node as StatusNode).type === 'article') {
              this.setSelectedArticle((node as ArticleNode).article, state === vscode.TreeItemCheckboxState.Checked);
            }
          }
        }),
      );
    }

    this.batchView = vscode.window.createTreeView('osu-wiki-helper.batch', {
      treeDataProvider: this.batchTree,
    });

    this.disposables.push(this.statusView, this.batchView);
    this.refreshMessages();
    this.updateContextKeys();
  }

  dispose(): void {
    if (this.statsRefreshTimer) clearTimeout(this.statsRefreshTimer);
    this.pendingLoad = null;
    this.activeLoad?.token.cancel();
    for (const d of this.disposables) {
      try {
        d.dispose();
      } catch {
        // ignore disposal errors
      }
    }
  }

  private refreshMessages(): void {
    if (this.statusView) {
      const report = this.report;
      this.statusView.message = report && report.sections.length === 0 ? l10n.t('No issues remaining. Nice work :)') : undefined;
    }
    if (this.batchView) {
      const hasSelection = this.getSelectionForLocale().length > 0;
      this.batchView.message =
        !this.batch && !hasSelection
          ? l10n.t('Tick articles in the status view to plan a translation batch.')
          : this.batch && this.batch.locale !== this.settings.locale
            ? l10n.t('The batch belongs to locale "{0}".', this.batch.locale)
            : undefined;
    }
  }

  // ------------------------------------------------------------------ getters

  private get settings(): Settings {
    return this.getSettings();
  }

  getSettings(): Settings {
    if (!this.cachedSettings) this.cachedSettings = readSettings();
    return this.cachedSettings;
  }

  getReport(): StatusReport | undefined {
    return this.report;
  }

  getLoadError(): { message: string } | undefined {
    return this.loadError;
  }

  /** True when the initial load was cancelled and nothing has been loaded yet. */
  isLoadCancelled(): boolean {
    return this.loadCancelled;
  }

  /** True while a load (and its progress notification) is active. */
  isLoading(): boolean {
    return !!this.activeLoad;
  }

  getRepoInfo(): RepoInfo | undefined {
    return this.repoInfo;
  }

  getLanguageTag(): string {
    return vscode.env.language || 'en';
  }

  supportsNativeCheckbox(): boolean {
    return this.nativeCheckbox;
  }

  getBatch(): BatchState | undefined {
    return this.batch;
  }

  isSelected(key: string): boolean {
    return this.selection.some((s) => s.key === key);
  }

  getSelectionForLocale(): SelectedArticle[] {
    const locale = this.settings.locale;
    return this.selection.filter((s) => s.locale === locale);
  }

  // ------------------------------------------------------------------ loading

  ensureLoaded(): void {
    if (!this.report && !this.activeLoad && !this.pumpPromise && !this.loadError && !this.loadCancelled) {
      void this.load(false);
    }
  }

  async refresh(): Promise<void> {
    await this.load(true);
  }

  /**
   * Requests a load. At most one load (and therefore one progress notification)
   * runs at a time: a forced reload cancels the active load, waits for it to
   * settle, and coalesces bursty requests (e.g. rapid settings changes) into
   * one follow-up run. Cancellation rejects promptly so the notification closes.
   */
  load(force: boolean): Promise<void> {
    if (!force && (this.activeLoad || this.pumpPromise)) {
      return this.pumpPromise ?? this.activeLoad?.done ?? Promise.resolve();
    }
    if (this.activeLoad && !this.activeLoad.token.cancelled) {
      this.activeLoad.token.cancel();
    }
    this.pendingLoad = { force };
    if (!this.pumpPromise) this.pumpPromise = this.pumpLoads();
    return this.pumpPromise;
  }

  private async pumpLoads(): Promise<void> {
    try {
      while (this.pendingLoad) {
        if (this.activeLoad) {
          try {
            await this.activeLoad.done;
          } catch {
            // doLoad handles its own errors
          }
          continue;
        }
        this.pendingLoad = null;
        const token = new CancellationSource();
        const done = this.doLoad(token).catch((err: unknown) => {
          this.output.appendLine(`[load] unexpected: ${String(err)}`);
        });
        this.activeLoad = { token, done };
        try {
          await done;
        } finally {
          if (this.activeLoad?.token === token) this.activeLoad = undefined;
        }
      }
    } finally {
      this.pumpPromise = undefined;
    }
  }

  private async doLoad(token: CancellationSource): Promise<void> {
    this.loadCancelled = false;
    this.loadError = undefined;
    this.cachedSettings = undefined;
    const settings = this.getSettings();
    this.statusTree.fire(undefined);

    try {
      const trusted = vscode.workspace.isTrusted;
      let repo: RepoInfo | undefined;
      if (trusted) {
        const candidates = settings.repoPath
          ? [settings.repoPath]
          : (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath);
        repo = (await withCancellation(detectWikiRepo(candidates, { preferredBaseRef: settings.baseRef }).catch(() => null), token)) ?? undefined;
      }
      if (token.cancelled) throw new CancelledError();

      if (settings.dataSource === 'local' && !trusted) {
        throw new Error(l10n.t('Workspace is not trusted; local repository access is disabled. Trust the workspace or switch osu-wiki-helper.dataSource to remote.'));
      }
      if (settings.dataSource === 'local' && !repo) {
        throw new Error(l10n.t('No osu! wiki repository found. Open a clone of ppy/osu-wiki or set osu-wiki-helper.repoPath.'));
      }

      const useLocal = !!repo && (settings.dataSource === 'local' || settings.dataSource === 'auto');
      let report: StatusReport;

      if (useLocal && repo) {
        const repoRoot = repo.root;
        report = await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: l10n.t('Loading osu! wiki status from the local repository…'),
            cancellable: true,
          },
          async (_progress, progressToken) => {
            const sub = progressToken.onCancellationRequested(() => token.cancel());
            try {
              const result = await withCancellation(
                loadLocalReport({
                  repoRoot,
                  locale: settings.locale,
                  diffRef: repo.diffRef,
                  statusUrl: settings.statusUrl,
                  workloadConfig: settings.workload,
                  token,
                  concurrency: 6,
                  onStats: (updated) => this.onStatsUpdate(updated),
                }),
                token,
              );
              void result.statsDone.catch((err) => {
                if (!token.cancelled) this.output.appendLine(`[stats] ${String(err)}`);
              });
              return result.report;
            } finally {
              sub.dispose();
            }
          },
        );
      } else {
        report = await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: l10n.t('Fetching osu! wiki status…'),
            cancellable: true,
          },
          async (_progress, progressToken) => {
            const sub = progressToken.onCancellationRequested(() => token.cancel());
            try {
              return await withCancellation(
                loadRemoteReport({
                  locale: settings.locale,
                  statusUrl: settings.statusUrl,
                  workloadConfig: settings.workload,
                  token,
                }),
                token,
              );
            } finally {
              sub.dispose();
            }
          },
        );
      }

      if (token.cancelled) throw new CancelledError();
      this.repoInfo = repo;
      this.report = report;
      this.loadError = undefined;
      this.loadCancelled = false;
      this.pruneSelection(report);
    } catch (err) {
      if (token.cancelled || err instanceof CancelledError) {
        // Keep an existing report when a refresh is cancelled; otherwise offer retry.
        this.loadCancelled = true;
        this.output.appendLine('[load] cancelled');
        if (this.report) void vscode.window.setStatusBarMessage(l10n.t('Loading cancelled.'), 3000);
      } else {
        this.report = undefined;
        this.loadError = { message: err instanceof Error ? err.message : String(err) };
        this.output.appendLine(`[load] ${this.loadError.message}`);
      }
    } finally {
      this.updateContextKeys();
      this.refreshMessages();
      this.statusTree.fire(undefined);
      this.batchTree.fire(undefined);
    }
  }

  private onStatsUpdate(updated: Article[]): void {
    // Keep selection snapshots in sync with refined estimates.
    let selectionChanged = false;
    for (const a of updated) {
      const sel = this.selection.find((s) => s.key === a.key);
      if (sel && a.estimate) {
        sel.minutes = a.estimate.minutes;
        sel.sizeLabel = a.estimate.sizeLabel;
        selectionChanged = true;
      }
    }
    if (selectionChanged) this.persistSelection();

    if (this.statsRefreshTimer) return;
    this.statsRefreshTimer = setTimeout(() => {
      this.statsRefreshTimer = undefined;
      this.statusTree.fire(undefined);
      this.batchTree.fire(undefined);
    }, 200);
  }

  private pruneSelection(report: StatusReport): void {
    const keys = new Set(allArticles(report).map((a) => a.key));
    const before = this.selection.length;
    this.selection = this.selection.filter((s) => s.locale !== report.locale || keys.has(s.key));
    if (this.selection.length !== before) {
      this.persistSelection();
      this.updateContextKeys();
    }
  }

  private persistSelection(): void {
    void this.context.workspaceState.update(KEY_SELECTION, this.selection);
  }

  private persistBatch(): void {
    void this.context.workspaceState.update(KEY_BATCH, this.batch);
  }

  private updateContextKeys(): void {
    const locale = this.settings.locale;
    void vscode.commands.executeCommand('setContext', 'osu-wiki-helper.hasSelection', this.selection.some((s) => s.locale === locale));
    void vscode.commands.executeCommand('setContext', 'osu-wiki-helper.hasBatch', !!this.batch);
  }

  // ------------------------------------------------------------------ selection

  setSelectedArticle(article: Article, selected: boolean): void {
    const exists = this.isSelected(article.key);
    if (selected && !exists) {
      this.selection = [...this.selection, toSelected(article)];
    } else if (!selected && exists) {
      this.selection = this.selection.filter((s) => s.key !== article.key);
    } else {
      return;
    }
    this.afterSelectionChange();
  }

  toggleSelectArticle(article: Article): void {
    this.setSelectedArticle(article, !this.isSelected(article.key));
  }

  removeSelection(key: string): void {
    const before = this.selection.length;
    this.selection = this.selection.filter((s) => s.key !== key);
    if (this.selection.length !== before) this.afterSelectionChange();
  }

  clearSelection(): void {
    if (this.selection.length === 0) return;
    this.selection = [];
    this.afterSelectionChange();
  }

  private afterSelectionChange(): void {
    this.persistSelection();
    this.updateContextKeys();
    this.refreshMessages();
    this.statusTree.fire(undefined);
    this.batchTree.fire(undefined);
  }

  // ------------------------------------------------------------------ navigation

  async openArticle(article: Article): Promise<void> {
    const repo = this.repoInfo;
    if (repo) {
      const target = join(repo.root, article.targetGitPath);
      if (existsSync(target)) return this.openFile(target);
      const source = join(repo.root, article.sourceGitPath);
      if (existsSync(source)) return this.openFile(source, true);
    }
    await this.openSourcePath(article.sourceGitPath);
  }

  async openSelected(item: { targetGitPath: string; sourceGitPath?: string; articlePath?: string }): Promise<void> {
    const repo = this.repoInfo;
    if (repo) {
      const target = join(repo.root, item.targetGitPath);
      if (existsSync(target)) return this.openFile(target);
      if (item.sourceGitPath) {
        const source = join(repo.root, item.sourceGitPath);
        if (existsSync(source)) return this.openFile(source, true);
      }
    }
    if (item.sourceGitPath) {
      await this.openSourcePath(item.sourceGitPath);
      return;
    }
    void vscode.window.showWarningMessage(l10n.t('File not found: {0}', item.targetGitPath));
  }

  async openBatchFileByPath(relPath: string): Promise<void> {
    const repo = this.repoInfo;
    if (!repo) {
      void vscode.window.showWarningMessage(l10n.t('No osu! wiki repository found in this workspace.'));
      return;
    }
    const abs = join(repo.root, relPath);
    if (!existsSync(abs)) {
      void vscode.window.showWarningMessage(l10n.t('File not found: {0}', relPath));
      return;
    }
    await this.openFile(abs);
  }

  private async openFile(absPath: string, preview = false): Promise<void> {
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(absPath));
    await vscode.window.showTextDocument(doc, { preview });
  }

  async openSourcePath(sourceGitPath: string): Promise<void> {
    const url = `https://github.com/ppy/osu-wiki/blob/master/${encodeGitPath(sourceGitPath)}`;
    await vscode.env.openExternal(vscode.Uri.parse(url));
  }

  /** Opens the article's page on the official osu! wiki website (osu.ppy.sh/wiki/<locale>/<path>). */
  async openWebPage(article: Article): Promise<void> {
    if (article.kind === 'meta' || article.articlePath === 'meta/group-info') {
      void vscode.window.showInformationMessage(l10n.t('No osu! wiki page: meta files are not on the website.'));
      return;
    }
    await vscode.env.openExternal(vscode.Uri.parse(osuWikiPageUrl(article.locale, article.articlePath)));
  }

  async openDiffUrl(diffUrl: string | undefined): Promise<void> {
    if (!diffUrl) {
      void vscode.window.showInformationMessage(l10n.t('No EN diff is available for this article.'));
      return;
    }
    await vscode.env.openExternal(vscode.Uri.parse(diffUrl));
  }

  async openDiff(article: Article): Promise<void> {
    const sha = article.outdatedSha;
    if (!sha) {
      await this.openDiffUrl(article.diffUrl);
      return;
    }
    const enPath = article.sourceGitPath;

    let sides: { left: string; right: string } | undefined;
    let lastError: unknown;

    await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Window, title: l10n.t('Preparing EN diff…') },
      async () => {
        const repo = this.repoInfo;
        if (repo) {
          try {
            sides = await readEnDiffSides(repo.root, repo.diffRef, sha, enPath);
          } catch (err) {
            lastError = err;
          }
        }
        if (!sides) {
          try {
            sides = await fetchRemoteDiffSides(sha, enPath);
          } catch (err) {
            lastError = err;
          }
        }
      },
    );

    if (!sides) {
      const detail = lastError instanceof Error ? lastError.message : String(lastError ?? '');
      const openPage = l10n.t('Open on osu.wiki');
      const choice = await vscode.window.showErrorMessage(
        l10n.t('Could not prepare the EN diff for {0}: {1}', article.articlePath, detail),
        openPage,
      );
      if (choice === openPage) await this.openDiffUrl(article.diffUrl);
      return;
    }

    const safeName = article.articlePath.replace(/[\\/]/g, '_');
    const left = this.diffProvider.createUri('old', `${safeName}.md`, sides.left);
    const right = this.diffProvider.createUri('new', `${safeName}.md`, sides.right);
    const title = l10n.t('EN diff: {0} (since {1})', article.articlePath, sha.slice(0, 7));
    await vscode.commands.executeCommand('vscode.diff', left, right, title, { preview: true });
  }

  async copyText(text: string): Promise<void> {
    await vscode.env.clipboard.writeText(text);
    void vscode.window.setStatusBarMessage(l10n.t('Copied: {0}', text), 2500);
  }

  // ------------------------------------------------------------------ toolbar

  async chooseLocale(): Promise<void> {
    const current = this.settings.locale;
    const items: (vscode.QuickPickItem & { code: string })[] = LOCALES.map((l) => ({
      label: l.name,
      description: l.code,
      picked: l.code === current,
      code: l.code,
    }));
    items.sort((a, b) => Number(b.picked) - Number(a.picked));
    const picked = await vscode.window.showQuickPick(items, {
      title: l10n.t('Select the wiki language to track'),
      placeHolder: `${localeName(current)} (${current})`,
      matchOnDescription: true,
    });
    if (!picked) return;
    await vscode.workspace.getConfiguration('osu-wiki-helper').update('locale', picked.code, vscode.ConfigurationTarget.Global);
  }

  async chooseSort(): Promise<void> {
    type Choice = vscode.QuickPickItem & { sortBy: SortBy; order: SortOrder };
    const current = this.settings;
    const c: Choice[] = [
      { label: l10n.t('Outdated date'), description: l10n.t('newest first'), sortBy: 'date', order: 'desc' },
      { label: l10n.t('Outdated date'), description: l10n.t('oldest first'), sortBy: 'date', order: 'asc' },
      { label: l10n.t('Path'), description: 'A → Z', sortBy: 'path', order: 'asc' },
      { label: l10n.t('Path'), description: 'Z → A', sortBy: 'path', order: 'desc' },
      { label: l10n.t('Workload'), description: l10n.t('largest first'), sortBy: 'workload', order: 'desc' },
      { label: l10n.t('Workload'), description: l10n.t('smallest first'), sortBy: 'workload', order: 'asc' },
    ];
    for (const item of c) {
      item.picked = item.sortBy === current.sortBy && item.order === current.sortOrder;
      item.label = `${item.label}: ${item.description}`;
      item.description = item.picked ? l10n.t('current') : undefined;
    }
    const picked = await vscode.window.showQuickPick(c, { title: l10n.t('Sort articles inside each section') });
    if (!picked) return;
    const cfg = vscode.workspace.getConfiguration('osu-wiki-helper');
    await cfg.update('sortBy', picked.sortBy, vscode.ConfigurationTarget.Global);
    await cfg.update('sortOrder', picked.order, vscode.ConfigurationTarget.Global);
  }

  async setDateFormat(mode: DateFormat): Promise<void> {
    await vscode.workspace.getConfiguration('osu-wiki-helper').update('dateFormat', mode, vscode.ConfigurationTarget.Global);
  }

  toggleShowDate(): Promise<void> {
    return this.toggleBooleanSetting('showOutdatedDate');
  }

  toggleShowWorkTime(): Promise<void> {
    return this.toggleBooleanSetting('showWorkTime');
  }

  toggleShowWorkload(): Promise<void> {
    return this.toggleBooleanSetting('showWorkload');
  }

  private async toggleBooleanSetting(key: 'showOutdatedDate' | 'showWorkTime' | 'showWorkload'): Promise<void> {
    const cfg = vscode.workspace.getConfiguration('osu-wiki-helper');
    const current = cfg.get<boolean>(key, true) !== false;
    await cfg.update(key, !current, vscode.ConfigurationTarget.Global);
  }

  async openSettings(): Promise<void> {
    await vscode.commands.executeCommand('workbench.action.openSettings', 'osu-wiki-helper');
  }

  // ------------------------------------------------------------------ batch

  async startBatch(): Promise<void> {
    try {
      const settings = this.settings;
      const locale = settings.locale;
      const selected = this.getSelectionForLocale();
      if (selected.length === 0) {
        void vscode.window.showInformationMessage(l10n.t('Select at least one article first (use the checkboxes in the status view).'));
        return;
      }
      const report = this.report;
      const currentKeys = new Set(report && report.locale === locale ? allArticles(report).map((a) => a.key) : []);
      if (selected.some((s) => !currentKeys.has(s.key))) {
        void vscode.window.showWarningMessage(l10n.t('Some selected articles are no longer in the current list. Refresh and select them again.'));
        return;
      }
      if (!vscode.workspace.isTrusted) throw new BatchError('UNTRUSTED');
      const repo = this.repoInfo;
      if (!repo) throw new BatchError('NO_REPO');
      if (repo.dirty) throw new BatchError('DIRTY');
      if (repo.detached || !repo.currentBranch) throw new BatchError('DETACHED');

      // Ask for the branch name up front; empty input falls back to the configured template.
      // Cancelling the input box aborts the batch. There is no further confirmation dialog.
      const now = new Date();
      let templatePreview: string | undefined;
      try {
        templatePreview = renderBranchName(settings.branchTemplate, locale, now, selected.length);
      } catch {
        templatePreview = undefined;
      }
      const input = await vscode.window.showInputBox({
        title: l10n.t('Create translation branch'),
        prompt: templatePreview
          ? l10n.t('Branch name (leave empty to use template: {0})', templatePreview)
          : l10n.t('Branch name (leave empty to use the template from settings)'),
        placeHolder: templatePreview ?? l10n.t('Branch name'),
        ignoreFocusOut: true,
        validateInput: async (value: string) => {
          const name = value.trim();
          if (name.length === 0) return undefined;
          if (!isValidBranchName(name)) return l10n.t('Not a valid git branch name.');
          if (await branchExists(repo.root, name)) return l10n.t('A branch named "{0}" already exists.', name);
          return undefined;
        },
      });
      if (input === undefined) return;
      const customName = input.trim();

      const plan = await planBatch({
        locale,
        selection: selected,
        repo,
        branchTemplate: settings.branchTemplate,
        branchName: customName.length > 0 ? customName : undefined,
        now,
      });

      this.output.appendLine(
        `[batch] create branch ${plan.branch} from ${plan.baseRef}@${plan.baseShort}: ${plan.createItems.length} create, ${plan.skippedItems.length} skipped, ${plan.openItems.length} open`,
      );

      const state = await executeBatch(plan, repo);
      this.batch = state;
      this.persistBatch();
      this.updateContextKeys();
      this.refreshMessages();
      this.batchTree.fire(undefined);
      this.statusTree.fire(undefined);

      const first = state.created[0];
      if (first) await this.openBatchFileByPath(first.targetGitPath);

      void vscode.window.showInformationMessage(
        l10n.t('Branch {0} created: {1} file(s) added, {2} skipped, {3} to edit.', state.branch, state.created.length, state.skipped.length, state.open.length),
      );
    } catch (err) {
      this.handleBatchError(err);
    }
  }

  async undoBatch(): Promise<void> {
    const batch = this.batch;
    if (!batch) return;
    const repo = this.repoInfo;
    if (!repo) {
      this.handleBatchError(new BatchError('NO_REPO'));
      return;
    }
    const okLabel = l10n.t('Undo batch');
    const choice = await vscode.window.showWarningMessage(
      l10n.t('Undo the batch on branch "{0}"?', batch.branch),
      {
        modal: true,
        detail: l10n.t('The branch will be deleted and the {0} file(s) it created will be removed. This is refused if the branch has commits or those files were edited.', batch.created.length),
      },
      okLabel,
    );
    if (choice !== okLabel) return;
    try {
      await cancelBatch(repo, batch);
      this.batch = undefined;
      this.persistBatch();
      this.updateContextKeys();
      this.refreshMessages();
      this.batchTree.fire(undefined);
      this.statusTree.fire(undefined);
      void vscode.window.showInformationMessage(l10n.t('Batch undone; back on branch {0}.', batch.previousBranch));
    } catch (err) {
      if (err instanceof CancelBatchError) {
        if (err.code === 'NOT_ON_BRANCH') {
          void vscode.window.showErrorMessage(l10n.t('The batch branch is not checked out.'));
        } else if (err.code === 'HAS_COMMITS') {
          void vscode.window.showErrorMessage(l10n.t('The batch branch already has commits; undo it manually with git.'));
        } else if (err.code === 'MODIFIED_FILES') {
          void vscode.window.showErrorMessage(l10n.t('These files were edited after the batch was created and will not be deleted: {0}', err.paths.join(', ')));
        } else {
          void vscode.window.showErrorMessage(l10n.t('Other changes exist in the working tree; commit, stash or discard them first: {0}', err.paths.join(', ')));
        }
      } else {
        this.output.appendLine(`[undoBatch] ${String(err)}`);
        void vscode.window.showErrorMessage(l10n.t('Batch operation failed: {0}', err instanceof Error ? err.message : String(err)));
      }
    }
  }

  async pushBatch(): Promise<void> {
    const batch = this.batch;
    const repo = this.repoInfo;
    if (!batch) return;
    if (!repo) {
      this.handleBatchError(new BatchError('NO_REPO'));
      return;
    }
    try {
      const url = await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: l10n.t('Pushing branch {0}…', batch.branch) },
        () => pushAndOpenPr(repo, batch),
      );
      await vscode.env.openExternal(vscode.Uri.parse(url));
    } catch (err) {
      this.handleBatchError(err);
    }
  }

  private handleBatchError(err: unknown): void {
    if (err instanceof BatchError) {
      const map: Record<string, string> = {
        DIRTY: l10n.t('The repository has uncommitted changes. Commit or stash them first.'),
        DETACHED: l10n.t('HEAD is detached. Check out a branch first.'),
        BRANCH_EXISTS: l10n.t('A branch with that name already exists.'),
        BAD_BASE: l10n.t('The base ref for the new branch could not be resolved.'),
        BAD_BRANCH_NAME: l10n.t('The branch name produced by the template is not a valid git branch name.'),
        COPY_FAILED: l10n.t('Copying files failed; the batch was rolled back.'),
        UNTRUSTED: l10n.t('Workspace is not trusted; git operations are disabled.'),
        NO_REPO: l10n.t('No osu! wiki repository found. Open a clone of ppy/osu-wiki or set osu-wiki-helper.repoPath.'),
        NOT_ON_BRANCH: l10n.t('The batch branch is not checked out.'),
        NO_ORIGIN: l10n.t('This repository has no "origin" remote to push to.'),
        NO_GITHUB: l10n.t('The branch was pushed, but origin is not a GitHub repository; open the pull request manually.'),
      };
      const message = map[err.code];
      if (message) {
        void vscode.window.showErrorMessage(message);
      } else {
        this.output.appendLine(`[batch] ${err.code}: ${err.message}`);
        void vscode.window.showErrorMessage(l10n.t('Batch operation failed: {0}', err.message));
      }
      return;
    }
    this.output.appendLine(`[batch] ${String(err)}`);
    void vscode.window.showErrorMessage(l10n.t('Batch operation failed: {0}', err instanceof Error ? err.message : String(err)));
  }

  // ------------------------------------------------------------------ config

  private onConfigChanged(event: vscode.ConfigurationChangeEvent): void {
    if (!event.affectsConfiguration('osu-wiki-helper')) return;
    this.cachedSettings = undefined;

    const needsReload = [
      'osu-wiki-helper.locale',
      'osu-wiki-helper.dataSource',
      'osu-wiki-helper.repoPath',
      'osu-wiki-helper.statusUrl',
      'osu-wiki-helper.baseRef',
      'osu-wiki-helper.translationWordsPerHour',
      'osu-wiki-helper.reviewWordsPerHour',
      'osu-wiki-helper.updateMinutesPerWord',
      'osu-wiki-helper.cleanupMinutesPerLine',
    ].some((key) => event.affectsConfiguration(key));

    if (needsReload) {
      void this.load(true);
    } else {
      this.updateContextKeys();
      this.refreshMessages();
      this.statusTree.fire(undefined);
      this.batchTree.fire(undefined);
    }
  }

  // ------------------------------------------------------------------ command argument helpers

  private articleFromArg(arg: unknown): Article | undefined {
    if (!arg || typeof arg !== 'object') return undefined;
    const obj = arg as { type?: string; article?: Article };
    if (obj.type === 'article' && obj.article) return obj.article;
    if (obj.article) return obj.article;
    if (isArticle(arg)) return arg;
    return undefined;
  }

  async commandOpenInEditor(arg: unknown): Promise<void> {
    const obj = arg as { type?: string; article?: Article; item?: SelectedArticle } | undefined;
    if (obj?.type === 'article' && obj.article) return this.openArticle(obj.article);
    if (obj?.type === 'selected' && obj.item) return this.openSelected(obj.item);
    if (obj?.type === 'batchOpen' && obj.item) return this.openSelected(obj.item);
    const direct = this.articleFromArg(arg);
    if (direct) return this.openArticle(direct);
    if (obj && obj.item && 'targetGitPath' in obj.item) return this.openSelected(obj.item);
  }

  async commandOpenSource(arg: unknown): Promise<void> {
    const obj = arg as { article?: Article; item?: { sourceGitPath?: string } } | undefined;
    const path = obj?.article?.sourceGitPath ?? obj?.item?.sourceGitPath;
    if (path) await this.openSourcePath(path);
  }

  async commandOpenWebPage(arg: unknown): Promise<void> {
    const article = this.articleFromArg(arg);
    if (article) await this.openWebPage(article);
  }

  async commandOpenDiff(arg: unknown): Promise<void> {
    const article = this.articleFromArg(arg);
    if (article) await this.openDiff(article);
  }

  async commandOpenOsuWikiDiffPage(arg: unknown): Promise<void> {
    const obj = arg as { article?: Article; item?: { diffUrl?: string } } | undefined;
    const url = obj?.article?.diffUrl ?? obj?.item?.diffUrl;
    await this.openDiffUrl(url);
  }

  async commandCopyPath(arg: unknown): Promise<void> {
    const obj = arg as { article?: Article; item?: { targetGitPath?: string } } | undefined;
    const path = obj?.article?.targetGitPath ?? obj?.item?.targetGitPath;
    if (path) await this.copyText(path);
  }

  commandToggleSelect(arg: unknown): void {
    const article = this.articleFromArg(arg);
    if (article) this.toggleSelectArticle(article);
  }

  commandRemoveSelection(arg: unknown): void {
    const obj = arg as { item?: { key?: string }; key?: string } | undefined;
    const key = obj?.item?.key ?? obj?.key;
    if (key) this.removeSelection(key);
  }

  async commandOpenBatchFile(arg: unknown): Promise<void> {
    const obj = arg as { item?: { targetGitPath?: string }; targetGitPath?: string } | undefined;
    const path = obj?.item?.targetGitPath ?? obj?.targetGitPath;
    if (path) await this.openBatchFileByPath(path);
  }
}

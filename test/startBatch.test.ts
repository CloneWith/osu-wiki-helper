import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Article, StatusReport } from '../src/model/types';

const h = vi.hoisted(() => {
  class Emitter<T> {
    private readonly listeners = new Set<(event: T) => void>();
    readonly event = (listener: (event: T) => void) => {
      this.listeners.add(listener);
      return {
        dispose: () => {
          this.listeners.delete(listener);
        },
      };
    };
    fire(data?: T): void {
      for (const listener of [...this.listeners]) listener(data as T);
    }
    dispose(): void {
      this.listeners.clear();
    }
  }

  const state = {
    config: {} as Record<string, unknown>,
    inputResult: undefined as string | undefined,
    inputOptions: undefined as { title?: string; prompt?: string; placeHolder?: string; validateInput?: (value: string) => Promise<string | undefined> | string | undefined } | undefined,
    inputCalls: 0,
    infoMessages: [] as string[],
    warningMessages: [] as unknown[],
    errorMessages: [] as string[],
  };

  return { Emitter, state };
});

vi.mock('vscode', () => {
  class MarkdownString {
    value = '';
    supportThemeIcons = false;
    appendMarkdown(text: string): this {
      this.value += text;
      return this;
    }
  }
  class ThemeIcon {
    constructor(readonly id: string) {}
  }
  class TreeItem {
    description?: string;
    tooltip?: unknown;
    iconPath?: unknown;
    command?: unknown;
    contextValue?: string;
    checkboxState?: unknown;
    constructor(
      readonly label: string,
      readonly collapsibleState?: number,
    ) {}
  }
  const disposable = { dispose: () => undefined };
  return {
    EventEmitter: h.Emitter,
    MarkdownString,
    ThemeIcon,
    TreeItem,
    TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
    TreeItemCheckboxState: { Unchecked: 0, Checked: 1 },
    ProgressLocation: { Window: 10, Notification: 15 },
    ConfigurationTarget: { Global: 1 },
    l10n: {
      t: (message: string, ...args: unknown[]) => message.replace(/\{(\d+)\}/g, (_, i: string) => String(args[Number(i)] ?? '')),
    },
    Uri: { parse: (value: string) => ({ toString: () => value }), file: (value: string) => ({ fsPath: value, toString: () => value }) },
    env: { language: 'en', openExternal: async () => true },
    commands: { executeCommand: async () => undefined },
    workspace: {
      isTrusted: true,
      workspaceFolders: [{ uri: { fsPath: 'C:/fake-wiki-clone' } }],
      getConfiguration: () => ({
        get: (key: string, defaultValue?: unknown) => (key in h.state.config ? h.state.config[key] : defaultValue),
        update: async () => undefined,
      }),
      onDidChangeConfiguration: () => disposable,
      registerTextDocumentContentProvider: () => disposable,
    },
    window: {
      createOutputChannel: () => ({ appendLine: () => undefined, dispose: () => undefined }),
      setStatusBarMessage: () => disposable,
      showInputBox: async (options: typeof h.state.inputOptions) => {
        h.state.inputCalls++;
        h.state.inputOptions = options;
        return h.state.inputResult;
      },
      showInformationMessage: async (message: string) => {
        h.state.infoMessages.push(message);
        return undefined;
      },
      showWarningMessage: async (...args: unknown[]) => {
        h.state.warningMessages.push(args);
        return undefined;
      },
      showErrorMessage: async (message: string) => {
        h.state.errorMessages.push(message);
        return undefined;
      },
      withProgress: async (_options: unknown, task: (progress: unknown, token: { onCancellationRequested: () => { dispose: () => void } }) => Promise<unknown>) =>
        task({ report: () => undefined }, { onCancellationRequested: () => ({ dispose: () => undefined }) }),
    },
  };
});

const repoMock = vi.hoisted(() => ({
  repo: {
    root: 'C:/fake-wiki-clone',
    remotes: [],
    diffRef: 'master',
    batchRef: 'master',
    isShallow: false,
    currentBranch: 'master' as string | null,
    detached: false,
    dirty: false,
  },
}));
vi.mock('../src/git/repo', () => ({ detectWikiRepo: vi.fn(async () => repoMock.repo) }));

const localMock = vi.hoisted(() => ({ loadLocalReport: vi.fn() }));
vi.mock('../src/sources/local', () => ({ loadLocalReport: localMock.loadLocalReport }));
vi.mock('../src/sources/remote', () => ({ loadRemoteReport: vi.fn() }));

const batchMock = vi.hoisted(() => ({
  planBatch: vi.fn(),
  executeBatch: vi.fn(),
  branchExists: vi.fn(async () => false),
}));
vi.mock('../src/git/batch', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/git/batch')>();
  return {
    ...actual,
    planBatch: batchMock.planBatch,
    executeBatch: batchMock.executeBatch,
    branchExists: batchMock.branchExists,
  };
});

import { Controller } from '../src/controller';

const ARTICLE: Article = {
  key: 'zh|missing|Foo',
  locale: 'zh',
  section: 'missing',
  kind: 'translate',
  articlePath: 'Foo',
  targetGitPath: 'wiki/Foo/zh.md',
  sourceGitPath: 'wiki/Foo/en.md',
  prs: [],
  estimate: null,
  workloadInput: { kind: 'translate', words: 10 } as never,
  source: 'local',
};

const REPORT: StatusReport = {
  locale: 'zh',
  source: 'local',
  fetchedAt: 1,
  sections: [{ id: 'missing', articles: [ARTICLE] }],
};

function makePlan(branch: string) {
  return {
    locale: 'zh',
    branch,
    baseRef: 'master',
    baseCommit: 'a'.repeat(40),
    baseShort: 'aaaaaaa',
    createItems: [],
    skippedItems: [],
    openItems: [],
    totalMinutes: 0,
    shallow: false,
  };
}

function makeState(branch: string) {
  return {
    locale: 'zh',
    branch,
    baseRef: 'master',
    baseCommit: 'a'.repeat(40),
    baseShort: 'aaaaaaa',
    previousBranch: 'master',
    createdAt: Date.now(),
    created: [],
    skipped: [],
    open: [],
  };
}

async function makeReadyController(): Promise<Controller> {
  localMock.loadLocalReport.mockResolvedValue({ report: REPORT, statsDone: Promise.resolve() });
  const context = {
    workspaceState: { get: (_key: string, defaultValue?: unknown) => defaultValue, update: vi.fn(async () => undefined) },
    subscriptions: [],
  };
  const controller = new Controller(context as never);
  await controller.load(false);
  controller.setSelectedArticle(ARTICLE, true);
  return controller;
}

describe('Controller.startBatch branch-name input flow', () => {
  beforeEach(() => {
    h.state.config = {};
    h.state.inputResult = undefined;
    h.state.inputOptions = undefined;
    h.state.inputCalls = 0;
    h.state.infoMessages = [];
    h.state.warningMessages = [];
    h.state.errorMessages = [];
    localMock.loadLocalReport.mockReset();
    batchMock.planBatch.mockReset();
    batchMock.executeBatch.mockReset();
    batchMock.branchExists.mockReset();
    batchMock.branchExists.mockResolvedValue(false);
  });

  it('uses the configured template when the input box is left empty and skips any confirmation', async () => {
    batchMock.planBatch.mockImplementation(async (input: { branchName?: string }) => makePlan(input.branchName ?? 'translate/zh-20261226-1'));
    batchMock.executeBatch.mockResolvedValue(makeState('translate/zh-20261226-1'));
    const controller = await makeReadyController();
    h.state.inputResult = '';

    await controller.startBatch();

    expect(h.state.inputCalls).toBe(1);
    expect(h.state.inputOptions?.prompt).toMatch(/translate\/zh-/);
    expect(batchMock.planBatch).toHaveBeenCalledTimes(1);
    expect(batchMock.planBatch.mock.calls[0][0]).toMatchObject({
      locale: 'zh',
      branchTemplate: 'translate/{locale}-{date}-{count}',
      branchName: undefined,
    });
    expect(batchMock.executeBatch).toHaveBeenCalledTimes(1);
    expect(h.state.warningMessages).toHaveLength(0); // no modal confirmation any more
    expect(controller.getBatch()?.branch).toBe('translate/zh-20261226-1');
  });

  it('passes a typed branch name through verbatim without a confirmation dialog', async () => {
    batchMock.planBatch.mockResolvedValue(makePlan('feat/my-branch'));
    batchMock.executeBatch.mockResolvedValue(makeState('feat/my-branch'));
    const controller = await makeReadyController();
    h.state.inputResult = '  feat/my-branch  ';

    await controller.startBatch();

    expect(batchMock.planBatch.mock.calls[0][0]).toMatchObject({ branchName: 'feat/my-branch' });
    expect(batchMock.executeBatch).toHaveBeenCalledTimes(1);
    expect(h.state.warningMessages).toHaveLength(0);
    expect(controller.getBatch()?.branch).toBe('feat/my-branch');
  });

  it('does nothing when the input box is cancelled', async () => {
    const controller = await makeReadyController();
    h.state.inputResult = undefined;

    await controller.startBatch();

    expect(h.state.inputCalls).toBe(1);
    expect(batchMock.planBatch).not.toHaveBeenCalled();
    expect(batchMock.executeBatch).not.toHaveBeenCalled();
    expect(controller.getBatch()).toBeUndefined();
  });

  it('validates the typed name inline before submitting', async () => {
    const controller = await makeReadyController();
    await controller.startBatch();
    const validate = h.state.inputOptions?.validateInput;
    expect(validate).toBeTypeOf('function');

    expect(await validate!('')).toBeUndefined(); // blank is allowed -> template
    expect(await validate!('feature/x')).toBeUndefined();
    expect(await validate!('bad name')).toBe('Not a valid git branch name.');

    batchMock.branchExists.mockResolvedValue(true);
    expect(await validate!('feature/x')).toBe('A branch named "feature/x" already exists.');
  });
});

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { StatusReport } from '../src/model/types';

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
    progressCalls: 0,
    nonCancellableCalls: 0,
    activeProgress: 0,
    maxActiveProgress: 0,
    cancelCurrent: undefined as (() => void) | undefined,
    config: {} as Record<string, unknown>,
    statusBarMessages: [] as string[],
    remoteLoads: [] as Promise<StatusReport>[],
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
    Uri: { parse: (value: string) => ({ toString: () => value }), from: (value: unknown) => ({ toString: () => JSON.stringify(value) }) },
    env: { language: 'en', openExternal: async () => true },
    commands: { executeCommand: async () => undefined },
    workspace: {
      isTrusted: true,
      workspaceFolders: [{ uri: { fsPath: 'C:/not-a-wiki-clone' } }],
      getConfiguration: () => ({
        get: (key: string, defaultValue?: unknown) => (key in h.state.config ? h.state.config[key] : defaultValue),
        update: async (key: string, value: unknown) => {
          h.state.config[key] = value;
        },
      }),
      onDidChangeConfiguration: () => disposable,
      registerTextDocumentContentProvider: () => disposable,
    },
    window: {
      createOutputChannel: () => ({ appendLine: () => undefined, dispose: () => undefined }),
      setStatusBarMessage: (message: string) => {
        h.state.statusBarMessages.push(message);
        return disposable;
      },
      withProgress: (options: { cancellable?: boolean }, task: (progress: unknown, token: unknown) => Promise<unknown>) => {
        return new Promise((resolve, reject) => {
          h.state.progressCalls++;
          if (options.cancellable !== true) h.state.nonCancellableCalls++;
          h.state.activeProgress++;
          h.state.maxActiveProgress = Math.max(h.state.maxActiveProgress, h.state.activeProgress);
          const listeners = new Set<() => void>();
          let cancelled = false;
          const token = {
            get isCancellationRequested() {
              return cancelled;
            },
            onCancellationRequested(listener: () => void) {
              listeners.add(listener);
              return {
                dispose: () => {
                  listeners.delete(listener);
                },
              };
            },
          };
          h.state.cancelCurrent = () => {
            if (cancelled) return;
            cancelled = true;
            for (const listener of [...listeners]) listener();
          };
          Promise.resolve()
            .then(() => task({ report: () => undefined }, token))
            .then(
              (value) => resolve(value),
              (err) => reject(err),
            )
            .finally(() => {
              h.state.activeProgress--;
            });
        });
      },
    },
  };
});

const remoteMock = vi.hoisted(() => ({ loadRemoteReport: vi.fn() }));
vi.mock('../src/sources/remote', () => ({ loadRemoteReport: remoteMock.loadRemoteReport }));
vi.mock('../src/sources/local', () => ({ loadLocalReport: vi.fn() }));
vi.mock('../src/git/repo', () => ({ detectWikiRepo: vi.fn(async () => null) }));

import { Controller } from '../src/controller';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const REPORT: StatusReport = { locale: 'zh', source: 'remote', fetchedAt: 1, sections: [] };

function makeController(): Controller {
  const context = {
    workspaceState: { get: (_key: string, defaultValue?: unknown) => defaultValue, update: vi.fn(async () => undefined) },
    subscriptions: [],
  };
  return new Controller(context as never);
}

describe('Controller load lifecycle', () => {
  beforeEach(() => {
    h.state.progressCalls = 0;
    h.state.nonCancellableCalls = 0;
    h.state.activeProgress = 0;
    h.state.maxActiveProgress = 0;
    h.state.cancelCurrent = undefined;
    h.state.config = {};
    h.state.statusBarMessages = [];
    remoteMock.loadRemoteReport.mockReset();
  });

  it('shows a cancellable single progress notification and stores the report', async () => {
    remoteMock.loadRemoteReport.mockResolvedValue(REPORT);
    const controller = makeController();
    await controller.load(false);

    expect(controller.getReport()).toBe(REPORT);
    expect(controller.isLoading()).toBe(false);
    expect(controller.isLoadCancelled()).toBe(false);
    expect(h.state.progressCalls).toBe(1);
    expect(h.state.nonCancellableCalls).toBe(0);
    expect(h.state.activeProgress).toBe(0);
  });

  it('cancelling the notification stops waiting and offers a retry node', async () => {
    const pending = deferred<StatusReport>();
    remoteMock.loadRemoteReport.mockReturnValue(pending.promise);
    const controller = makeController();

    const loading = controller.load(false);
    await vi.waitFor(() => expect(h.state.cancelCurrent).toBeTypeOf('function'));
    expect(controller.isLoading()).toBe(true);

    h.state.cancelCurrent!();
    await loading;

    expect(controller.getReport()).toBeUndefined();
    expect(controller.isLoadCancelled()).toBe(true);
    expect(controller.isLoading()).toBe(false);
    expect(h.state.activeProgress).toBe(0);

    const nodes = controller.statusTree.getChildren() as Array<{ type: string; label?: string }>;
    expect(nodes[0].type).toBe('message');
    expect(nodes[0].label).toBe('Loading cancelled.');

    // A late response from the abandoned request must not populate the view.
    pending.resolve(REPORT);
    await pending.promise;
    await Promise.resolve();
    expect(controller.getReport()).toBeUndefined();
  });

  it('keeps the previous report when a refresh is cancelled', async () => {
    remoteMock.loadRemoteReport.mockResolvedValueOnce(REPORT);
    const controller = makeController();
    await controller.load(false);

    const pending = deferred<StatusReport>();
    remoteMock.loadRemoteReport.mockReturnValueOnce(pending.promise);
    const refreshing = controller.load(true);
    await vi.waitFor(() => expect(h.state.progressCalls).toBe(2));

    h.state.cancelCurrent!();
    await refreshing;
    expect(controller.getReport()).toBe(REPORT);
    expect(controller.isLoadCancelled()).toBe(true);
    expect(h.state.statusBarMessages).toContain('Loading cancelled.');
  });

  it('never runs two progress notifications at once and coalesces rapid reloads', async () => {
    const first = deferred<StatusReport>();
    const second = deferred<StatusReport>();
    remoteMock.loadRemoteReport.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const controller = makeController();

    const p0 = controller.load(false);
    await vi.waitFor(() => expect(remoteMock.loadRemoteReport).toHaveBeenCalledTimes(1));

    // Simulate several rapid settings changes while the first load is in flight.
    const p1 = controller.load(true);
    const p2 = controller.load(true);
    const p3 = controller.load(true);

    await vi.waitFor(() => expect(remoteMock.loadRemoteReport).toHaveBeenCalledTimes(2));
    expect(h.state.maxActiveProgress).toBe(1);
    expect(h.state.activeProgress).toBe(1);

    second.resolve(REPORT);
    await Promise.all([p0, p1, p2, p3]);

    expect(controller.getReport()).toBe(REPORT);
    expect(h.state.maxActiveProgress).toBe(1);
    expect(h.state.progressCalls).toBe(2); // the three queued reloads collapsed into one
    expect(h.state.activeProgress).toBe(0);
    expect(controller.isLoading()).toBe(false);
  });
});

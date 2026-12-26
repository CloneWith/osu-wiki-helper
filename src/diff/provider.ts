import * as vscode from 'vscode';

export const DIFF_SCHEME = 'osu-wiki-diff';

/**
 * Feeds the read-only virtual documents shown by `vscode.diff`.
 * Contents live in memory only and are capped to the most recent entries.
 */
export class DiffContentProvider implements vscode.TextDocumentContentProvider, vscode.Disposable {
  private readonly contents = new Map<string, string>();
  private readonly order: string[] = [];
  private seq = 0;

  provideTextDocumentContent(uri: vscode.Uri): string {
    return this.contents.get(uri.toString()) ?? '';
  }

  createUri(kind: 'old' | 'new', name: string, content: string): vscode.Uri {
    const token = `${Date.now().toString(36)}-${++this.seq}`;
    const uri = vscode.Uri.from({ scheme: DIFF_SCHEME, path: `/${kind}/${name}`, query: `v=${token}` });
    const key = uri.toString();
    this.contents.set(key, content);
    this.order.push(key);
    while (this.order.length > 100) {
      const oldest = this.order.shift();
      if (oldest !== undefined) this.contents.delete(oldest);
    }
    return uri;
  }

  dispose(): void {
    this.contents.clear();
    this.order.length = 0;
  }
}

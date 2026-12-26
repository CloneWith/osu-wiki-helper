import * as vscode from 'vscode';
import { Controller } from './controller';

export function activate(context: vscode.ExtensionContext): void {
  const controller = new Controller(context);
  controller.attachViews();

  const register = (id: string, handler: (...args: unknown[]) => unknown): void => {
    context.subscriptions.push(vscode.commands.registerCommand(id, handler));
  };

  register('osu-wiki-helper.refresh', () => controller.refresh());
  register('osu-wiki-helper.selectLocale', () => controller.chooseLocale());
  register('osu-wiki-helper.setSort', () => controller.chooseSort());
  register('osu-wiki-helper.dateFormat.relative', () => controller.setDateFormat('relative'));
  register('osu-wiki-helper.dateFormat.relative.checked', () => controller.setDateFormat('relative'));
  register('osu-wiki-helper.dateFormat.absolute', () => controller.setDateFormat('absolute'));
  register('osu-wiki-helper.dateFormat.absolute.checked', () => controller.setDateFormat('absolute'));
  register('osu-wiki-helper.showDate.on', () => controller.toggleShowDate());
  register('osu-wiki-helper.showDate.off', () => controller.toggleShowDate());
  register('osu-wiki-helper.showWorkTime.on', () => controller.toggleShowWorkTime());
  register('osu-wiki-helper.showWorkTime.off', () => controller.toggleShowWorkTime());
  register('osu-wiki-helper.showWorkload.on', () => controller.toggleShowWorkload());
  register('osu-wiki-helper.showWorkload.off', () => controller.toggleShowWorkload());
  register('osu-wiki-helper.openWebPage', (arg) => controller.commandOpenWebPage(arg));
  register('osu-wiki-helper.openDiff', (arg) => controller.commandOpenDiff(arg));
  register('osu-wiki-helper.openSource', (arg) => controller.commandOpenSource(arg));
  register('osu-wiki-helper.openInEditor', (arg) => controller.commandOpenInEditor(arg));
  register('osu-wiki-helper.openOsuWikiDiffPage', (arg) => controller.commandOpenOsuWikiDiffPage(arg));
  register('osu-wiki-helper.copyPath', (arg) => controller.commandCopyPath(arg));
  register('osu-wiki-helper.toggleSelect', (arg) => controller.commandToggleSelect(arg));
  register('osu-wiki-helper.removeSelection', (arg) => controller.commandRemoveSelection(arg));
  register('osu-wiki-helper.clearSelection', () => controller.clearSelection());
  register('osu-wiki-helper.startBatch', () => controller.startBatch());
  register('osu-wiki-helper.cancelBatch', () => controller.undoBatch());
  register('osu-wiki-helper.pushAndOpenPr', () => controller.pushBatch());
  register('osu-wiki-helper.openBatchFile', (arg) => controller.commandOpenBatchFile(arg));
  register('osu-wiki-helper.openSettings', () => controller.openSettings());

  context.subscriptions.push({ dispose: () => controller.dispose() });
}

export function deactivate(): void {
  // Nothing to clean up: everything is disposed through context.subscriptions.
}

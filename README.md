# osu! wiki Helper

osu! wiki status at a glance, *just in VS Code*.

Track [osu! wiki](https://github.com/ppy/osu-wiki)'s translation status in the VS Code sidebar and run a one-click Git workflow for translation batches.

## Features

- Status overview
  - Show all entries that require attention (outdated translations, cleanup needed, no native review, etc.)
  - Estimate update effort for each item (estimated time, size label)
  - Shortcuts to the GitHub source file and the osu! wiki page
  - Get status from a local clone or the osu.wiki status site
- Translation plan
  - Select multiple planned updates and get total stats
  - Create a new branch in one click and a few keystrokes
- Customization (in menus or extension settings)
  - Article item sorting method (by path, date or workload, in ascending or descending order)
  - Branch name template
  - Workload estimation model

## Requirements

- VS Code `1.96.0` or newer.
- Local repository features (local data source, EN diffs, batches) need a **full clone** of [ppy/osu-wiki](https://github.com/ppy/osu-wiki) on disk and `git` available on `PATH`.
- Workspace Trust: in an untrusted workspace, this extension won't read the local repo for wiki status.

## Typical workflow

1. Open your `osu-wiki` clone in VS Code and click the icon in the Activity Bar.
2. Tick the articles you want to translate in the **Translation Status** view.
3. Switch to the **Translation Batch** view or run `Create translation branch`: enter a branch name (or leave it empty to use the template) and press Enter.
4. The extension switches to the new branch and opens the first newly created file.
5. Make your changes, commit and push the branch.
6. When done, run `Push and open PR`, review the GitHub compare page and create the pull request.
7. To abandon a batch, run `Undo batch` (allowed while there are no new commits and the created files are unedited).

## Development

```bash
pnpm install
pnpm run build      # bundle with esbuild into dist/extension.js
pnpm test           # run all tests
pnpm run typecheck  # tsc --noEmit
pnpm run check:l10n # verify l10n references
pnpm run package    # vsce package --no-dependencies -> osu-wiki-helper-<version>.vsix
```

The launch profile (namely `Run Extension`) can be used to test the extension locally. You can also install a built `.vsix` via the Command Palette → `Extensions: Install from VSIX...`.

## Credits

- [Lucide](https://lucide.dev): For some of the icons used in this extension.
- [osu-wiki status tracker](https://osu.wiki) (source [`cl8n/osu-wiki-status`](https://github.com/cl8n/osu-wiki-status)): Where this extension's initial idea comes from.

## License

MIT, see `LICENSE` for details.

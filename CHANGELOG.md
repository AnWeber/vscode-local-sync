# Changelog

## 1.4.0

### Features

- WSL support: extensions are backed up per environment (`extensions.local.json`, `extensions.wsl.json`). A backup from any window writes both lists, restore uses the list of the current window. The existing `extension.json` is still used as fallback for the local restore.
- new setting `local-sync.wslPath` (home folder of the WSL user as UNC path). If empty, it is derived from `local-sync.backupPath` when it points into a WSL home folder.
- changes of `extensions.json` (local and WSL) trigger a debounced extension backup

### Fixes

- fix file watcher glob (unbalanced braces) so changes of settings, keybindings and snippets are detected reliably
- fix `local-sync.ignoreSettings`, which was never applied
- lock file is always released and stale locks (older than 60s) are taken over
- backups and restores wait for a lock held by another window instead of being dropped
- extension ids are compared case-insensitively and extensions are installed/removed sequentially
- no error log if a file to read does not exist

### Maintenance

- update all dependencies (TypeScript 6, ESLint 10, esbuild 0.28, comment-json 5)
- simplify ESLint config to `recommendedTypeChecked` and `stylisticTypeChecked`
- remove `lockfile-lint`
- use `npm ci` and current action versions in the GitHub workflows

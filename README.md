# local-sync

sync your settings to a local directory

## Features

- sync settings, extensions, keybindings and snippets in a local folder

> share this local folder using [.dotfiles](https://www.atlassian.com/git/tutorials/dotfiles) between machines

## Setup

- set setting `local-sync.backupPath` to your sync folder

### WSL

Extensions are backed up per environment: `extensions.local.json` and `extensions.wsl.json`. A backup from any window (local or WSL) writes both lists, restore uses the list of the current window.

To read the extensions installed in WSL, the home folder of your WSL user must be known. It is derived from `local-sync.backupPath` if that points into a WSL home (e.g. `\\wsl.localhost\Ubuntu\home\user\.dotfiles`), otherwise set `local-sync.wslPath` (e.g. `\\wsl.localhost\Ubuntu\home\user`).


## commands

- `local-sync.backup`: backup your settings to sync folder
- `local-sync.restore`: restore your settings from sync folder


## License
[MIT License](LICENSE)
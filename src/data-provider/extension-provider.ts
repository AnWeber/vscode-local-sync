import * as vscode from 'vscode';
import { logger } from '../initOutputChannel';
import { DataOptions, DataProvider } from './data-provider';
import { readJsonContent, writeJsonContent } from '../file.utils';
import { getConfigSetting } from '../config';
import { getWslExtensionsFile } from '../wsl';

interface Extension extends vscode.Extension<unknown> {
  packageJSON: {
    isBuiltin: boolean;
    publisher: string;
    name: string;
    version: string;
  };
}

export const ExtensionProviderId = 'extensions';

type Target = 'local' | 'wsl';

interface ExtensionSource {
  target: Target;
  /** extensions.json of the environment */
  file: vscode.Uri;
  /** the environment is the one this extension host is running in */
  own: boolean;
}

export class ExtensionProvider implements DataProvider {
  readonly id = ExtensionProviderId;
  #extensionsFile: vscode.Uri;
  #extensionKind: vscode.ExtensionKind;

  constructor(extensionsFile: vscode.Uri, extensionKind: vscode.ExtensionKind) {
    this.#extensionsFile = extensionsFile;
    this.#extensionKind = extensionKind;
  }

  /**
   * returns all extension.json files of the environments, that can be read by this extension host.
   *
   * - extension host is local (kind ui): local extensions and, if reachable via UNC path, the WSL extensions
   * - extension host is in WSL (kind workspace): only WSL extensions
   */
  public getSources(backupPath: vscode.Uri | undefined): Array<ExtensionSource> {
    const remoteName = vscode.env.remoteName;
    const sources: Array<ExtensionSource> = [];
    if (this.#extensionKind === vscode.ExtensionKind.UI) {
      sources.push({ target: 'local', file: this.#extensionsFile, own: true });
      const wslFile = getWslExtensionsFile(backupPath);
      if (wslFile) {
        sources.push({ target: 'wsl', file: wslFile, own: false });
      }
    } else if (!remoteName) {
      sources.push({ target: 'local', file: this.#extensionsFile, own: true });
    } else if (remoteName === 'wsl') {
      sources.push({ target: 'wsl', file: this.#extensionsFile, own: true });
    }
    return sources;
  }

  /** all extensions.json files that should be watched for changes */
  public getWatchFiles(backupPath: vscode.Uri | undefined): Array<vscode.Uri> {
    return this.getSources(backupPath).map(s => s.file);
  }

  public async backup({ path, dryRun }: DataOptions): Promise<void> {
    for (const source of this.getSources(path)) {
      const installed = await this.getInstalledExtensions(source);
      if (!installed) {
        logger.warn(`extensions backup (${source.target}) skipped, no extensions found in ${source.file.fsPath}`);
        continue;
      }
      const extensions = this.filterIgnoredExtensions(installed).sort();
      logger.info(`extensions backup (${source.target})`, extensions);
      if (!dryRun) {
        await writeJsonContent(this.getFilepath(path, source.target), extensions);
      }
    }
  }

  private async getInstalledExtensions(source: ExtensionSource): Promise<Array<string> | undefined> {
    const extensions = await readJsonContent<Array<VSCodeExtensionsJSON>>(source.file);

    if (Array.isArray(extensions) && extensions.length > 0) {
      return extensions.map(ext => ext.identifier.id).filter(id => !!id);
    }
    if (source.own) {
      return vscode.extensions.all
        .filter((ext: Extension) => !ext.packageJSON.isBuiltin)
        .map((ext: Extension) => `${ext.packageJSON.publisher}.${ext.packageJSON.name}`);
    }
    return undefined;
  }

  private getFilepath(path: vscode.Uri, target: Target) {
    return vscode.Uri.joinPath(path, `extensions.${target}.json`);
  }

  private async readBackup(path: vscode.Uri, target: Target): Promise<Array<string> | undefined> {
    const extensions = await readJsonContent<Array<string>>(this.getFilepath(path, target));
    if (extensions) {
      return extensions;
    }
    if (target === 'local') {
      // backup file name before wsl support
      return readJsonContent<Array<string>>(vscode.Uri.joinPath(path, 'extension.json'));
    }
    return undefined;
  }

  private get shouldRemoveExtensions(): boolean {
    return !!getConfigSetting().get<boolean>('removeExtensions');
  }

  private filterIgnoredExtensions(extensions: Array<string> | undefined): Array<string> {
    const ignoredExtensions = (getConfigSetting().get<Array<string>>('ignoreExtensions') ?? []).map(ext =>
      ext.toLowerCase().trim()
    );
    return (extensions ?? []).filter(ext => !ignoredExtensions.includes(ext.toLowerCase()));
  }

  /** environment of the current window */
  private getCurrentTarget(): Target | undefined {
    const remoteName = vscode.env.remoteName;
    if (!remoteName) {
      return 'local';
    }
    if (remoteName === 'wsl') {
      return 'wsl';
    }
    return undefined;
  }

  public async restore({ path, dryRun }: DataOptions): Promise<void> {
    const target = this.getCurrentTarget();
    if (!target) {
      logger.info(`extensions restore skipped, remote ${vscode.env.remoteName ?? ''} is not supported`);
      return;
    }
    const source = this.getSources(path).find(s => s.target === target);
    if (!source) {
      logger.warn(
        `extensions restore (${target}) skipped, installed extensions are not accessible. Set local-sync.wslPath`
      );
      return;
    }
    const backup = await this.readBackup(path, target);
    if (!backup) {
      logger.info(`extensions restore (${target}) skipped, no backup found`);
      return;
    }
    const installed = await this.getInstalledExtensions(source);
    if (!installed) {
      logger.warn(`extensions restore (${target}) skipped, could not read installed extensions`);
      return;
    }

    const extensions = this.filterIgnoredExtensions(backup);
    const installedExtensions = this.filterIgnoredExtensions(installed);
    const extensionsLower = new Set(extensions.map(ext => ext.toLowerCase()));
    const installedLower = new Set(installedExtensions.map(ext => ext.toLowerCase()));

    const missingExtensions = extensions.filter(ext => !installedLower.has(ext.toLowerCase()));
    const deletedExtensions = this.shouldRemoveExtensions
      ? installedExtensions.filter(ext => !extensionsLower.has(ext.toLowerCase()))
      : [];
    logger.info(`extensions restore (${target})`, missingExtensions, ' deleted:', deletedExtensions);
    if (!dryRun) {
      for (const ext of missingExtensions) {
        await this.installExtension(ext);
      }
      for (const ext of deletedExtensions) {
        await this.deleteExtension(ext);
      }
    }
  }

  private async installExtension(ext: string) {
    try {
      await vscode.commands.executeCommand('workbench.extensions.installExtension', ext);
      logger.info(`extension ${ext} installed`);
    } catch (err) {
      logger.error(`extension ${ext} failed to install`, err);
    }
  }

  private async deleteExtension(ext: string) {
    try {
      await vscode.commands.executeCommand('workbench.extensions.uninstallExtension', ext);
      logger.info(`extension ${ext} deleted`);
    } catch (err) {
      logger.error(`extension ${ext} failed to delete`, err);
    }
  }
}

export interface VSCodeExtensionsJSON {
  identifier: {
    id: string;
    uuid: string;
  };
  version: string;
}

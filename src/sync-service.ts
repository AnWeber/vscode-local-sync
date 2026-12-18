import * as vscode from 'vscode';
import * as provider from './data-provider';
import { logger } from './initOutputChannel';

const LOCK_RETRIES = 10;
const LOCK_RETRY_DELAY = 500;
const LOCK_STALE_AFTER = 60_000;

export class SyncService {
  #userFolder: vscode.Uri;
  #dataProviders: Array<provider.DataProvider>;
  #extensionProvider: provider.ExtensionProvider;

  #isRestoring = false;

  backupTimer?: NodeJS.Timeout;
  extensionBackupTimer?: NodeJS.Timeout;
  private backupDebounced = () => {
    if (this.#isRestoring) {
      return;
    }
    clearTimeout(this.backupTimer);
    this.backupTimer = setTimeout(() => {
      void this.backup();
    }, 300);
  };

  // extensions.json is written after the extension change event, so wait a bit before reading it
  private extensionBackupDebounced = () => {
    if (this.#isRestoring) {
      return;
    }
    clearTimeout(this.extensionBackupTimer);
    this.extensionBackupTimer = setTimeout(() => {
      void this.backup({ providerId: provider.ExtensionProviderId });
    }, 2000);
  };

  constructor(context: vscode.ExtensionContext) {
    const extensionsFile = vscode.Uri.joinPath(context.extensionUri, '..', 'extensions.json');
    this.#userFolder = this.getUserfolder(context);
    this.#extensionProvider = new provider.ExtensionProvider(extensionsFile, context.extension.extensionKind);
    this.#dataProviders = [
      new provider.SettingsProvider(),
      new provider.KeybindingsProvider(),
      new provider.SnippetsProvider(),
      this.#extensionProvider,
    ];
  }

  public backupPath: vscode.Uri | undefined;

  public async backup(options?: { providerId?: string; dryRun?: boolean }): Promise<void> {
    if (this.#isRestoring) {
      logger.debug('backup prevented because restore is running');
      return;
    }
    logger.debug('backup started');
    try {
      await this.runWithLock(async path => {
        for (const provider of this.getDataProviders(options?.providerId)) {
          logger.debug(`provider ${provider.id} backup started`);
          await provider.backup({
            path,
            userFolder: this.#userFolder,
            dryRun: !!options?.dryRun,
          });
          logger.debug(`provider ${provider.id} backup finished`);
        }
      });
    } catch (err) {
      logger.error('unhandled error in backup', err);
    } finally {
      logger.debug('backup finished');
    }
  }

  private getDataProviders(providerId: string | undefined) {
    if (providerId) {
      return this.#dataProviders.filter(d => d.id === providerId);
    }
    return this.#dataProviders;
  }

  public async restore(options?: { providerId?: string; dryRun?: boolean }): Promise<void> {
    if (this.#isRestoring) {
      logger.debug('restore prevented because restore is running');
      return;
    }
    logger.debug('restore started');
    this.#isRestoring = true;

    try {
      await this.runWithLock(async path => {
        if (!this.backupPath) {
          logger.warn('missing backup path setting');
          return;
        }
        for (const provider of this.getDataProviders(options?.providerId)) {
          logger.debug(`provider ${provider.id} restore started`);
          await provider.restore({
            path,
            userFolder: this.#userFolder,
            dryRun: !!options?.dryRun,
          });
          logger.debug(`provider ${provider.id} restore finished`);
        }
      });
    } catch (err) {
      logger.error('unhandled error in restore', err);
    } finally {
      this.#isRestoring = false;
      logger.debug('restore finished');
    }
  }

  private getUserfolder(context: vscode.ExtensionContext): vscode.Uri {
    if (process.env.VSCODE_PORTABLE) {
      const path = vscode.Uri.file(process.env.VSCODE_PORTABLE);
      return vscode.Uri.joinPath(path, 'user-data', 'User');
    } else {
      const path = vscode.Uri.joinPath(context.globalStorageUri, '..', '..', '..');
      return vscode.Uri.joinPath(path, 'User');
    }
  }

  public watchForChanges(): Array<vscode.Disposable> {
    const disposables: Array<vscode.Disposable> = [];

    const userWatcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(this.#userFolder, '{*.json,snippets/*.{json,code-snippets}}'),
      false,
      false,
      true
    );
    disposables.push(
      userWatcher.onDidCreate(() => {
        this.backupDebounced();
      }),
      userWatcher.onDidChange(() => {
        this.backupDebounced();
      }),
      userWatcher
    );

    // extensions.json of the local and (if reachable) the WSL installation
    for (const file of this.#extensionProvider.getWatchFiles(this.backupPath)) {
      const extensionsWatcher = vscode.workspace.createFileSystemWatcher(
        new vscode.RelativePattern(vscode.Uri.joinPath(file, '..'), 'extensions.json'),
        false,
        false,
        true
      );
      disposables.push(
        extensionsWatcher.onDidCreate(this.extensionBackupDebounced),
        extensionsWatcher.onDidChange(this.extensionBackupDebounced),
        extensionsWatcher
      );
    }

    disposables.push(
      vscode.extensions.onDidChange(() => {
        logger.info('Extensions changed');
        this.extensionBackupDebounced();
      })
    );
    return disposables;
  }

  private async acquireLock(lockUri: vscode.Uri): Promise<boolean> {
    for (let attempt = 0; attempt < LOCK_RETRIES; attempt++) {
      try {
        const stat = await vscode.workspace.fs.stat(lockUri);
        if (Date.now() - stat.mtime > LOCK_STALE_AFTER) {
          logger.warn('stale lock file found, taking over');
        } else {
          // locked by another window, try again later
          await new Promise<void>(resolve => setTimeout(resolve, LOCK_RETRY_DELAY));
          continue;
        }
      } catch {
        // lock file does not exist
      }
      try {
        await vscode.workspace.fs.writeFile(lockUri, new Uint8Array());
        return true;
      } catch (err) {
        logger.warn('lock file was not created', err);
        return false;
      }
    }
    logger.warn('lock file exists');
    return false;
  }

  private async runWithLock(action: (path: vscode.Uri) => Promise<void>) {
    if (!this.backupPath) {
      logger.warn('no backup path configured');
      return;
    }
    const lockUri = vscode.Uri.joinPath(this.backupPath, 'sync.lock');
    if (!(await this.acquireLock(lockUri))) {
      return;
    }
    try {
      await action(this.backupPath);
      // wait for 200ms before releasing lock
      await new Promise<void>(resolve => setTimeout(resolve, 200));
    } finally {
      try {
        await vscode.workspace.fs.delete(lockUri);
      } catch (err) {
        logger.error('lock file not deleted', err);
      }
    }
  }
}

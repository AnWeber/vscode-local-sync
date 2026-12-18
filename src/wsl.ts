import * as vscode from 'vscode';
import { getConfigSetting } from './config';

const wslUncPattern = /^\\\\(?:wsl\.localhost|wsl\$)\\[^\\]+\\home\\[^\\]+/i;

/**
 * Resolves the WSL home directory (as UNC path) from the host side (Windows).
 * Uses the setting `local-sync.wslPath` and falls back to the backupPath if it lives in a WSL home folder.
 */
export function getWslHome(backupPath: vscode.Uri | undefined): vscode.Uri | undefined {
  if (process.platform !== 'win32') {
    return undefined;
  }
  const configured = getConfigSetting().get<string>('wslPath');
  if (configured) {
    return vscode.Uri.file(configured);
  }
  const match = backupPath ? wslUncPattern.exec(backupPath.fsPath) : null;
  if (match) {
    return vscode.Uri.file(match[0]);
  }
  return undefined;
}

export function getWslServerFolder(): string {
  return vscode.env.appName.toLowerCase().includes('insiders') ? '.vscode-server-insiders' : '.vscode-server';
}

export function getWslExtensionsFile(backupPath: vscode.Uri | undefined): vscode.Uri | undefined {
  const home = getWslHome(backupPath);
  if (!home) {
    return undefined;
  }
  return vscode.Uri.joinPath(home, getWslServerFolder(), 'extensions', 'extensions.json');
}

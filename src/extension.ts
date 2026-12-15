import * as vscode from 'vscode';
import { AccountManager } from './services/accountManager';
import { AccountStore } from './services/accountStore';
import { StatusBarManager } from './views/statusBarManager';
import { AccountManagerWebviewProvider } from './views/webviewProvider';

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const store = new AccountStore(context);
  const manager = new AccountManager(context, store);
  const statusBar = new StatusBarManager();
  const webviewProvider = new AccountManagerWebviewProvider(context.extensionUri, manager);

  context.subscriptions.push(
    manager,
    statusBar,
    webviewProvider,
    manager.onDidChange((state) => statusBar.update(state)),
    vscode.window.registerWebviewViewProvider(
      AccountManagerWebviewProvider.viewType,
      webviewProvider,
      { webviewOptions: { retainContextWhenHidden: true } },
    ),
    vscode.commands.registerCommand('antigravityAccountManager.addAccount', () =>
      manager.addAccountViaOAuth(),
    ),
    vscode.commands.registerCommand('antigravityAccountManager.captureCurrent', () =>
      manager.captureCurrentAccount(),
    ),
    vscode.commands.registerCommand('antigravityAccountManager.refreshAllQuotas', () =>
      manager.refreshAllQuotas({ force: true }),
    ),
    vscode.commands.registerCommand('antigravityAccountManager.checkAllHealth', () =>
      manager.checkAllAccountsHealth(),
    ),
    vscode.commands.registerCommand('antigravityAccountManager.quickSwitch', () =>
      manager.showQuickSwitchPicker(),
    ),
    vscode.commands.registerCommand('antigravityAccountManager.openDashboard', () =>
      webviewProvider.openDashboardPanel(),
    ),
    vscode.commands.registerCommand('antigravityAccountManager.reloadWindow', () =>
      vscode.commands.executeCommand('workbench.action.reloadWindow'),
    ),
    vscode.commands.registerCommand('antigravityAccountManager.restoreRollback', () =>
      manager.restoreRollbackSession(),
    ),
    vscode.commands.registerCommand('antigravityAccountManager.importChromeProfiles', () =>
      manager.importFromChromeProfiles(),
    ),
    vscode.commands.registerCommand('antigravityAccountManager.bindWorkspaceAccount', () =>
      manager.bindWorkspaceAccount(),
    ),
    vscode.commands.registerCommand('antigravityAccountManager.exportAccounts', () =>
      manager.exportAccountsBackup(),
    ),
    vscode.commands.registerCommand('antigravityAccountManager.importAccounts', () =>
      manager.importAccountsBackup(),
    ),
    vscode.commands.registerCommand('antigravityAccountManager.cleanIdeCache', () =>
      manager.cleanIdeCache(),
    ),
  );

  statusBar.update(manager.getStatePayload());
  await manager.initialize();
  statusBar.update(manager.getStatePayload());
}

export function deactivate(): void {}

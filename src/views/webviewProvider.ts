import * as crypto from 'node:crypto';
import * as vscode from 'vscode';
import type {
  ExtensionToWebviewMessage,
  WebviewToExtensionMessage,
} from '../shared/types';
import type { AccountManager } from '../services/accountManager';
import { sanitizeHttpsUrl } from '../services/accountHealthService';

export class AccountManagerWebviewProvider
  implements vscode.WebviewViewProvider, vscode.Disposable
{
  public static readonly viewType = 'antigravityAccountManager.sidebar';

  private sidebarView?: vscode.WebviewView;
  private dashboardPanel?: vscode.WebviewPanel;
  private readonly sub: vscode.Disposable;

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly manager: AccountManager,
  ) {
    this.sub = this.manager.onDidChange((payload) => {
      this.postToAll({ type: 'state', payload });
    });
  }

  public dispose(): void {
    this.sub.dispose();
    this.dashboardPanel?.dispose();
  }

  public resolveWebviewView(webviewView: vscode.WebviewView): void {
    this.sidebarView = webviewView;
    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(this.extensionUri, 'dist')],
    };
    webviewView.webview.html = this.getHtml(webviewView.webview, 'sidebar');

    webviewView.webview.onDidReceiveMessage((msg: WebviewToExtensionMessage) => {
      void this.handleMessage(msg);
    });

    webviewView.onDidDispose(() => {
      if (this.sidebarView === webviewView) {
        this.sidebarView = undefined;
      }
    });
  }

  public openDashboardPanel(): void {
    if (this.dashboardPanel) {
      this.dashboardPanel.reveal(vscode.ViewColumn.One);
      return;
    }

    const panel = vscode.window.createWebviewPanel(
      'antigravityAccountManager.dashboard',
      'Antigravity Account Manager',
      vscode.ViewColumn.One,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [vscode.Uri.joinPath(this.extensionUri, 'dist')],
      },
    );

    this.dashboardPanel = panel;
    panel.webview.html = this.getHtml(panel.webview, 'panel');

    panel.webview.onDidReceiveMessage((msg: WebviewToExtensionMessage) => {
      void this.handleMessage(msg);
    });

    panel.onDidDispose(() => {
      if (this.dashboardPanel === panel) {
        this.dashboardPanel = undefined;
      }
    });
  }

  private postToAll(message: ExtensionToWebviewMessage): void {
    this.sidebarView?.webview.postMessage(message);
    this.dashboardPanel?.webview.postMessage(message);
  }

  private async handleMessage(msg: WebviewToExtensionMessage): Promise<void> {
    switch (msg.type) {
      case 'ready':
        this.postToAll({ type: 'state', payload: this.manager.getStatePayload() });
        void this.manager.refreshAllQuotas({ force: false, silent: true });
        break;
      case 'addAccount':
        await this.manager.addAccountViaOAuth();
        break;
      case 'captureCurrent':
        await this.manager.captureCurrentAccount();
        break;
      case 'importChromeProfiles':
        await this.manager.importFromChromeProfiles();
        break;
      case 'exportAccounts':
        await this.manager.exportAccountsBackup();
        break;
      case 'importAccounts':
        await this.manager.importAccountsBackup();
        break;
      case 'refreshAll':
        await this.manager.refreshAllQuotas({ force: true });
        break;
      case 'refreshAccount':
        await this.manager.refreshAccountQuota(msg.email, { force: true });
        break;
      case 'checkAllHealth':
        await this.manager.checkAllAccountsHealth();
        break;
      case 'checkHealth':
        await this.manager.checkAccountHealth(msg.email);
        break;
      case 'openExternalUrl': {
        const safeUrl = sanitizeHttpsUrl(msg.url);
        if (safeUrl) {
          await vscode.env.openExternal(vscode.Uri.parse(safeUrl));
        }
        break;
      }
      case 'switchAccount':
        await this.manager.switchAccount(msg.email, msg.restartIde);
        break;
      case 'restoreRollback':
        await this.manager.restoreRollbackSession();
        break;
      case 'removeAccount': {
        const confirm = await vscode.window.showWarningMessage(
          `Remove ${msg.email} from Antigravity Account Manager?`,
          { modal: true },
          'Remove',
        );
        if (confirm === 'Remove') {
          await this.manager.removeAccount(msg.email);
        }
        break;
      }
      case 'renameLabel':
        await this.manager.renameLabel(msg.email, msg.label);
        break;
      case 'setAccountGroup':
        await this.manager.setAccountGroup(msg.email, msg.group);
        break;
      case 'togglePin':
        await this.manager.togglePin(msg.email);
        break;
      case 'bindWorkspace':
        await this.manager.bindWorkspaceAccount(msg.email);
        break;
      case 'acceptAutoSwitch':
        await this.manager.acceptAutoSwitch(msg.email);
        break;
      case 'snoozeAutoSwitch':
        this.manager.snoozeAutoSwitch();
        break;
      case 'dismissIdleDrain':
        this.manager.dismissIdleDrain();
        break;
      case 'refreshCompanion':
        await this.manager.refreshCompanionInfo();
        break;
      case 'cleanCache':
        await this.manager.cleanIdeCache();
        break;
      case 'openMoreMenu':
        await this.manager.showMoreActionsMenu();
        break;
      case 'reloadWindow':
        await vscode.commands.executeCommand('workbench.action.reloadWindow');
        break;
      case 'openDashboard':
        this.openDashboardPanel();
        break;
      case 'dismissNotice':
        this.manager.dismissNotice();
        break;
    }
  }

  private getHtml(webview: vscode.Webview, mode: 'sidebar' | 'panel'): string {
    const scriptUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.extensionUri, 'dist', 'webview.js'),
    );
    const styleUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.extensionUri, 'dist', 'webview.css'),
    );
    const nonce = crypto.randomBytes(16).toString('hex');

    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${webview.cspSource} https: data:; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';" />
  <title>Antigravity Account Manager</title>
  <link rel="stylesheet" href="${styleUri}" />
</head>
<body data-view-mode="${mode}">
  <div id="root"></div>
  <script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
  }
}

import * as vscode from 'vscode';
import type { DashboardStatePayload, ManagedAccountPublic } from '../shared/types';
import { getGeminiPrimaryQuota } from '../services/accountManager';

export class StatusBarManager implements vscode.Disposable {
  private readonly item: vscode.StatusBarItem;

  constructor() {
    this.item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 95);
    this.item.command = 'antigravityAccountManager.quickSwitch';
    this.item.text = '$(account) AGY Accounts';
    this.item.tooltip = 'Click to switch Antigravity account';
    this.item.show();
  }

  public update(state: DashboardStatePayload): void {
    if (state.switchingEmail) {
      this.item.text = `$(sync~spin) Switching to ${shortEmail(state.switchingEmail)}...`;
      this.item.backgroundColor = undefined;
      return;
    }

    const active = state.accounts.find((a) => a.email === state.activeEmail);
    if (!active) {
      if (state.activeEmail) {
        this.item.text = `$(account) ${shortEmail(state.activeEmail)}`;
        this.item.tooltip = `${state.activeEmail}\nClick to switch Antigravity account`;
      } else {
        this.item.text = `$(account) AGY (${state.accounts.length})`;
        this.item.tooltip = 'No active Antigravity account detected. Click to manage accounts.';
      }
      this.item.backgroundColor = undefined;
      return;
    }

    const displayName = active.label || shortEmail(active.email);
    const primary = getGeminiPrimaryQuota(active);
    const pct = primary?.percent ?? null;
    const isLocked = active.health !== undefined && !active.health.healthy;

    if (isLocked) {
      const tag =
        active.health?.status === 'tos_violation'
          ? 'Locked'
          : active.health?.status === 'validation_required'
            ? 'Verify'
            : 'Restricted';
      this.item.text = `$(error) ${displayName} • ${tag}`;
      this.item.backgroundColor = new vscode.ThemeColor('statusBarItem.errorBackground');
    } else {
      const pctLabel = pct !== null ? ` • ${pct}%` : '';
      this.item.text = `$(account) ${displayName}${pctLabel}`;

      if (pct !== null && pct === 0) {
        this.item.backgroundColor = new vscode.ThemeColor('statusBarItem.errorBackground');
      } else if (pct !== null && pct <= 20) {
        this.item.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
      } else {
        this.item.backgroundColor = undefined;
      }
    }

    this.item.tooltip = buildTooltip(active, state.accounts.length, primary?.shortLabel);
  }

  public dispose(): void {
    this.item.dispose();
  }
}

function shortEmail(email: string): string {
  const at = email.indexOf('@');
  return at > 0 ? email.slice(0, at) : email;
}

function buildTooltip(
  account: ManagedAccountPublic,
  totalCount: number,
  primaryLabel?: string,
): vscode.MarkdownString {
  const md = new vscode.MarkdownString();
  md.appendMarkdown(`**Antigravity Account:** \`${account.email}\`\n\n`);
  if (account.quota?.tierName) {
    md.appendMarkdown(`Plan: **${account.quota.tierName}**\n\n`);
  }
  if (account.health && !account.health.healthy) {
    md.appendMarkdown(`**Health:** ${account.health.message}\n\n`);
  }
  if (primaryLabel) {
    md.appendMarkdown(`Status bar: **${primaryLabel}**\n\n`);
  }
  const buckets = account.quota?.buckets ?? [];
  if (buckets.length > 0) {
    for (const b of buckets) {
      md.appendMarkdown(`- ${b.label}: **${b.remainingPercent}%**\n`);
    }
  } else {
    md.appendMarkdown('_Quota not fetched yet._\n');
  }
  md.appendMarkdown(`\n---\n_${totalCount} saved account(s). Click to quick-switch._`);
  return md;
}

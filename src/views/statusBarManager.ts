import * as vscode from 'vscode';
import type {
  ContextWindowInfo,
  DashboardStatePayload,
  ManagedAccountPublic,
} from '../shared/types';
import { getQuotaSummary } from '../shared/quotaUtils';

export class StatusBarManager implements vscode.Disposable {
  private readonly item: vscode.StatusBarItem;
  private readonly contextItem: vscode.StatusBarItem;

  constructor() {
    this.item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 95);
    this.item.command = 'antigravityAccountManager.quickSwitch';
    this.item.text = '$(account) AGY Accounts';
    this.item.tooltip = 'Click to switch Antigravity account';
    this.item.show();

    this.contextItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 94);
    this.contextItem.command = 'antigravityAccountManager.cleanIdeCache';
    this.contextItem.hide();
  }

  public update(state: DashboardStatePayload): void {
    this.updateContextItem(state.contextInfo ?? null);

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
    const summary = getQuotaSummary(active);
    const pct = summary.primary?.percent ?? null;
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

    this.item.tooltip = buildTooltip(active, state.accounts.length, summary.headline);
  }

  private updateContextItem(ctx: ContextWindowInfo | null): void {
    const showCtx = vscode.workspace
      .getConfiguration('antigravityAccountManager')
      .get<boolean>('showContextInStatusBar', true);
    if (!showCtx || !ctx || !(ctx.maxTokens > 0)) {
      this.contextItem.hide();
      return;
    }

    const pct = Math.min(100, Math.round((ctx.usedTokens / ctx.maxTokens) * 100));
    this.contextItem.text = `$(pulse) Ctx ${pct}%`;
    this.contextItem.backgroundColor =
      pct >= 80 ? new vscode.ThemeColor('statusBarItem.warningBackground') : undefined;

    const md = new vscode.MarkdownString();
    md.appendMarkdown(`**Context Window:** ${formatTokens(ctx.usedTokens)} / ${formatTokens(ctx.maxTokens)} (**${pct}%**)\n\n`);
    if (ctx.title) {
      md.appendMarkdown(`Conversation: ${ctx.title}\n\n`);
    }
    if (ctx.model) {
      md.appendMarkdown(`Model: \`${ctx.model}\`\n\n`);
    }
    if (ctx.checkpointIndex) {
      md.appendMarkdown(`Compressed: **#${ctx.checkpointIndex}**\n\n`);
    }
    if (ctx.agents && ctx.agents.length > 0) {
      md.appendMarkdown(`**Active / Subagent Contexts:**\n`);
      for (const a of ctx.agents) {
        const aPct = Math.min(100, Math.round((a.usedTokens / a.maxTokens) * 100));
        md.appendMarkdown(`- ${a.label}: **${aPct}%**\n`);
      }
      md.appendMarkdown('\n');
    }
    md.appendMarkdown('_Click to clean old IDE cache._');
    this.contextItem.tooltip = md;
    this.contextItem.show();
  }

  public dispose(): void {
    this.item.dispose();
    this.contextItem.dispose();
  }
}

function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

function shortEmail(email: string): string {
  const at = email.indexOf('@');
  return at > 0 ? email.slice(0, at) : email;
}

function buildTooltip(
  account: ManagedAccountPublic,
  totalCount: number,
  summaryHeadline?: string,
): vscode.MarkdownString {
  const md = new vscode.MarkdownString();
  md.appendMarkdown(`**Antigravity Account:** \`${account.email}\`\n\n`);
  if (account.quota?.tierName) {
    md.appendMarkdown(`Plan: **${account.quota.tierName}**\n\n`);
  }
  if (account.health && !account.health.healthy) {
    md.appendMarkdown(`**Health:** ${account.health.message}\n\n`);
  }
  if (summaryHeadline) {
    md.appendMarkdown(`Quota: **${summaryHeadline}**\n\n`);
  }
  const buckets = account.quota?.buckets ?? [];
  if (buckets.length > 0) {
    for (const b of buckets) {
      const rate = account.quota?.burnRates?.[b.key]?.label;
      md.appendMarkdown(`- ${b.label}: **${b.remainingPercent}%**${rate ? ` _(${rate})_` : ''}\n`);
    }
  } else {
    md.appendMarkdown('_Quota not fetched yet._\n');
  }
  md.appendMarkdown(`\n---\n_${totalCount} saved account(s). Click to quick-switch._`);
  return md;
}

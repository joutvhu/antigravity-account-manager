import * as vscode from 'vscode';
import type {
  AccountHealthInfo,
  AccountQuotaSnapshot,
  DashboardStatePayload,
  ManagedAccountPublic,
} from '../shared/types';
import { probeAccountHealth } from './accountHealthService';
import {
  getActiveAuthState,
  getActiveOAuthTokenInfo,
  getActiveUserStatusBase64,
  isUnifiedStateSyncAvailable,
  pushActiveAuthStateSignedIn,
  pushActiveUserStatus,
  setActiveOAuthTokenInfo,
  subscribeLsMachineInfoChanges,
  subscribeOAuthChanges,
} from './antigravityApi';
import { AccountStore, normalizeEmail } from './accountStore';
import {
  fetchAccountQuota,
  fetchActiveLocalQuotaBuckets,
  fetchActiveLsUserStatus,
} from './cloudCodeQuotaService';
import {
  getIdeProductInfo,
  performIdeAccountSwitchAndRelaunch,
} from './ideSwitchService';
import {
  ensureFreshToken,
  fetchUserProfile,
  loginWithGoogleOAuth,
  OAuthPermanentError,
} from './oauthService';
import {
  readOsAntigravityCredential,
  writeOsAntigravityCredential,
} from './osCredentialService';
import { ProtobufUtils } from './protobufUtils';

const REFRESH_BATCH_SIZE = 4;
export class AccountManager implements vscode.Disposable {
  private readonly onDidChangeEmitter = new vscode.EventEmitter<DashboardStatePayload>();
  public readonly onDidChange = this.onDidChangeEmitter.event;

  private activeEmail: string | null = null;
  private isRefreshingAll = false;
  private readonly refreshingEmails = new Set<string>();
  private readonly inFlightRefreshes = new Map<string, Promise<AccountQuotaSnapshot | null>>();
  private isCheckingAllHealth = false;
  private readonly checkingHealthEmails = new Set<string>();
  private readonly inFlightHealthChecks = new Map<string, Promise<AccountHealthInfo | null>>();
  private switchingEmail: string | null = null;
  private lastError: string | null = null;
  private lastNotice: { text: string; showReloadAction?: boolean } | null = null;
  private suppressCaptureUntil = 0;

  private oauthSub: vscode.Disposable | undefined;
  private lsSub: vscode.Disposable | undefined;
  private autoRefreshTimer: NodeJS.Timeout | undefined;
  private startupRetryTimer: NodeJS.Timeout | undefined;
  private configSub: vscode.Disposable | undefined;

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly store: AccountStore,
  ) {}

  public async initialize(): Promise<void> {
    this.oauthSub = await subscribeOAuthChanges(() => {
      void this.handleIdeOAuthChanged();
    });

    this.lsSub = await subscribeLsMachineInfoChanges(() => {
      void this.syncActiveAccountFromIde(true);
    });

    this.configSub = vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('antigravityAccountManager.autoRefreshMinutes')) {
        this.restartAutoRefreshTimer();
      }
    });

    this.restartAutoRefreshTimer();

    await this.syncActiveAccountFromIde(true);
    void this.refreshAllQuotas({ force: false });

    this.startupRetryTimer = setTimeout(() => {
      void this.syncActiveAccountFromIde(true);
    }, 4000);
  }

  public dispose(): void {
    if (this.autoRefreshTimer) {
      clearInterval(this.autoRefreshTimer);
      this.autoRefreshTimer = undefined;
    }
    if (this.startupRetryTimer) {
      clearTimeout(this.startupRetryTimer);
      this.startupRetryTimer = undefined;
    }
    this.oauthSub?.dispose();
    this.lsSub?.dispose();
    this.configSub?.dispose();
    this.onDidChangeEmitter.dispose();
  }

  public getStatePayload(): DashboardStatePayload {
    return {
      accounts: this.store.listAccounts(),
      activeEmail: this.activeEmail,
      ideSupported: isUnifiedStateSyncAvailable(),
      isRefreshingAll: this.isRefreshingAll,
      refreshingEmails: Array.from(this.refreshingEmails),
      isCheckingAllHealth: this.isCheckingAllHealth,
      checkingHealthEmails: Array.from(this.checkingHealthEmails),
      switchingEmail: this.switchingEmail,
      lastError: this.lastError,
      lastNotice: this.lastNotice,
    };
  }

  private emitState(): void {
    this.onDidChangeEmitter.fire(this.getStatePayload());
  }

  public dismissNotice(): void {
    this.lastNotice = null;
    this.lastError = null;
    this.emitState();
  }

  private restartAutoRefreshTimer(): void {
    if (this.autoRefreshTimer) {
      clearInterval(this.autoRefreshTimer);
      this.autoRefreshTimer = undefined;
    }
    const minutes = vscode.workspace
      .getConfiguration('antigravityAccountManager')
      .get<number>('autoRefreshMinutes', 5);

    if (minutes > 0) {
      const intervalMs = Math.max(1, minutes) * 60 * 1000;
      this.autoRefreshTimer = setInterval(() => {
        void this.refreshAllQuotas({ force: false });
      }, intervalMs);
    }
  }

  private async handleIdeOAuthChanged(): Promise<void> {
    if (Date.now() < this.suppressCaptureUntil) {
      return;
    }
    const autoCapture = vscode.workspace
      .getConfiguration('antigravityAccountManager')
      .get<boolean>('autoCaptureActiveAccount', true);
    await this.syncActiveAccountFromIde(autoCapture);
  }

  public async syncActiveAccountFromIde(captureIfMissing: boolean): Promise<string | null> {
    let detectedEmail: string | null = null;

    const lsStatus = await fetchActiveLsUserStatus();
    if (lsStatus?.email) {
      detectedEmail = normalizeEmail(lsStatus.email);
    }

    const osCred = await readOsAntigravityCredential().catch(() => null);
    if (!detectedEmail && osCred?.email) {
      detectedEmail = normalizeEmail(osCred.email);
    }

    if (osCred?.tokenInfo && osCred.tokenInfo.refreshToken) {
      try {
        const fresh = await ensureFreshToken(osCred.tokenInfo);
        const profile = await fetchUserProfile(fresh.tokenInfo.accessToken);
        const credEmail = normalizeEmail(profile.email);
        if (!detectedEmail) {
          detectedEmail = credEmail;
        }
        if (captureIfMissing || this.store.getAccount(credEmail)) {
          await this.store.upsertAccount(profile, fresh.tokenInfo, credEmail === detectedEmail);
        }
      } catch {
        // Keep detectedEmail from LS/OSCred
      }
    }

    if (!detectedEmail) {
      const userStatusB64 = await getActiveUserStatusBase64();
      const fromStatus = ProtobufUtils.extractEmailFromUserStatusBase64(userStatusB64);
      if (fromStatus) {
        detectedEmail = normalizeEmail(fromStatus);
      }
    }

    const tokenInfo = await getActiveOAuthTokenInfo();
    if (tokenInfo && tokenInfo.refreshToken) {
      try {
        const fresh = await ensureFreshToken(tokenInfo);
        const profile = await fetchUserProfile(fresh.tokenInfo.accessToken);
        const oauthEmail = normalizeEmail(profile.email);
        if (!detectedEmail) {
          detectedEmail = oauthEmail;
        }
        if (captureIfMissing || this.store.getAccount(oauthEmail)) {
          await this.store.upsertAccount(profile, fresh.tokenInfo, oauthEmail === detectedEmail);
        }
      } catch {
        // Keep detectedEmail
      }
    }

    const authState = await getActiveAuthState();
    if (authState === 'loginError' && !this.lastNotice && !this.lastError) {
      this.lastNotice = {
        text: detectedEmail
          ? `IDE auth reported a login error for ${detectedEmail}. Select another account and click Switch to recover.`
          : 'Active IDE session has a login error. Select an account below and click Switch.',
      };
    }

    this.activeEmail = detectedEmail;
    this.emitState();
    return this.activeEmail;
  }

  public async captureCurrentAccount(): Promise<ManagedAccountPublic | null> {
    this.lastError = null;

    const osCred = await readOsAntigravityCredential().catch(() => null);
    const ussToken = await getActiveOAuthTokenInfo();
    const tokenInfo = osCred?.tokenInfo?.refreshToken ? osCred.tokenInfo : ussToken;

    if (!tokenInfo || (!tokenInfo.accessToken && !tokenInfo.refreshToken)) {
      this.lastError = 'No active Antigravity IDE OAuth token found. Use "Add Account" instead.';
      this.emitState();
      return null;
    }

    try {
      const fresh = await ensureFreshToken(tokenInfo);
      const profile = await fetchUserProfile(fresh.tokenInfo.accessToken);
      const saved = await this.store.upsertAccount(profile, fresh.tokenInfo, true);
      this.activeEmail = saved.email;
      this.lastNotice = { text: `Captured account ${saved.email}.` };
      this.emitState();
      await this.refreshAccountQuota(saved.email, { force: true });
      if (this.shouldCheckHealthOnAdd()) {
        void this.checkAccountHealth(saved.email);
      }
      return this.store.getAccount(saved.email) ?? saved;
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : String(err);
      this.emitState();
      return null;
    }
  }

  public async addAccountViaOAuth(): Promise<ManagedAccountPublic | null> {
    this.lastError = null;
    this.emitState();

    try {
      const result = await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: 'Antigravity Account Manager: Waiting for Google Sign-In...',
          cancellable: true,
        },
        async (_progress, token) => loginWithGoogleOAuth(false, token),
      );

      const saved = await this.store.upsertAccount(result.profile, result.tokenInfo, false);
      this.lastNotice = { text: `Added ${saved.email}.` };
      this.emitState();
      await this.refreshAccountQuota(saved.email, { force: true });
      if (this.shouldCheckHealthOnAdd()) {
        void this.checkAccountHealth(saved.email);
      }
      return this.store.getAccount(saved.email) ?? saved;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!msg.toLowerCase().includes('cancel')) {
        this.lastError = msg;
      }
      this.emitState();
      return null;
    }
  }

  private getQuotaCacheTtlMs(): number {
    const minutes = vscode.workspace
      .getConfiguration('antigravityAccountManager')
      .get<number>('quotaCacheTtlMinutes', 5);
    return Math.max(0, minutes) * 60 * 1000;
  }

  public async refreshAccountQuota(
    email: string,
    options?: { force?: boolean },
  ): Promise<AccountQuotaSnapshot | null> {
    const key = normalizeEmail(email);
    const existing = this.store.getAccount(key)?.quota;

    if (!options?.force && isQuotaCacheValid(existing, this.getQuotaCacheTtlMs(), Date.now())) {
      return existing ?? null;
    }

    const existingPromise = this.inFlightRefreshes.get(key);
    if (existingPromise) {
      return existingPromise;
    }

    const promise = this.performRefreshAccountQuota(key).finally(() => {
      this.inFlightRefreshes.delete(key);
    });
    this.inFlightRefreshes.set(key, promise);
    return promise;
  }

  private async performRefreshAccountQuota(
    key: string,
  ): Promise<AccountQuotaSnapshot | null> {
    const existing = this.store.getAccount(key)?.quota;
    const token = await this.store.getToken(key);
    if (!token) {
      const errSnapshot: AccountQuotaSnapshot = {
        tierName: existing?.tierName,
        tierId: existing?.tierId,
        availableCredits: existing?.availableCredits,
        projectId: existing?.projectId,
        buckets: existing?.buckets ?? [],
        fetchedAt: existing?.fetchedAt ?? Date.now(),
        error: 'Missing stored credentials. Please add this account again.',
        reauthRequired: true,
      };
      await this.store.updateQuota(key, errSnapshot);
      this.emitState();
      return errSnapshot;
    }

    this.refreshingEmails.add(key);
    this.emitState();

    try {
      const { tokenInfo: freshToken, refreshed } = await ensureFreshToken(token);
      if (refreshed) {
        await this.store.saveToken(key, freshToken);
      }

      const snapshot = await fetchAccountQuota(freshToken);
      if (key === this.activeEmail && snapshot.buckets.length === 0) {
        const localBuckets = await fetchActiveLocalQuotaBuckets();
        if (localBuckets && localBuckets.length > 0) {
          snapshot.buckets = localBuckets;
          snapshot.error = undefined;
        }
      }

      // Preserve cached buckets if transient upstream failure yielded empty buckets
      if (snapshot.buckets.length === 0 && existing && existing.buckets.length > 0) {
        const preserved: AccountQuotaSnapshot = {
          tierName: snapshot.tierName ?? existing.tierName,
          tierId: snapshot.tierId ?? existing.tierId,
          availableCredits: snapshot.availableCredits ?? existing.availableCredits,
          projectId: snapshot.projectId ?? existing.projectId,
          buckets: existing.buckets,
          fetchedAt: existing.fetchedAt,
          error: snapshot.error ?? 'Failed to refresh quota; showing cached values.',
        };
        await this.store.updateQuota(key, preserved);
        this.emitState();
        return preserved;
      }

      await this.store.updateQuota(key, snapshot);
      this.emitState();
      return snapshot;
    } catch (err) {
      const snapshot: AccountQuotaSnapshot = {
        tierName: existing?.tierName,
        tierId: existing?.tierId,
        availableCredits: existing?.availableCredits,
        projectId: existing?.projectId,
        buckets: existing?.buckets ?? [],
        fetchedAt: existing?.fetchedAt ?? Date.now(),
        error: err instanceof Error ? err.message : String(err),
        reauthRequired: err instanceof OAuthPermanentError,
      };
      await this.store.updateQuota(key, snapshot);
      this.emitState();
      return snapshot;
    } finally {
      this.refreshingEmails.delete(key);
      this.emitState();
    }
  }

  public async refreshAllQuotas(options?: { force?: boolean }): Promise<void> {
    if (this.isRefreshingAll) {
      return;
    }
    this.isRefreshingAll = true;
    this.lastError = null;
    this.emitState();

    try {
      await this.syncActiveAccountFromIde(false);
      const accounts = this.store.listAccounts();
      const force = options?.force === true;
      for (let i = 0; i < accounts.length; i += REFRESH_BATCH_SIZE) {
        const batch = accounts.slice(i, i + REFRESH_BATCH_SIZE);
        await Promise.all(
          batch.map((acc) => this.refreshAccountQuota(acc.email, { force })),
        );
      }
    } finally {
      this.isRefreshingAll = false;
      this.emitState();
    }
  }

  public async switchAccount(email: string, forceRestartIde = false): Promise<boolean> {
    const key = normalizeEmail(email);
    if (this.switchingEmail) {
      return false;
    }

    this.switchingEmail = key;
    this.lastError = null;
    this.lastNotice = null;
    this.emitState();

    try {
      // Safeguard: preserve currently active account credentials before swapping
      if (this.activeEmail && this.activeEmail !== key) {
        const osCred = await readOsAntigravityCredential().catch(() => null);
        const currentToken = osCred?.tokenInfo?.refreshToken
          ? osCred.tokenInfo
          : await getActiveOAuthTokenInfo();
        if (currentToken?.refreshToken) {
          try {
            const freshCurrent = await ensureFreshToken(currentToken);
            const profile = await fetchUserProfile(freshCurrent.tokenInfo.accessToken);
            if (normalizeEmail(profile.email) === this.activeEmail) {
              await this.store.saveToken(this.activeEmail, freshCurrent.tokenInfo);
            }
          } catch {
            // Do not overwrite good stored token with broken/revoked active token
          }
        }
      }

      const targetAccount = this.store.getAccount(key);
      if (targetAccount?.health && !targetAccount.health.healthy) {
        const statusLabel =
          targetAccount.health.status === 'tos_violation'
            ? 'suspended (TOS / Appeal required)'
            : targetAccount.health.status === 'validation_required'
              ? 'requiring identity verification'
              : 'restricted';
        const buttons = targetAccount.health.actionUrl
          ? [targetAccount.health.actionLabel || 'Open Link', 'Switch Anyway']
          : ['Switch Anyway'];
        const pick = await vscode.window.showWarningMessage(
          `Account ${key} is flagged as ${statusLabel}: ${targetAccount.health.message}`,
          { modal: true },
          ...buttons,
        );
        if (pick === (targetAccount.health.actionLabel || 'Open Link') && targetAccount.health.actionUrl) {
          await vscode.env.openExternal(vscode.Uri.parse(targetAccount.health.actionUrl));
          return false;
        }
        if (pick !== 'Switch Anyway') {
          return false;
        }
      }

      const storedToken = await this.store.getToken(key);
      if (!storedToken) {
        throw new Error(`No saved credentials for ${key}. Please re-add this account.`);
      }

      const { tokenInfo: freshToken } = await ensureFreshToken(storedToken);
      await this.store.saveToken(key, freshToken);
      await this.store.markUsed(key);

      const switchMode = vscode.workspace
        .getConfiguration('antigravityAccountManager')
        .get<'reloadWindow' | 'restartIde'>('switchMode', 'reloadWindow');
      const authState = await getActiveAuthState();
      const product = getIdeProductInfo();

      const useFullRestart =
        product.isIde &&
        (forceRestartIde || switchMode === 'restartIde' || authState === 'loginError');

      if (useFullRestart) {
        const confirmBeforeRestart = vscode.workspace
          .getConfiguration('antigravityAccountManager')
          .get<boolean>('confirmBeforeRestart', false);

        if (confirmBeforeRestart) {
          const choice = await vscode.window.showInformationMessage(
            `Switch Antigravity IDE to ${key}? The IDE will save files and restart briefly (~3s).`,
            { modal: true },
            'Switch & Restart',
          );
          if (choice !== 'Switch & Restart') {
            return false;
          }
        }

        this.suppressCaptureUntil = Date.now() + 10_000;
        await setActiveOAuthTokenInfo(freshToken).catch(() => false);
        await pushActiveAuthStateSignedIn(Boolean(freshToken.isGcpTos)).catch(() => undefined);
        await pushActiveUserStatus(key, targetAccount?.name).catch(() => undefined);

        await performIdeAccountSwitchAndRelaunch(this.context, {
          email: key,
          name: targetAccount?.name,
          picture: targetAccount?.picture,
          tokenInfo: freshToken,
        });
        return true;
      }

      // Fast window-reload switch (does NOT close IDE process or other windows/terminals):
      // 1. Update OS Credential Manager (`gemini:antigravity`) for `agy.exe --hub`
      const osCredOk = await writeOsAntigravityCredential(key, freshToken);
      if (!osCredOk) {
        throw new Error('Failed to update OS credential store (gemini:antigravity).');
      }

      // 2. Sync runtime UnifiedStateSync in electron-main so IDE RAM & shutdown persistence match
      this.suppressCaptureUntil = Date.now() + 10_000;
      await setActiveOAuthTokenInfo(freshToken).catch(() => false);
      await pushActiveAuthStateSignedIn(Boolean(freshToken.isGcpTos)).catch(() => undefined);
      await pushActiveUserStatus(key, targetAccount?.name).catch(() => undefined);

      try {
        const commands = await vscode.commands.getCommands(true);
        if (commands.includes('antigravity.handleAuthRefresh')) {
          await vscode.commands.executeCommand('antigravity.handleAuthRefresh');
        }
      } catch {
        // Non-fatal
      }

      // 3. Reload current window (~1.5s) to restart `agy.exe --hub` with new `gemini:antigravity`
      this.switchingEmail = null;
      this.emitState();
      await vscode.commands.executeCommand('workbench.action.reloadWindow');
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.lastError = msg;
      if (err instanceof OAuthPermanentError) {
        const existing = this.store.getAccount(key)?.quota;
        await this.store.updateQuota(key, {
          buckets: existing?.buckets ?? [],
          tierName: existing?.tierName,
          fetchedAt: Date.now(),
          error: msg,
          reauthRequired: true,
        });
      }
      this.emitState();
      return false;
    } finally {
      this.switchingEmail = null;
      this.emitState();
    }
  }

  public async removeAccount(email: string): Promise<void> {
    const key = normalizeEmail(email);
    await this.store.removeAccount(key);
    this.emitState();
  }

  public async renameLabel(email: string, label: string): Promise<void> {
    await this.store.updateLabel(email, label);
    this.emitState();
  }

  private shouldCheckHealthOnAdd(): boolean {
    return vscode.workspace
      .getConfiguration('antigravityAccountManager')
      .get<boolean>('checkHealthOnAdd', true);
  }

  public async checkAccountHealth(email: string): Promise<AccountHealthInfo | null> {
    const key = normalizeEmail(email);
    const existingPromise = this.inFlightHealthChecks.get(key);
    if (existingPromise) {
      return existingPromise;
    }

    const promise = this.performCheckAccountHealth(key).finally(() => {
      this.inFlightHealthChecks.delete(key);
    });
    this.inFlightHealthChecks.set(key, promise);
    return promise;
  }

  private async performCheckAccountHealth(key: string): Promise<AccountHealthInfo | null> {
    const token = await this.store.getToken(key);
    if (!token) {
      const info: AccountHealthInfo = {
        status: 'unknown_error',
        healthy: false,
        message: 'Missing stored credentials. Please sign in again.',
        checkedAt: Date.now(),
      };
      await this.store.updateHealth(key, info);
      this.emitState();
      return info;
    }

    this.checkingHealthEmails.add(key);
    this.emitState();

    try {
      const { tokenInfo: freshToken, refreshed } = await ensureFreshToken(token);
      if (refreshed) {
        await this.store.saveToken(key, freshToken);
      }

      const projectId = this.store.getAccount(key)?.quota?.projectId;
      const health = await probeAccountHealth(freshToken, projectId);
      await this.store.updateHealth(key, health);
      this.emitState();
      return health;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const health: AccountHealthInfo = {
        status: 'unknown_error',
        healthy: false,
        message: msg,
        checkedAt: Date.now(),
      };
      await this.store.updateHealth(key, health);
      if (err instanceof OAuthPermanentError) {
        const existingQuota = this.store.getAccount(key)?.quota;
        await this.store.updateQuota(key, {
          buckets: existingQuota?.buckets ?? [],
          tierName: existingQuota?.tierName,
          tierId: existingQuota?.tierId,
          availableCredits: existingQuota?.availableCredits,
          projectId: existingQuota?.projectId,
          fetchedAt: existingQuota?.fetchedAt ?? Date.now(),
          error: msg,
          reauthRequired: true,
        });
      }
      this.emitState();
      return health;
    } finally {
      this.checkingHealthEmails.delete(key);
      this.emitState();
    }
  }

  public async checkAllAccountsHealth(): Promise<void> {
    if (this.isCheckingAllHealth) {
      return;
    }
    this.isCheckingAllHealth = true;
    this.lastError = null;
    this.emitState();

    try {
      const accounts = this.store.listAccounts();
      const results: AccountHealthInfo[] = [];
      for (let i = 0; i < accounts.length; i += 3) {
        const batch = accounts.slice(i, i + 3);
        const batchRes = await Promise.all(batch.map((acc) => this.checkAccountHealth(acc.email)));
        for (const r of batchRes) {
          if (r) {
            results.push(r);
          }
        }
      }

      if (results.length > 0) {
        const lockedCount = results.filter(
          (r) =>
            r.status === 'tos_violation' ||
            r.status === 'validation_required' ||
            r.status === 'region_restricted',
        ).length;
        const healthyCount = results.filter((r) => r.healthy).length;
        this.lastNotice = {
          text:
            lockedCount > 0
              ? `Health check: ${healthyCount} healthy, ${lockedCount} locked/restricted.`
              : `Health check: all ${healthyCount} account(s) are healthy.`,
        };
      }
    } finally {
      this.isCheckingAllHealth = false;
      this.emitState();
    }
  }

  public async showQuickSwitchPicker(): Promise<void> {
    const accounts = this.store.listAccounts();
    if (accounts.length === 0) {
      const action = await vscode.window.showInformationMessage(
        'No Antigravity accounts saved yet.',
        'Add Account',
        'Capture Active Account',
      );
      if (action === 'Add Account') {
        await this.addAccountViaOAuth();
      } else if (action === 'Capture Active Account') {
        await this.captureCurrentAccount();
      }
      return;
    }

    const items = accounts.map((acc) => {
      const isActive = acc.email === this.activeEmail;
      const primary = getGeminiPrimaryQuota(acc);
      const quotaText = primary !== null ? `${primary.percent}% (${primary.shortLabel})` : 'Quota unknown';
      const healthTag =
        acc.health && !acc.health.healthy
          ? acc.health.status === 'tos_violation'
            ? ' • [LOCKED: Appeal]'
            : acc.health.status === 'validation_required'
              ? ' • [VERIFY REQUIRED]'
              : ' • [RESTRICTED]'
          : '';
      return {
        label: `${isActive ? '$(check) ' : ''}${acc.label ? `${acc.label} (${acc.email})` : acc.email}`,
        description: `${acc.quota?.tierName ? `${acc.quota.tierName} • ` : ''}${quotaText}${healthTag}`,
        detail: isActive ? 'Currently active in Antigravity IDE' : 'Click to switch to this account',
        email: acc.email,
      };
    });

    const picked = await vscode.window.showQuickPick(items, {
      placeHolder: 'Select an Antigravity account to switch to',
      matchOnDescription: true,
    });

    if (picked) {
      await this.switchAccount(picked.email);
    }
  }
}

export function isQuotaCacheValid(
  quota: AccountQuotaSnapshot | undefined,
  ttlMs: number,
  nowMs: number,
): boolean {
  if (ttlMs <= 0 || !quota || quota.error || quota.reauthRequired || quota.buckets.length === 0) {
    return false;
  }
  if (nowMs - quota.fetchedAt >= ttlMs) {
    return false;
  }
  for (const b of quota.buckets) {
    if (b.resetTime && b.remainingPercent < 100) {
      const resetMs = Date.parse(b.resetTime);
      if (!Number.isNaN(resetMs) && resetMs > quota.fetchedAt && resetMs <= nowMs) {
        return false;
      }
    }
  }
  return true;
}

export interface PrimaryQuotaInfo {
  percent: number;
  label: string;
  shortLabel: string;
}

export function getGeminiPrimaryQuota(account: ManagedAccountPublic): PrimaryQuotaInfo | null {
  const buckets = account.quota?.buckets;
  if (!buckets || buckets.length === 0) {
    return null;
  }
  const gemini5h = buckets.find((b) => b.key === 'gemini_5h');
  if (gemini5h) {
    return { percent: gemini5h.remainingPercent, label: gemini5h.label, shortLabel: 'Gemini 5h' };
  }
  const geminiWeekly = buckets.find((b) => b.key === 'gemini_weekly');
  if (geminiWeekly) {
    return {
      percent: geminiWeekly.remainingPercent,
      label: geminiWeekly.label,
      shortLabel: 'Gemini Weekly',
    };
  }
  let min = buckets[0];
  for (const b of buckets) {
    if (b.remainingPercent < min.remainingPercent) {
      min = b;
    }
  }
  return { percent: min.remainingPercent, label: min.label, shortLabel: min.label };
}

export function getPrimaryQuotaPercent(account: ManagedAccountPublic): number | null {
  return getGeminiPrimaryQuota(account)?.percent ?? null;
}

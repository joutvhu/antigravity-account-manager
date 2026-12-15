import * as vscode from 'vscode';
import type {
  AccountHealthInfo,
  AccountQuotaSnapshot,
  AutoSwitchBucket,
  AutoSwitchMode,
  CacheSummaryInfo,
  ContextWindowInfo,
  DashboardStatePayload,
  ManagedAccountPublic,
  PendingAutoSwitchOffer,
  QuotaBucketKey,
  RollbackInfo,
  SwitchMode,
  WorkspaceBindingState,
} from '../shared/types';
import {
  compareAccountsByQuota,
  getGeminiPrimaryQuota,
  getPrimaryQuotaPercent,
  getQuotaSummary,
  isQuotaCacheValid,
  type PrimaryQuotaInfo,
} from '../shared/quotaUtils';

export {
  getGeminiPrimaryQuota,
  getPrimaryQuotaPercent,
  isQuotaCacheValid,
  type PrimaryQuotaInfo,
};
import { probeAccountHealth } from './accountHealthService';
import {
  getActiveAuthState,
  getActiveOAuthTokenInfo,
  getActiveUserStatusBase64,
  getLsClientMachineInfos,
  isUnifiedStateSyncAvailable,
  pushActiveAuthStateSignedIn,
  pushActiveUserStatus,
  setActiveOAuthTokenInfo,
  subscribeLsMachineInfoChanges,
  subscribeOAuthChanges,
} from './antigravityApi';
import { AccountStore, normalizeEmail } from './accountStore';
import { parseAccountsBackup, serializeAccountsBackup } from './backupService';
import {
  type BurnRateSampleStore,
  detectResetCompletions,
  evaluateIdleDrain,
  recordSamplesAndComputeBurnRates,
} from './burnRateService';
import { CacheCleanerService } from './cacheCleanerService';
import {
  closeChromeOAuthWindow,
  discoverChromeProfiles,
  launchChromeProfileApp,
} from './chromeImportService';
import {
  fetchAccountQuota,
  fetchActiveLocalQuotaBuckets,
  fetchActiveLsUserStatus,
} from './cloudCodeQuotaService';
import { ContextMonitorService } from './contextMonitorService';
import {
  getIdeProductInfo,
  performIdeAccountSwitchAndRelaunch,
} from './ideSwitchService';
import {
  canPerformInPlaceSwitch,
  performInPlaceAccountSwitch,
  restoreSavedRollbackSession,
} from './inPlaceSwitchService';
import { acquireCrossWindowLease } from './leaseService';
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
import {
  clearWorkspaceBindingsForEmail,
  getActiveWorkspaceFolder,
  getAllWorkspaceBindings,
  getBoundEmailForWorkspace,
  setActiveWorkspaceBinding,
} from './workspaceBindingService';

const REFRESH_BATCH_SIZE = 4;
const BURN_RATE_SAMPLES_KEY = 'antigravityAccountManager.burnRateSamples.v1';
const AUTO_SWITCH_COOLDOWN_MS = 60_000;
const AUTO_SWITCH_SNOOZE_MS = 10 * 60_000;
const RENEW_INTERVAL_MS = 30_000;
const COMPANION_INTERVAL_MS = 20_000;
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
  private idleDrainWarning: string | null = null;
  private pendingAutoSwitch: PendingAutoSwitchOffer | null = null;
  private rollbackAvailable: RollbackInfo | null = null;
  private workspaceBinding: WorkspaceBindingState | null = null;
  private contextInfo: ContextWindowInfo | null = null;
  private cacheSummary: CacheSummaryInfo | null = null;
  private suppressCaptureUntil = 0;

  private lastUserActivityAt = Date.now();
  private isWindowFocused = vscode.window.state.focused;
  private autoSwitchCooldownUntil = 0;
  private autoSwitchSnoozedUntil = 0;
  private isPromptingAutoSwitch = false;
  private readonly resetCheckedWindows = new Map<string, string>();
  private readonly contextMonitor = new ContextMonitorService();
  private readonly cacheCleaner = new CacheCleanerService();

  private oauthSub: vscode.Disposable | undefined;
  private lsSub: vscode.Disposable | undefined;
  private autoRefreshTimer: NodeJS.Timeout | undefined;
  private renewTimer: NodeJS.Timeout | undefined;
  private companionTimer: NodeJS.Timeout | undefined;
  private startupRetryTimer: NodeJS.Timeout | undefined;
  private configSub: vscode.Disposable | undefined;
  private windowFocusSub: vscode.Disposable | undefined;
  private docChangeSub: vscode.Disposable | undefined;
  private workspaceFoldersSub: vscode.Disposable | undefined;

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly store: AccountStore,
  ) {
    this.activeEmail = this.store.getActiveEmail();
  }

  public async initialize(): Promise<void> {
    await this.refreshRollbackState();
    this.refreshWorkspaceBindingState();
    this.emitState();

    this.oauthSub = await subscribeOAuthChanges(() => {
      void this.handleIdeOAuthChanged();
    });

    this.lsSub = await subscribeLsMachineInfoChanges(() => {
      this.contextMonitor.clearCache();
      void this.syncActiveAccountFromIde(true);
      void this.refreshContextInfo();
    });

    this.configSub = vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('antigravityAccountManager.autoRefreshMinutes')) {
        this.restartAutoRefreshTimer();
      }
      if (
        e.affectsConfiguration('antigravityAccountManager.switchMode') ||
        e.affectsConfiguration('antigravityAccountManager.showContextInStatusBar')
      ) {
        this.emitState();
      }
      if (e.affectsConfiguration('antigravityAccountManager.cacheKeepCount')) {
        void this.refreshCacheSummary();
      }
    });

    this.windowFocusSub = vscode.window.onDidChangeWindowState((state) => {
      this.isWindowFocused = state.focused;
      if (state.focused) {
        this.lastUserActivityAt = Date.now();
        void this.refreshContextInfo();
      }
    });

    this.docChangeSub = vscode.workspace.onDidChangeTextDocument((event) => {
      if (event.document.uri.scheme !== 'output') {
        this.lastUserActivityAt = Date.now();
      }
    });

    this.workspaceFoldersSub = vscode.workspace.onDidChangeWorkspaceFolders(() => {
      this.refreshWorkspaceBindingState();
      this.emitState();
    });

    this.restartAutoRefreshTimer();
    this.startBackgroundTimers();

    await this.syncActiveAccountFromIde(true);
    void this.refreshAllQuotas({ force: false, silent: true });
    void this.refreshCompanionInfo();

    this.startupRetryTimer = setTimeout(() => {
      void this.syncActiveAccountFromIde(true);
      void this.refreshCompanionInfo();
    }, 4000);
  }

  public dispose(): void {
    if (this.autoRefreshTimer) {
      clearInterval(this.autoRefreshTimer);
      this.autoRefreshTimer = undefined;
    }
    if (this.renewTimer) {
      clearInterval(this.renewTimer);
      this.renewTimer = undefined;
    }
    if (this.companionTimer) {
      clearInterval(this.companionTimer);
      this.companionTimer = undefined;
    }
    if (this.startupRetryTimer) {
      clearTimeout(this.startupRetryTimer);
      this.startupRetryTimer = undefined;
    }
    this.oauthSub?.dispose();
    this.lsSub?.dispose();
    this.configSub?.dispose();
    this.windowFocusSub?.dispose();
    this.docChangeSub?.dispose();
    this.workspaceFoldersSub?.dispose();
    this.onDidChangeEmitter.dispose();
  }

  private getSwitchMode(): SwitchMode {
    return vscode.workspace
      .getConfiguration('antigravityAccountManager')
      .get<SwitchMode>('switchMode', 'reloadWindow');
  }

  public getStatePayload(): DashboardStatePayload {
    return {
      accounts: this.store.listAccounts(),
      activeEmail: this.activeEmail,
      ideSupported: isUnifiedStateSyncAvailable(),
      switchMode: this.getSwitchMode(),
      isRefreshingAll: this.isRefreshingAll,
      refreshingEmails: Array.from(this.refreshingEmails),
      isCheckingAllHealth: this.isCheckingAllHealth,
      checkingHealthEmails: Array.from(this.checkingHealthEmails),
      switchingEmail: this.switchingEmail,
      lastError: this.lastError,
      lastNotice: this.lastNotice,
      idleDrainWarning: this.idleDrainWarning,
      workspaceBinding: this.workspaceBinding,
      pendingAutoSwitch: this.pendingAutoSwitch,
      rollbackAvailable: this.rollbackAvailable,
      contextInfo: this.contextInfo,
      cacheSummary: this.cacheSummary,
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
        void this.runLeasedBackgroundRefresh();
      }, intervalMs);
    }
  }

  private startBackgroundTimers(): void {
    this.renewTimer = setInterval(() => {
      void this.checkRenewDueAccounts();
    }, RENEW_INTERVAL_MS);

    this.companionTimer = setInterval(() => {
      if (this.isWindowFocused) {
        void this.refreshContextInfo();
      }
    }, COMPANION_INTERVAL_MS);
  }

  private async runLeasedBackgroundRefresh(): Promise<void> {
    if (!this.isWindowFocused) {
      return;
    }
    const release = await acquireCrossWindowLease();
    if (!release) {
      return;
    }
    try {
      await this.refreshAllQuotas({ force: false, silent: true });
    } finally {
      release();
    }
  }

  private async checkRenewDueAccounts(): Promise<void> {
    if (!this.isWindowFocused || this.isRefreshingAll || this.switchingEmail) {
      return;
    }
    const now = Date.now();
    const dueAccounts = this.store.listAccounts().filter((acc) => {
      const buckets = acc.quota?.buckets ?? [];
      if (buckets.length === 0) return false;
      const fetchedAt = acc.quota?.fetchedAt ?? 0;
      return buckets.some((b) => {
        if (b.remainingPercent > 0 || !b.resetTime) return false;
        const resetMs = Date.parse(b.resetTime);
        if (!Number.isFinite(resetMs) || resetMs > now) return false;
        const prevWindow = this.resetCheckedWindows.get(`${acc.email}:${b.key}`);
        return fetchedAt < resetMs && prevWindow !== b.resetTime;
      });
    });

    if (dueAccounts.length === 0) {
      return;
    }

    const release = await acquireCrossWindowLease();
    if (!release) {
      return;
    }
    try {
      for (const acc of dueAccounts) {
        for (const b of acc.quota?.buckets ?? []) {
          if (b.remainingPercent === 0 && b.resetTime && Date.parse(b.resetTime) <= now) {
            this.resetCheckedWindows.set(`${acc.email}:${b.key}`, b.resetTime);
          }
        }
        await this.refreshAccountQuota(acc.email, { force: true, silent: true });
      }
    } finally {
      release();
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
    await this.store.setActiveEmail(this.activeEmail);
    this.refreshWorkspaceBindingState();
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
      await this.store.setActiveEmail(this.activeEmail);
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
    options?: { force?: boolean; silent?: boolean },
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

    const silent = options?.silent === true;
    const promise = this.performRefreshAccountQuota(key, silent).finally(() => {
      this.inFlightRefreshes.delete(key);
    });
    this.inFlightRefreshes.set(key, promise);
    return promise;
  }

  private async performRefreshAccountQuota(
    key: string,
    silent = false,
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

    if (!silent) {
      this.refreshingEmails.add(key);
      this.emitState();
    }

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
          burnRates: existing.burnRates,
          fetchedAt: existing.fetchedAt,
          error: silent ? undefined : (snapshot.error ?? 'Failed to refresh quota; showing cached values.'),
        };
        await this.store.updateQuota(key, preserved);
        this.emitState();
        return preserved;
      }

      if (snapshot.buckets.length > 0) {
        const sampleStore =
          this.context.globalState.get<BurnRateSampleStore>(BURN_RATE_SAMPLES_KEY) ?? {};
        const { nextStore, burnRates } = recordSamplesAndComputeBurnRates(
          sampleStore,
          key,
          snapshot.buckets,
        );
        await this.context.globalState.update(BURN_RATE_SAMPLES_KEY, nextStore);
        if (Object.keys(burnRates).length > 0) {
          snapshot.burnRates = burnRates;
        }
      }

      await this.store.updateQuota(key, snapshot);
      this.emitState();

      // Detect reset completion notifications
      const notifyReset = vscode.workspace
        .getConfiguration('antigravityAccountManager')
        .get<boolean>('notifyOnQuotaReset', true);
      if (notifyReset) {
        const recovered = detectResetCompletions(existing, snapshot);
        if (recovered.length > 0) {
          const acc = this.store.getAccount(key);
          const displayName = acc?.label || key;
          const bucketNames = recovered.map((b) => b.label).join(', ');
          if (key !== this.activeEmail) {
            void vscode.window
              .showInformationMessage(
                `Quota reset for ${displayName}: ${bucketNames} replenished.`,
                'Switch Account',
              )
              .then((choice) => {
                if (choice === 'Switch Account') {
                  void this.switchAccount(key);
                }
              });
          } else {
            void vscode.window.showInformationMessage(
              `Quota reset for ${displayName}: ${bucketNames} replenished.`,
            );
          }
        }
      }

      // Evaluate Idle Drain & Auto-Switch for the active account
      if (key === this.activeEmail) {
        const enableIdleDrain = vscode.workspace
          .getConfiguration('antigravityAccountManager')
          .get<boolean>('enableIdleDrainWarning', true);
        if (enableIdleDrain) {
          const drainMsg = evaluateIdleDrain({
            email: key,
            previous: existing,
            current: snapshot,
            lastUserActivityAt: this.lastUserActivityAt,
            isWindowFocused: this.isWindowFocused,
          });
          if (drainMsg) {
            this.idleDrainWarning = drainMsg;
            this.emitState();
          }
        }
        void this.evaluateAutoSwitch();
      }

      return snapshot;
    } catch (err) {
      if (existing && existing.buckets.length > 0 && silent && !(err instanceof OAuthPermanentError)) {
        return existing;
      }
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
      if (this.refreshingEmails.delete(key)) {
        this.emitState();
      }
    }
  }

  public async refreshAllQuotas(options?: { force?: boolean; silent?: boolean }): Promise<void> {
    if (this.isRefreshingAll) {
      return;
    }
    const silent = options?.silent === true;
    this.isRefreshingAll = true;
    if (!silent) {
      this.lastError = null;
      this.emitState();
    }

    try {
      await this.syncActiveAccountFromIde(false);
      const accounts = this.store.listAccounts();
      const force = options?.force === true;
      for (let i = 0; i < accounts.length; i += REFRESH_BATCH_SIZE) {
        const batch = accounts.slice(i, i + REFRESH_BATCH_SIZE);
        await Promise.all(
          batch.map((acc) => this.refreshAccountQuota(acc.email, { force, silent })),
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

      const switchMode = this.getSwitchMode();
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
        this.pendingAutoSwitch = null;
        return true;
      }

      if (!forceRestartIde && switchMode === 'inPlace' && (await canPerformInPlaceSwitch())) {
        this.suppressCaptureUntil = Date.now() + 10_000;
        const inPlaceResult = await performInPlaceAccountSwitch({
          target: {
            email: key,
            name: targetAccount?.name,
            picture: targetAccount?.picture,
            tokenInfo: freshToken,
          },
          saveRollback: (record) => this.store.saveRollback(record),
        });
        await this.refreshRollbackState();

        if (inPlaceResult.rolledBack) {
          this.lastError = inPlaceResult.error ?? 'In-place switch failed; previous session restored.';
          await this.syncActiveAccountFromIde(false);
          return false;
        }

        this.activeEmail = key;
        await this.store.setActiveEmail(key);
        this.pendingAutoSwitch = null;
        this.idleDrainWarning = null;
        this.refreshWorkspaceBindingState();
        this.contextMonitor.clearCache();
        this.lastNotice = { text: `Switched in-place to ${key} (no window reload).` };
        this.emitState();
        void this.refreshAccountQuota(key, { force: true, silent: true });
        void this.refreshContextInfo();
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
      this.pendingAutoSwitch = null;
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
    await clearWorkspaceBindingsForEmail(this.context, key);
    this.refreshWorkspaceBindingState();
    this.emitState();
  }

  public async renameLabel(email: string, label: string): Promise<void> {
    await this.store.updateLabel(email, label);
    this.emitState();
  }

  public async setAccountGroup(email: string, group: string): Promise<void> {
    await this.store.updateGroup(email, group);
    this.emitState();
  }

  public async togglePin(email: string): Promise<void> {
    await this.store.togglePin(email);
    this.emitState();
  }

  private async refreshRollbackState(): Promise<void> {
    const rb = await this.store.getRollback();
    this.rollbackAvailable = rb ? { email: rb.email, capturedAt: rb.capturedAt } : null;
  }

  public async restoreRollbackSession(): Promise<boolean> {
    if (this.switchingEmail) {
      return false;
    }
    const rollback = await this.store.getRollback();
    if (!rollback) {
      this.lastError = 'No previous session snapshot available to restore.';
      this.emitState();
      return false;
    }

    this.switchingEmail = rollback.email;
    this.lastError = null;
    this.lastNotice = null;
    this.emitState();

    try {
      this.suppressCaptureUntil = Date.now() + 10_000;
      if (await canPerformInPlaceSwitch()) {
        await restoreSavedRollbackSession(rollback);
        this.activeEmail = rollback.email;
        await this.store.setActiveEmail(rollback.email);
        await this.store.clearRollback();
        await this.refreshRollbackState();
        this.refreshWorkspaceBindingState();
        this.lastNotice = { text: `Restored previous session (${rollback.email}).` };
        this.emitState();
        return true;
      }

      const osCredOk = await writeOsAntigravityCredential(rollback.email, rollback.tokenInfo);
      if (!osCredOk) {
        throw new Error('Failed to restore OS credential store.');
      }
      await setActiveOAuthTokenInfo(rollback.tokenInfo).catch(() => false);
      await pushActiveAuthStateSignedIn(Boolean(rollback.tokenInfo.isGcpTos)).catch(() => undefined);
      await pushActiveUserStatus(rollback.email).catch(() => undefined);
      await this.store.clearRollback();
      await this.refreshRollbackState();
      this.switchingEmail = null;
      this.emitState();
      await vscode.commands.executeCommand('workbench.action.reloadWindow');
      return true;
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : String(err);
      this.emitState();
      return false;
    } finally {
      this.switchingEmail = null;
      this.emitState();
    }
  }

  private refreshWorkspaceBindingState(): void {
    const folder = getActiveWorkspaceFolder();
    if (!folder) {
      this.workspaceBinding = null;
      return;
    }
    const bindings = getAllWorkspaceBindings(this.context);
    const boundEmail = getBoundEmailForWorkspace(bindings, folder.path);
    const mismatch = Boolean(
      boundEmail && this.activeEmail && normalizeEmail(boundEmail) !== normalizeEmail(this.activeEmail),
    );
    this.workspaceBinding = {
      workspacePath: folder.path,
      workspaceName: folder.name,
      boundEmail,
      mismatch,
    };
  }

  public async bindWorkspaceAccount(email?: string): Promise<void> {
    const folder = getActiveWorkspaceFolder();
    if (!folder) {
      this.lastError = 'Open a workspace folder first to bind an account.';
      this.emitState();
      return;
    }

    let targetEmail = email;
    if (targetEmail === undefined) {
      const accounts = this.store.listAccounts();
      const currentBound = this.workspaceBinding?.boundEmail;
      const items: Array<vscode.QuickPickItem & { email?: string }> = [
        ...(currentBound
          ? [{ label: '$(circle-slash) Unbind Workspace Account', description: `Currently bound to ${currentBound}`, email: '' }]
          : []),
        ...accounts.map((acc) => ({
          label: acc.label ? `${acc.label} (${acc.email})` : acc.email,
          description: acc.email === currentBound ? 'Currently bound' : acc.email === this.activeEmail ? 'Active' : '',
          email: acc.email,
        })),
      ];
      if (items.length === 0) {
        this.lastError = 'No saved accounts available to bind.';
        this.emitState();
        return;
      }
      const picked = await vscode.window.showQuickPick(items, {
        placeHolder: `Select preferred account for workspace "${folder.name}"`,
      });
      if (!picked) {
        return;
      }
      targetEmail = picked.email;
    }

    const updated = await setActiveWorkspaceBinding(this.context, targetEmail);
    this.refreshWorkspaceBindingState();
    this.lastNotice = {
      text: updated?.boundEmail
        ? `Workspace "${folder.name}" bound to ${updated.boundEmail}.`
        : `Cleared account binding for workspace "${folder.name}".`,
    };
    this.emitState();
  }

  public async exportAccountsBackup(): Promise<void> {
    const accounts = this.store.listAccounts();
    if (accounts.length === 0) {
      this.lastNotice = { text: 'No saved accounts to export.' };
      this.emitState();
      return;
    }
    const defaultName = `antigravity-accounts-backup-${new Date().toISOString().slice(0, 10)}.json`;
    const dest = await vscode.window.showSaveDialog({
      defaultUri: vscode.Uri.file(defaultName),
      filters: { 'JSON Files': ['json'] },
      saveLabel: 'Export Accounts',
      title: 'Export Antigravity Accounts Metadata',
    });
    if (!dest) {
      return;
    }
    const content = Buffer.from(serializeAccountsBackup(accounts), 'utf-8');
    await vscode.workspace.fs.writeFile(dest, content);
    this.lastNotice = {
      text: `Exported ${accounts.length} account(s) to ${dest.fsPath}.`,
    };
    this.emitState();
  }

  public async importAccountsBackup(): Promise<void> {
    const selected = await vscode.window.showOpenDialog({
      canSelectFiles: true,
      canSelectFolders: false,
      canSelectMany: false,
      filters: { 'JSON Files': ['json'] },
      openLabel: 'Import Accounts',
      title: 'Import Antigravity Accounts Backup',
    });
    if (!selected || selected.length === 0) {
      return;
    }
    try {
      const raw = await vscode.workspace.fs.readFile(selected[0]);
      const entries = parseAccountsBackup(Buffer.from(raw).toString('utf-8'));
      const res = await this.store.importAccountMetadata(entries);
      this.lastNotice = {
        text: `Imported backup: ${res.added} added, ${res.updated} updated. Sign in or refresh accounts needing credentials.`,
      };
      this.emitState();
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : String(err);
      this.emitState();
    }
  }

  public async importFromChromeProfiles(): Promise<void> {
    const discovery = discoverChromeProfiles();
    if (!discovery.executable) {
      this.lastError = 'Google Chrome executable was not found on this machine.';
      this.emitState();
      return;
    }
    if (discovery.accounts.length === 0) {
      this.lastError = 'No signed-in Google accounts found in local Chrome profiles.';
      this.emitState();
      return;
    }

    const existingSet = new Set(this.store.listAccounts().map((a) => a.email));
    const items = discovery.accounts.map((acc) => ({
      label: acc.email,
      description: `Profile: ${acc.profileName}`,
      detail: existingSet.has(acc.email) ? 'Already saved (will refresh credentials)' : 'New account',
      picked: !existingSet.has(acc.email),
      account: acc,
    }));

    const selected = await vscode.window.showQuickPick(items, {
      canPickMany: true,
      placeHolder: 'Select Chrome profile Google accounts to import',
      matchOnDescription: true,
    });
    if (!selected || selected.length === 0) {
      return;
    }

    let imported = 0;
    let failed = 0;

    await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: 'Antigravity Account Manager: Chrome Profile Import',
        cancellable: true,
      },
      async (progress, token) => {
        for (let i = 0; i < selected.length; i++) {
          if (token.isCancellationRequested) {
            break;
          }
          const target = selected[i].account;
          progress.report({
            message: `(${i + 1}/${selected.length}) Waiting for ${target.email}...`,
          });

          try {
            const result = await loginWithGoogleOAuth(false, token, {
              loginHint: target.email,
              selectAccount: false,
              timeoutMs: 45_000,
              closeWindow: true,
              openUrl: (url) =>
                launchChromeProfileApp(discovery.executable!, target.directory, url),
              onCloseWindow: (title) => closeChromeOAuthWindow(title),
            });

            const saved = await this.store.upsertAccount(result.profile, result.tokenInfo, false);
            await this.refreshAccountQuota(saved.email, { force: true, silent: true });
            if (this.shouldCheckHealthOnAdd()) {
              void this.checkAccountHealth(saved.email);
            }
            imported++;
          } catch {
            failed++;
          }
        }
      },
    );

    this.lastNotice = {
      text: `Chrome import finished: ${imported} connected${failed > 0 ? `, ${failed} skipped/failed` : ''}.`,
    };
    this.emitState();
  }

  private getBucketPercentForAutoSwitch(
    account: ManagedAccountPublic,
    bucketPref: AutoSwitchBucket,
  ): number | null {
    const buckets = account.quota?.buckets ?? [];
    if (buckets.length === 0) {
      return null;
    }
    if (bucketPref === 'any') {
      const summary = getQuotaSummary(account);
      return summary.minPercent;
    }
    const found = buckets.find((b) => b.key === bucketPref);
    return found ? found.remainingPercent : getQuotaSummary(account).minPercent;
  }

  private async evaluateAutoSwitch(): Promise<void> {
    if (this.switchingEmail || !this.activeEmail || this.isPromptingAutoSwitch) {
      return;
    }
    const cfg = vscode.workspace.getConfiguration('antigravityAccountManager');
    const mode = cfg.get<AutoSwitchMode>('autoSwitchMode', 'prompt');
    if (mode === 'off') {
      if (this.pendingAutoSwitch) {
        this.pendingAutoSwitch = null;
        this.emitState();
      }
      return;
    }

    const threshold = Math.max(0, Math.min(50, cfg.get<number>('autoSwitchThreshold', 5)));
    const bucketPref = cfg.get<AutoSwitchBucket>('autoSwitchBucket', 'any');
    const active = this.store.getAccount(this.activeEmail);
    if (!active) {
      return;
    }

    const activePct = this.getBucketPercentForAutoSwitch(active, bucketPref);
    if (activePct === null || activePct > threshold) {
      if (this.pendingAutoSwitch) {
        this.pendingAutoSwitch = null;
        this.emitState();
      }
      return;
    }

    const now = Date.now();
    if (now < this.autoSwitchCooldownUntil || now < this.autoSwitchSnoozedUntil) {
      return;
    }

    const candidates = this.store
      .listAccounts()
      .filter(
        (a) =>
          a.email !== this.activeEmail &&
          !a.quota?.reauthRequired &&
          (!a.health || a.health.healthy) &&
          (this.getBucketPercentForAutoSwitch(a, bucketPref) ?? -1) > threshold,
      )
      .sort((a, b) => {
        const pinDiff = (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0);
        if (pinDiff !== 0) return pinDiff;
        return compareAccountsByQuota(a, b);
      });

    const best = candidates[0];
    if (!best) {
      return;
    }

    // Re-verify candidate if stale before switching or prompting
    if (!isQuotaCacheValid(best.quota, this.getQuotaCacheTtlMs(), now)) {
      await this.refreshAccountQuota(best.email, { force: true, silent: true });
    }
    const verifiedCandidate = this.store.getAccount(best.email);
    const candidatePct = verifiedCandidate
      ? this.getBucketPercentForAutoSwitch(verifiedCandidate, bucketPref)
      : null;
    if (!verifiedCandidate || candidatePct === null || candidatePct <= threshold) {
      return;
    }

    if (mode === 'auto') {
      this.autoSwitchCooldownUntil = Date.now() + AUTO_SWITCH_COOLDOWN_MS;
      await this.switchAccount(verifiedCandidate.email);
      return;
    }

    this.pendingAutoSwitch = {
      fromEmail: active.email,
      toEmail: verifiedCandidate.email,
      toLabel: verifiedCandidate.label,
      minPercent: candidatePct,
      reason: `${active.label || active.email} is at ${activePct}% quota.`,
    };
    this.emitState();

    if (!this.isWindowFocused) {
      return;
    }
    const release = await acquireCrossWindowLease();
    if (!release) {
      return;
    }

    this.isPromptingAutoSwitch = true;
    try {
      const targetName = verifiedCandidate.label || verifiedCandidate.email;
      const choice = await vscode.window.showWarningMessage(
        `${active.label || active.email} quota is low (${activePct}%). Switch to ${targetName} (${candidatePct}%)?`,
        'Switch Now',
        'Later (10m)',
        'Disable Prompt',
      );
      if (choice === 'Switch Now') {
        await this.acceptAutoSwitch(verifiedCandidate.email);
      } else if (choice === 'Later (10m)') {
        this.snoozeAutoSwitch();
      } else if (choice === 'Disable Prompt') {
        this.pendingAutoSwitch = null;
        await cfg.update('autoSwitchMode', 'off', vscode.ConfigurationTarget.Global);
        this.emitState();
      }
    } finally {
      this.isPromptingAutoSwitch = false;
      release();
    }
  }

  public async acceptAutoSwitch(email: string): Promise<void> {
    this.autoSwitchCooldownUntil = Date.now() + AUTO_SWITCH_COOLDOWN_MS;
    this.pendingAutoSwitch = null;
    this.emitState();
    await this.switchAccount(email);
  }

  public snoozeAutoSwitch(): void {
    this.autoSwitchSnoozedUntil = Date.now() + AUTO_SWITCH_SNOOZE_MS;
    this.pendingAutoSwitch = null;
    this.emitState();
  }

  public dismissIdleDrain(): void {
    this.idleDrainWarning = null;
    this.emitState();
  }

  public async refreshContextInfo(): Promise<void> {
    const machines = await getLsClientMachineInfos();
    const info = await this.contextMonitor.fetchContext(machines);
    this.contextInfo = info;
    this.emitState();
  }

  public async refreshCacheSummary(): Promise<void> {
    const keepCount = vscode.workspace
      .getConfiguration('antigravityAccountManager')
      .get<number>('cacheKeepCount', 5);
    this.cacheSummary = await this.cacheCleaner.getSummary(keepCount);
    this.emitState();
  }

  public async refreshCompanionInfo(): Promise<void> {
    await Promise.all([this.refreshContextInfo(), this.refreshCacheSummary()]);
  }

  public async cleanIdeCache(): Promise<void> {
    const keepCount = vscode.workspace
      .getConfiguration('antigravityAccountManager')
      .get<number>('cacheKeepCount', 5);
    const plan = await this.cacheCleaner.getCleanPlan(keepCount);
    if (plan.tasks.length === 0 && plan.orphanConversations.length === 0) {
      this.lastNotice = { text: `IDE cache is already clean (keeping ${keepCount} newest tasks).` };
      await this.refreshCacheSummary();
      return;
    }

    const mb = (plan.totalBytes / (1024 * 1024)).toFixed(1);
    const confirm = await vscode.window.showWarningMessage(
      `Clean ${plan.tasks.length} old brain task(s) and ${plan.orphanConversations.length} orphan conversation file(s) (~${mb} MB), keeping the ${keepCount} most recent tasks?`,
      { modal: true },
      'Clean Cache',
    );
    if (confirm !== 'Clean Cache') {
      return;
    }

    const res = await this.cacheCleaner.executeCleanPlan(plan);
    const freedMb = (res.freedBytes / (1024 * 1024)).toFixed(1);
    this.lastNotice = {
      text: `Cache cleaned: removed ${res.deletedTasks} task(s) & ${res.deletedFiles} file(s) (${freedMb} MB freed${res.failedCount > 0 ? `, ${res.failedCount} skipped` : ''}).`,
    };
    await this.refreshCacheSummary();
  }

  public async showMoreActionsMenu(): Promise<void> {
    await this.refreshCacheSummary();
    const cache = this.cacheSummary;
    const cacheDesc = cache
      ? `${(cache.totalBytes / (1024 * 1024)).toFixed(1)} MB total · ${cache.cleanableTaskCount} cleanable`
      : 'Free space from old brain tasks';
    const wsDesc = this.workspaceBinding?.boundEmail
      ? `Bound to ${this.workspaceBinding.boundEmail}`
      : this.workspaceBinding
        ? `Workspace: ${this.workspaceBinding.workspaceName}`
        : 'Open a folder to bind an account';

    type MenuId = 'chrome' | 'bind' | 'export' | 'import' | 'cache' | 'rollback';
    const items: Array<vscode.QuickPickItem & { id: MenuId }> = [
      {
        id: 'chrome',
        label: '$(globe) Import from Chrome Profiles...',
        description: 'Batch sign in using local Chrome Google accounts',
      },
      {
        id: 'bind',
        label: '$(pinned) Bind Account to Workspace...',
        description: wsDesc,
      },
      {
        id: 'export',
        label: '$(export) Export Accounts Backup (JSON)',
        description: 'Save account metadata, nicknames & groups',
      },
      {
        id: 'import',
        label: '$(cloud-upload) Import Accounts Backup (JSON)',
        description: 'Restore metadata from a backup file',
      },
      {
        id: 'cache',
        label: '$(trash) Clean IDE Cache...',
        description: cacheDesc,
      },
      ...(this.rollbackAvailable
        ? [
            {
              id: 'rollback' as const,
              label: '$(discard) Restore Previous Session',
              description: `Rollback to ${this.rollbackAvailable.email}`,
            },
          ]
        : []),
    ];

    const picked = await vscode.window.showQuickPick(items, {
      placeHolder: 'Antigravity Account Manager — More Actions',
    });
    if (!picked) {
      return;
    }

    switch (picked.id) {
      case 'chrome':
        await this.importFromChromeProfiles();
        break;
      case 'bind':
        await this.bindWorkspaceAccount();
        break;
      case 'export':
        await this.exportAccountsBackup();
        break;
      case 'import':
        await this.importAccountsBackup();
        break;
      case 'cache':
        await this.cleanIdeCache();
        break;
      case 'rollback':
        await this.restoreRollbackSession();
        break;
    }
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
    const state = this.getStatePayload();
    if (state.accounts.length === 0) {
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

    // Silently refresh stale caches in the background without blocking QuickPick
    void this.refreshAllQuotas({ force: false, silent: true });

    const sorted = [...state.accounts].sort((a, b) => {
      if (a.email === state.activeEmail) return -1;
      if (b.email === state.activeEmail) return 1;
      return compareAccountsByQuota(a, b);
    });

    const items = sorted.map((acc) => {
      const isActive = acc.email === state.activeEmail;
      const summary = getQuotaSummary(acc);
      const healthTag =
        acc.health && !acc.health.healthy
          ? acc.health.status === 'tos_violation'
            ? ' • [LOCKED: Appeal]'
            : acc.health.status === 'validation_required'
              ? ' • [VERIFY REQUIRED]'
              : ' • [RESTRICTED]'
          : '';
      const actionHint = isActive ? 'Currently active in Antigravity IDE' : 'Click to switch to this account';
      return {
        label: `${isActive ? '$(check) ' : ''}${acc.label ? `${acc.label} (${acc.email})` : acc.email}`,
        description: `${acc.quota?.tierName ? `${acc.quota.tierName} • ` : ''}${summary.headline}${healthTag}`,
        detail: summary.breakdown ? `${summary.breakdown} • ${actionHint}` : actionHint,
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

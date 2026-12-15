export interface OAuthTokenInfo {
  accessToken: string;
  refreshToken: string;
  expiryDateSeconds: number;
  tokenType: string;
  isGcpTos: boolean;
}

export type QuotaBucketKey =
  | 'gemini_5h'
  | 'gemini_weekly'
  | 'claude_gpt_5h'
  | 'claude_gpt_weekly';

export interface QuotaBucketItem {
  key: QuotaBucketKey;
  label: string;
  remainingPercent: number; // 0..100
  resetTime?: string;       // ISO 8601
}

export type SwitchMode = 'inPlace' | 'reloadWindow' | 'restartIde';
export type AutoSwitchMode = 'off' | 'prompt' | 'auto';
export type AutoSwitchBucket = 'any' | QuotaBucketKey;

export interface BucketBurnRate {
  ratePerHourPercent: number;
  estimatedMinutesLeft: number;
  label: string;
}

export interface AccountQuotaSnapshot {
  tierName?: string;
  tierId?: string;
  availableCredits?: number;
  projectId?: string;
  buckets: QuotaBucketItem[];
  burnRates?: Partial<Record<QuotaBucketKey, BucketBurnRate>>;
  fetchedAt: number;
  error?: string;
  reauthRequired?: boolean;
}

export type AccountHealthStatus =
  | 'ok'
  | 'quota_exhausted'
  | 'tos_violation'
  | 'validation_required'
  | 'region_restricted'
  | 'unknown_error';

export interface AccountHealthInfo {
  status: AccountHealthStatus;
  healthy: boolean;
  message: string;
  httpStatus?: number;
  actionUrl?: string;
  actionLabel?: string;
  checkedAt: number;
}

export interface ManagedAccountPublic {
  email: string;
  name?: string;
  picture?: string;
  label?: string;
  group?: string;
  pinned?: boolean;
  isGcpTos: boolean;
  addedAt: number;
  lastUsedAt?: number;
  quota?: AccountQuotaSnapshot;
  health?: AccountHealthInfo;
}

export interface WorkspaceBindingState {
  workspacePath: string;
  workspaceName: string;
  boundEmail?: string;
  mismatch: boolean;
}

export interface PendingAutoSwitchOffer {
  fromEmail: string;
  toEmail: string;
  toLabel?: string;
  minPercent: number;
  reason: string;
}

export interface ContextAgentSummary {
  cascadeId: string;
  label: string;
  isSubagent: boolean;
  running: boolean;
  usedTokens: number;
  maxTokens: number;
}

export interface ContextWindowInfo {
  cascadeId: string;
  title: string;
  model?: string;
  usedTokens: number;
  maxTokens: number;
  checkpointIndex?: number;
  truncated?: boolean;
  running: boolean;
  agents?: ContextAgentSummary[];
  fetchedAt: number;
}

export interface CacheSummaryInfo {
  totalBytes: number;
  brainSize: number;
  conversationsSize: number;
  taskCount: number;
  cleanableTaskCount: number;
  cleanableBytes: number;
  keepCount: number;
}

export interface RollbackInfo {
  email: string;
  capturedAt: number;
}

export interface DashboardStatePayload {
  accounts: ManagedAccountPublic[];
  activeEmail: string | null;
  ideSupported: boolean;
  switchMode: SwitchMode;
  isRefreshingAll: boolean;
  refreshingEmails: string[];
  isCheckingAllHealth: boolean;
  checkingHealthEmails: string[];
  switchingEmail: string | null;
  lastError: string | null;
  lastNotice: { text: string; showReloadAction?: boolean } | null;
  idleDrainWarning?: string | null;
  workspaceBinding?: WorkspaceBindingState | null;
  pendingAutoSwitch?: PendingAutoSwitchOffer | null;
  rollbackAvailable?: RollbackInfo | null;
  contextInfo?: ContextWindowInfo | null;
  cacheSummary?: CacheSummaryInfo | null;
}

export type WebviewToExtensionMessage =
  | { type: 'ready' }
  | { type: 'addAccount' }
  | { type: 'captureCurrent' }
  | { type: 'importChromeProfiles' }
  | { type: 'exportAccounts' }
  | { type: 'importAccounts' }
  | { type: 'refreshAll' }
  | { type: 'refreshAccount'; email: string }
  | { type: 'checkAllHealth' }
  | { type: 'checkHealth'; email: string }
  | { type: 'openExternalUrl'; url: string }
  | { type: 'switchAccount'; email: string; restartIde?: boolean }
  | { type: 'restoreRollback' }
  | { type: 'removeAccount'; email: string }
  | { type: 'renameLabel'; email: string; label: string }
  | { type: 'setAccountGroup'; email: string; group: string }
  | { type: 'togglePin'; email: string }
  | { type: 'bindWorkspace'; email?: string }
  | { type: 'acceptAutoSwitch'; email: string }
  | { type: 'snoozeAutoSwitch' }
  | { type: 'dismissIdleDrain' }
  | { type: 'refreshCompanion' }
  | { type: 'cleanCache' }
  | { type: 'openMoreMenu' }
  | { type: 'reloadWindow' }
  | { type: 'openDashboard' }
  | { type: 'dismissNotice' };

export type ExtensionToWebviewMessage =
  | { type: 'state'; payload: DashboardStatePayload };

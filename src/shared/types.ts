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

export interface AccountQuotaSnapshot {
  tierName?: string;
  tierId?: string;
  availableCredits?: number;
  projectId?: string;
  buckets: QuotaBucketItem[];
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
  isGcpTos: boolean;
  addedAt: number;
  lastUsedAt?: number;
  quota?: AccountQuotaSnapshot;
  health?: AccountHealthInfo;
}

export interface DashboardStatePayload {
  accounts: ManagedAccountPublic[];
  activeEmail: string | null;
  ideSupported: boolean;
  isRefreshingAll: boolean;
  refreshingEmails: string[];
  isCheckingAllHealth: boolean;
  checkingHealthEmails: string[];
  switchingEmail: string | null;
  lastError: string | null;
  lastNotice: { text: string; showReloadAction?: boolean } | null;
}

export type WebviewToExtensionMessage =
  | { type: 'ready' }
  | { type: 'addAccount' }
  | { type: 'captureCurrent' }
  | { type: 'refreshAll' }
  | { type: 'refreshAccount'; email: string }
  | { type: 'checkAllHealth' }
  | { type: 'checkHealth'; email: string }
  | { type: 'openExternalUrl'; url: string }
  | { type: 'switchAccount'; email: string; restartIde?: boolean }
  | { type: 'removeAccount'; email: string }
  | { type: 'renameLabel'; email: string; label: string }
  | { type: 'reloadWindow' }
  | { type: 'openDashboard' }
  | { type: 'dismissNotice' };

export type ExtensionToWebviewMessage =
  | { type: 'state'; payload: DashboardStatePayload };

import * as vscode from 'vscode';
import type {
  AccountHealthInfo,
  AccountQuotaSnapshot,
  ManagedAccountPublic,
  OAuthTokenInfo,
} from '../shared/types';

const ACCOUNTS_KEY = 'antigravityAccountManager.accounts.v1';
const SECRET_PREFIX = 'antigravityAccountManager.token.';

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

interface StoredState {
  version: 1;
  accounts: Record<string, ManagedAccountPublic>;
  activeEmail?: string | null;
}

export class AccountStore {
  private cachedState: StoredState | null = null;

  constructor(private readonly context: vscode.ExtensionContext) {}

  private readState(): StoredState {
    if (this.cachedState) {
      return this.cachedState;
    }
    const raw = this.context.globalState.get<StoredState>(ACCOUNTS_KEY);
    if (!raw || raw.version !== 1 || !raw.accounts) {
      this.cachedState = { version: 1, accounts: {} };
      return this.cachedState;
    }
    const accounts: Record<string, ManagedAccountPublic> = {};
    for (const [k, acc] of Object.entries(raw.accounts)) {
      const quota =
        acc.quota && Array.isArray(acc.quota.buckets) ? acc.quota : undefined;
      accounts[k] = { ...acc, quota };
    }
    this.cachedState = {
      version: 1,
      accounts,
      activeEmail: raw.activeEmail ?? null,
    };
    return this.cachedState;
  }

  private async writeState(state: StoredState): Promise<void> {
    this.cachedState = state;
    await this.context.globalState.update(ACCOUNTS_KEY, state);
  }

  public getActiveEmail(): string | null {
    return this.readState().activeEmail ?? null;
  }

  public async setActiveEmail(email: string | null): Promise<void> {
    const normalized = email ? normalizeEmail(email) : null;
    const state = this.readState();
    if ((state.activeEmail ?? null) === normalized) {
      return;
    }
    state.activeEmail = normalized;
    await this.writeState(state);
  }

  public listAccounts(): ManagedAccountPublic[] {
    const state = this.readState();
    return Object.values(state.accounts).sort((a, b) => a.addedAt - b.addedAt);
  }

  public getAccount(email: string): ManagedAccountPublic | undefined {
    const key = normalizeEmail(email);
    return this.readState().accounts[key];
  }

  public async getToken(email: string): Promise<OAuthTokenInfo | null> {
    const key = normalizeEmail(email);
    const raw = await this.context.secrets.get(`${SECRET_PREFIX}${key}`);
    if (!raw) {
      return null;
    }
    try {
      return JSON.parse(raw) as OAuthTokenInfo;
    } catch {
      return null;
    }
  }

  public async saveToken(email: string, tokenInfo: OAuthTokenInfo): Promise<void> {
    const key = normalizeEmail(email);
    await this.context.secrets.store(`${SECRET_PREFIX}${key}`, JSON.stringify(tokenInfo));
  }

  public async upsertAccount(
    profile: { email: string; name?: string; picture?: string },
    tokenInfo: OAuthTokenInfo,
    markUsed = false,
  ): Promise<ManagedAccountPublic> {
    const key = normalizeEmail(profile.email);
    await this.saveToken(key, tokenInfo);

    const state = this.readState();
    const existing = state.accounts[key];
    const now = Date.now();

    const updated: ManagedAccountPublic = {
      email: key,
      name: profile.name ?? existing?.name,
      picture: profile.picture ?? existing?.picture,
      label: existing?.label,
      isGcpTos: Boolean(tokenInfo.isGcpTos),
      addedAt: existing?.addedAt ?? now,
      lastUsedAt: markUsed ? now : existing?.lastUsedAt,
      quota: existing?.quota,
      health: existing?.health,
    };

    state.accounts[key] = updated;
    await this.writeState(state);
    return updated;
  }

  public async updateQuota(email: string, quota: AccountQuotaSnapshot): Promise<void> {
    const key = normalizeEmail(email);
    const state = this.readState();
    const existing = state.accounts[key];
    if (!existing) {
      return;
    }
    state.accounts[key] = { ...existing, quota };
    await this.writeState(state);
  }

  public async updateHealth(email: string, health: AccountHealthInfo): Promise<void> {
    const key = normalizeEmail(email);
    const state = this.readState();
    const existing = state.accounts[key];
    if (!existing) {
      return;
    }
    state.accounts[key] = { ...existing, health };
    await this.writeState(state);
  }

  public async updateLabel(email: string, label: string): Promise<void> {
    const key = normalizeEmail(email);
    const state = this.readState();
    const existing = state.accounts[key];
    if (!existing) {
      return;
    }
    const trimmed = label.trim();
    state.accounts[key] = {
      ...existing,
      label: trimmed.length > 0 ? trimmed : undefined,
    };
    await this.writeState(state);
  }

  public async markUsed(email: string): Promise<void> {
    const key = normalizeEmail(email);
    const state = this.readState();
    const existing = state.accounts[key];
    if (!existing) {
      return;
    }
    state.accounts[key] = { ...existing, lastUsedAt: Date.now() };
    await this.writeState(state);
  }

  public async removeAccount(email: string): Promise<void> {
    const key = normalizeEmail(email);
    await this.context.secrets.delete(`${SECRET_PREFIX}${key}`);
    const state = this.readState();
    delete state.accounts[key];
    await this.writeState(state);
  }
}

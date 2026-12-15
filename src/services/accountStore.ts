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
}

export class AccountStore {
  constructor(private readonly context: vscode.ExtensionContext) {}

  private readState(): StoredState {
    const raw = this.context.globalState.get<StoredState>(ACCOUNTS_KEY);
    if (!raw || raw.version !== 1 || !raw.accounts) {
      return { version: 1, accounts: {} };
    }
    const accounts: Record<string, ManagedAccountPublic> = {};
    for (const [k, acc] of Object.entries(raw.accounts)) {
      const quota =
        acc.quota && Array.isArray(acc.quota.buckets) ? acc.quota : undefined;
      accounts[k] = { ...acc, quota };
    }
    return { version: 1, accounts };
  }

  private async writeState(state: StoredState): Promise<void> {
    await this.context.globalState.update(ACCOUNTS_KEY, state);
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

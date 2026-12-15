import type { ManagedAccountPublic } from '../shared/types';

export const BACKUP_SCHEMA_V1 = 'antigravity-account-manager.backup.v1';

export interface BackupAccountEntry {
  email: string;
  name?: string;
  picture?: string;
  label?: string;
  group?: string;
  pinned?: boolean;
  isGcpTos?: boolean;
  addedAt?: number;
  lastUsedAt?: number;
}

export interface AccountsBackupPayload {
  schema: string;
  version: number;
  exportedAt: string;
  accounts: BackupAccountEntry[];
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function serializeAccountsBackup(accounts: ManagedAccountPublic[]): string {
  const payload: AccountsBackupPayload = {
    schema: BACKUP_SCHEMA_V1,
    version: 1,
    exportedAt: new Date().toISOString(),
    accounts: accounts.map((acc) => ({
      email: acc.email,
      name: acc.name,
      picture: acc.picture,
      label: acc.label,
      group: acc.group,
      pinned: acc.pinned,
      isGcpTos: acc.isGcpTos,
      addedAt: acc.addedAt,
      lastUsedAt: acc.lastUsedAt,
    })),
  };
  return JSON.stringify(payload, null, 2);
}

export function parseAccountsBackup(jsonText: string): BackupAccountEntry[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    throw new Error('The selected file is not valid JSON.');
  }

  let rawList: unknown[] = [];
  if (Array.isArray(parsed)) {
    rawList = parsed;
  } else if (
    parsed &&
    typeof parsed === 'object' &&
    'accounts' in parsed &&
    Array.isArray((parsed as { accounts: unknown }).accounts)
  ) {
    rawList = (parsed as { accounts: unknown[] }).accounts;
  } else {
    throw new Error('Unrecognized accounts backup format.');
  }

  const valid: BackupAccountEntry[] = [];
  for (const item of rawList) {
    if (!item || typeof item !== 'object') {
      continue;
    }
    const obj = item as Record<string, unknown>;
    const rawEmail = typeof obj.email === 'string' ? obj.email.trim().toLowerCase() : '';
    if (!rawEmail || !EMAIL_RE.test(rawEmail)) {
      continue;
    }
    valid.push({
      email: rawEmail,
      name: typeof obj.name === 'string' ? obj.name : typeof obj.displayName === 'string' ? obj.displayName : undefined,
      picture:
        typeof obj.picture === 'string'
          ? obj.picture
          : typeof obj.profilePictureUrl === 'string'
            ? obj.profilePictureUrl
            : undefined,
      label: typeof obj.label === 'string' ? obj.label : undefined,
      group: typeof obj.group === 'string' ? obj.group : undefined,
      pinned: typeof obj.pinned === 'boolean' ? obj.pinned : undefined,
      isGcpTos: typeof obj.isGcpTos === 'boolean' ? obj.isGcpTos : false,
      addedAt: typeof obj.addedAt === 'number' && Number.isFinite(obj.addedAt) ? obj.addedAt : undefined,
      lastUsedAt:
        typeof obj.lastUsedAt === 'number' && Number.isFinite(obj.lastUsedAt)
          ? obj.lastUsedAt
          : undefined,
    });
  }

  if (valid.length === 0) {
    throw new Error('No valid account entries found in backup file.');
  }

  return valid;
}

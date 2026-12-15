import * as vscode from 'vscode';
import type { OAuthTokenInfo } from '../shared/types';

export interface LsClientMachineInfo {
  host: string;
  resource: string;
  port: number;
  csrfToken: string;
  homeDir: string;
}

interface UnifiedStateTopicSubscription {
  getState?(): unknown;
  onDidChange: vscode.Event<unknown>;
}

interface AntigravityUnifiedStateSyncApi {
  subscribe?(topic: string): Promise<UnifiedStateTopicSubscription>;
  pushUpdate?(req: {
    topicName: string;
    appliedUpdate: {
      key: string;
      newRow?: { value: string; eTag: number | bigint };
    };
  }): Promise<void>;
  OAuthPreferences?: {
    getOAuthTokenInfo(): Promise<OAuthTokenInfo | null>;
    setOAuthTokenInfo(info: OAuthTokenInfo | null): Promise<void>;
    getAuthState(): Promise<string>;
  };
  UserStatus?: {
    getUserStatus(): Promise<string>;
    clearUserStatus(): Promise<void>;
  };
  LsClientMachineInfos?: {
    getLsClientMachineInfos(): Promise<LsClientMachineInfo[]>;
  };
}

function getSyncApi(): AntigravityUnifiedStateSyncApi | undefined {
  return (vscode as unknown as { antigravityUnifiedStateSync?: AntigravityUnifiedStateSyncApi })
    .antigravityUnifiedStateSync;
}

export function isUnifiedStateSyncAvailable(): boolean {
  const api = getSyncApi();
  return Boolean(api?.OAuthPreferences?.getOAuthTokenInfo && api?.OAuthPreferences?.setOAuthTokenInfo);
}

export async function getActiveOAuthTokenInfo(): Promise<OAuthTokenInfo | null> {
  const api = getSyncApi();
  if (!api?.OAuthPreferences?.getOAuthTokenInfo) {
    return null;
  }
  try {
    return await api.OAuthPreferences.getOAuthTokenInfo();
  } catch {
    return null;
  }
}

export async function setActiveOAuthTokenInfo(info: OAuthTokenInfo | null): Promise<boolean> {
  const api = getSyncApi();
  if (!api?.OAuthPreferences?.setOAuthTokenInfo) {
    return false;
  }
  await api.OAuthPreferences.setOAuthTokenInfo(info);
  return true;
}

export async function getActiveUserStatusBase64(): Promise<string> {
  const api = getSyncApi();
  if (!api?.UserStatus?.getUserStatus) {
    return '';
  }
  try {
    return (await api.UserStatus.getUserStatus()) || '';
  } catch {
    return '';
  }
}

export async function clearActiveUserStatus(): Promise<void> {
  const api = getSyncApi();
  if (api?.UserStatus?.clearUserStatus) {
    await api.UserStatus.clearUserStatus();
  }
}

export async function pushActiveUserStatusRaw(encodedBase64: string): Promise<void> {
  const api = getSyncApi();
  if (!api?.pushUpdate) {
    await clearActiveUserStatus();
    return;
  }
  await api.pushUpdate({
    topicName: 'uss-userStatus',
    appliedUpdate: {
      key: 'userStatusSentinelKey',
      newRow: { value: encodedBase64, eTag: 0 },
    },
  });
}

export async function pushActiveUserStatus(email: string, name?: string): Promise<void> {
  const api = getSyncApi();
  if (!api?.pushUpdate) {
    await clearActiveUserStatus();
    return;
  }
  const { ProtobufUtils } = await import('./protobufUtils');
  const encoded = ProtobufUtils.encodeUserStatusPayloadBase64(email, name);
  await pushActiveUserStatusRaw(encoded);
}

export async function pushActiveAuthStateSignedIn(isGcpTos: boolean): Promise<void> {
  const api = getSyncApi();
  if (!api?.pushUpdate) {
    return;
  }
  await api.pushUpdate({
    topicName: 'uss-oauth',
    appliedUpdate: {
      key: 'authStateWithContextSentinelKey',
      newRow: {
        value: JSON.stringify({
          state: 'signedIn',
          context: {
            project: '',
            showProjectError: false,
            errorMessage: '',
            ineligibleMessage: '',
            verificationUrl: '',
            isGcpTos,
            browserOpenFailed: false,
            appealUrl: '',
            appealLinkText: '',
          },
        }),
        eTag: 0,
      },
    },
  });
}

export async function getActiveAuthState(): Promise<string | null> {
  const api = getSyncApi();
  if (!api?.OAuthPreferences?.getAuthState) {
    return null;
  }
  try {
    return await api.OAuthPreferences.getAuthState();
  } catch {
    return null;
  }
}

export async function getLsClientMachineInfos(): Promise<LsClientMachineInfo[]> {
  const api = getSyncApi();
  if (!api?.LsClientMachineInfos?.getLsClientMachineInfos) {
    return [];
  }
  try {
    return await api.LsClientMachineInfos.getLsClientMachineInfos();
  } catch {
    return [];
  }
}

export async function subscribeOAuthChanges(
  onChange: () => void,
): Promise<vscode.Disposable> {
  return subscribeTopicChanges('uss-oauth', onChange);
}

export async function subscribeLsMachineInfoChanges(
  onChange: () => void,
): Promise<vscode.Disposable> {
  return subscribeTopicChanges('uss-lsClientMachineInfos', onChange);
}

async function subscribeTopicChanges(
  topic: string,
  onChange: () => void,
): Promise<vscode.Disposable> {
  const api = getSyncApi();
  if (!api?.subscribe) {
    return new vscode.Disposable(() => {});
  }
  try {
    const sub = await api.subscribe(topic);
    const listener = sub.onDidChange(() => onChange());
    return new vscode.Disposable(() => {
      try {
        listener.dispose();
      } catch {
        // Ignore disposal errors on host shutdown
      }
    });
  } catch {
    return new vscode.Disposable(() => {});
  }
}

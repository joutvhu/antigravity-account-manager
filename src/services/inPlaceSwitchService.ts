import * as vscode from 'vscode';
import type { OAuthTokenInfo } from '../shared/types';
import {
  getActiveOAuthTokenInfo,
  getActiveUserStatusBase64,
  pushActiveAuthStateSignedIn,
  pushActiveUserStatus,
  pushActiveUserStatusRaw,
  setActiveOAuthTokenInfo,
} from './antigravityApi';
import type { RollbackSessionRecord } from './accountStore';
import {
  buildUserStatusJson,
  loadUserStatusCodecFromAppRoot,
  type CatalogResponse,
  type UserStatusCodec,
} from './ideConfigService';
import { writeOsAntigravityCredential } from './osCredentialService';
import { ProtobufUtils } from './protobufUtils';

const CLOUDCODE_PROD_URL = 'https://cloudcode-pa.googleapis.com';

async function fetchFullUserStatusPayload(
  email: string,
  name: string | undefined,
  picture: string | undefined,
  tokenInfo: OAuthTokenInfo,
  codec: UserStatusCodec,
): Promise<string | null> {
  if (tokenInfo.isGcpTos) {
    return null;
  }
  try {
    const headers = {
      Authorization: `Bearer ${tokenInfo.accessToken}`,
      'Content-Type': 'application/json',
    };
    const loadRes = await fetch(`${CLOUDCODE_PROD_URL}/v1internal:loadCodeAssist`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        metadata: { ideName: 'antigravity', ideType: 'ANTIGRAVITY' },
      }),
      signal: AbortSignal.timeout(8000),
    });
    if (!loadRes.ok) {
      return null;
    }
    const info = (await loadRes.json()) as {
      cloudaicompanionProject?: string | { id?: string };
      paidTier?: unknown;
    };
    const project =
      typeof info.cloudaicompanionProject === 'string'
        ? info.cloudaicompanionProject
        : info.cloudaicompanionProject?.id;
    if (!project) {
      return null;
    }

    const [catalogRes, userInfoRes] = await Promise.all([
      fetch(`${CLOUDCODE_PROD_URL}/v1internal:fetchAvailableModels`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ project }),
        signal: AbortSignal.timeout(8000),
      }),
      fetch(`${CLOUDCODE_PROD_URL}/v1internal:fetchUserInfo`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ project }),
        signal: AbortSignal.timeout(8000),
      }).catch(() => null),
    ]);

    const catalog = catalogRes.ok ? ((await catalogRes.json()) as CatalogResponse) : undefined;
    const userSettings =
      userInfoRes && userInfoRes.ok
        ? ((await userInfoRes.json()) as {
            userSettings?: { telemetryEnabled?: boolean; userDataCollectionForceDisabled?: boolean };
          }).userSettings
        : undefined;

    const json = buildUserStatusJson({
      catalog,
      userSettings,
      identity: { email, name, picture },
      paidTier: info.paidTier,
    });
    const encoded = codec.encode(json);
    const decoded = codec.decode(encoded);
    if (String(decoded.email || '').trim().toLowerCase() !== email.trim().toLowerCase()) {
      return null;
    }
    return encoded;
  } catch {
    return null;
  }
}

function extractEmail(base64Status: string, codec: UserStatusCodec | null): string | null {
  if (!base64Status) {
    return null;
  }
  if (codec) {
    try {
      const decoded = codec.decode(base64Status);
      const email = typeof decoded.email === 'string' ? decoded.email.trim().toLowerCase() : '';
      if (email) {
        return email;
      }
    } catch {
      // Fallback to regex scan
    }
  }
  return ProtobufUtils.extractEmailFromUserStatusBase64(base64Status);
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

export async function canPerformInPlaceSwitch(): Promise<boolean> {
  const commands = await vscode.commands.getCommands(true);
  return (
    commands.includes('antigravity.handleAuthRefresh') &&
    commands.includes('antigravity.restartLanguageServer')
  );
}

export async function captureCurrentIdeRollback(): Promise<RollbackSessionRecord | null> {
  const tokenInfo = await getActiveOAuthTokenInfo();
  const userStatusBase64 = await getActiveUserStatusBase64();
  if (!tokenInfo?.accessToken || !userStatusBase64) {
    return null;
  }
  const codec = loadUserStatusCodecFromAppRoot(vscode.env.appRoot);
  const email = extractEmail(userStatusBase64, codec);
  if (!email) {
    return null;
  }
  return {
    email,
    tokenInfo,
    userStatusBase64,
    capturedAt: Date.now(),
  };
}

async function applyInPlaceSession(params: {
  email: string;
  name?: string;
  tokenInfo: OAuthTokenInfo;
  userStatusBase64: string | null;
  codec: UserStatusCodec | null;
}): Promise<void> {
  const { email, name, tokenInfo, userStatusBase64, codec } = params;

  const osCredOk = await writeOsAntigravityCredential(email, tokenInfo);
  if (!osCredOk) {
    throw new Error('Failed to update OS credential store (gemini:antigravity).');
  }

  await setActiveOAuthTokenInfo(tokenInfo);
  await pushActiveAuthStateSignedIn(Boolean(tokenInfo.isGcpTos)).catch(() => undefined);
  if (userStatusBase64) {
    await pushActiveUserStatusRaw(userStatusBase64);
  } else {
    await pushActiveUserStatus(email, name);
  }

  // Wait up to 3s for UnifiedStateSync to reflect the new token and email
  const expectedEmail = email.trim().toLowerCase();
  for (let attempt = 0; attempt < 30; attempt++) {
    const currentToken = await getActiveOAuthTokenInfo();
    const currentStatus = await getActiveUserStatusBase64();
    const currentEmail = extractEmail(currentStatus, codec);
    if (currentToken?.accessToken === tokenInfo.accessToken && currentEmail === expectedEmail) {
      break;
    }
    if (attempt === 29) {
      throw new Error('The IDE did not synchronize the selected account in-place.');
    }
    await sleep(100);
  }

  await vscode.commands.executeCommand('antigravity.handleAuthRefresh');
  await vscode.commands.executeCommand('antigravity.restartLanguageServer');

  const postToken = await getActiveOAuthTokenInfo();
  const postEmail = extractEmail(await getActiveUserStatusBase64(), codec);
  if (postToken?.accessToken !== tokenInfo.accessToken || postEmail !== expectedEmail) {
    throw new Error('Account verification failed after restarting the language server.');
  }
}

/**
 * Performs an in-place account switch without reloading the IDE window,
 * saving a rollback snapshot and automatically restoring it if verification fails.
 */
export async function performInPlaceAccountSwitch(params: {
  target: {
    email: string;
    name?: string;
    picture?: string;
    tokenInfo: OAuthTokenInfo;
  };
  saveRollback: (record: RollbackSessionRecord) => Promise<void>;
}): Promise<{ rolledBack: boolean; error?: string }> {
  const { target, saveRollback } = params;
  const codec = loadUserStatusCodecFromAppRoot(vscode.env.appRoot);

  const previous = await captureCurrentIdeRollback();
  if (previous) {
    await saveRollback(previous);
  }

  const encodedStatus = codec
    ? await fetchFullUserStatusPayload(
        target.email,
        target.name,
        target.picture,
        target.tokenInfo,
        codec,
      )
    : null;

  try {
    await applyInPlaceSession({
      email: target.email,
      name: target.name,
      tokenInfo: target.tokenInfo,
      userStatusBase64: encodedStatus,
      codec,
    });
    return { rolledBack: false };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (previous) {
      try {
        await applyInPlaceSession({
          email: previous.email,
          tokenInfo: previous.tokenInfo,
          userStatusBase64: previous.userStatusBase64,
          codec,
        });
        return {
          rolledBack: true,
          error: `In-place switch failed (${msg}); previous account ${previous.email} was restored.`,
        };
      } catch {
        throw new Error(
          `In-place switch failed (${msg}) and automatic rollback could not be verified. Use Restore Previous Session or Reload Window.`,
        );
      }
    }
    throw err;
  }
}

export async function restoreSavedRollbackSession(
  rollback: RollbackSessionRecord,
): Promise<void> {
  const codec = loadUserStatusCodecFromAppRoot(vscode.env.appRoot);
  await applyInPlaceSession({
    email: rollback.email,
    tokenInfo: rollback.tokenInfo,
    userStatusBase64: rollback.userStatusBase64,
    codec,
  });
}

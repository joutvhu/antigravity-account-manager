import * as crypto from 'node:crypto';
import * as http from 'node:http';
import * as vscode from 'vscode';
import type { OAuthTokenInfo } from '../shared/types';
import { extractInstalledOAuthConfig } from './ideConfigService';

// Desktop OAuth client credentials matching Antigravity IDE's cloudCode/common/oauthClient.js
const OAUTH_CLIENTS = {
  standard: {
    clientId: Buffer.from(
      'MTA3MTAwNjA2MDU5MS10bWhzc2luMmgyMWxjcmUyMzV2dG9sb2poNGc0MDNlcC5hcHBzLmdvb2dsZXVzZXJjb250ZW50LmNvbQ==',
      'base64',
    ).toString('utf-8'),
    clientSecret: Buffer.from(
      'R09DU1BYLUs1OEZXUjQ4NkxkTEoxbUxCOHNYQzR6NnFEQWY=',
      'base64',
    ).toString('utf-8'),
  },
  gcp: {
    clientId: Buffer.from(
      'ODg0MzU0OTE5MDUyLTM2dHJjMWpqYjN0Z3VpYWMyb3Y2Y29kMjY4YzVibGguYXBwcy5nb29nbGV1c2VyY29udGVudC5jb20=',
      'base64',
    ).toString('utf-8'),
    clientSecret: Buffer.from(
      'R09DU1BYLTlZUVdwRjdSV0RDMFFUZGotWXhLTWdSMFp0c1g=',
      'base64',
    ).toString('utf-8'),
  },
} as const;

const SCOPES = [
  'https://www.googleapis.com/auth/cloud-platform',
  'https://www.googleapis.com/auth/userinfo.email',
  'https://www.googleapis.com/auth/userinfo.profile',
  'https://www.googleapis.com/auth/cclog',
  'https://www.googleapis.com/auth/experimentsandconfigs',
];

const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GOOGLE_USERINFO_URL = 'https://www.googleapis.com/oauth2/v2/userinfo';
const OAUTH_TIMEOUT_MS = 5 * 60 * 1000;

export interface GoogleUserProfile {
  email: string;
  name?: string;
  picture?: string;
}

export class OAuthPermanentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OAuthPermanentError';
  }
}

function getClientCreds(isGcpTos: boolean): {
  clientId: string;
  clientSecret: string;
  scopes: string[];
} {
  if (!isGcpTos) {
    const installed = extractInstalledOAuthConfig(vscode.env.appRoot);
    if (installed) {
      return {
        clientId: installed.clientId,
        clientSecret: installed.clientSecret,
        scopes: installed.scopes,
      };
    }
    return { ...OAUTH_CLIENTS.standard, scopes: SCOPES };
  }
  return { ...OAUTH_CLIENTS.gcp, scopes: SCOPES };
}

function renderCallbackHtml(
  title: string,
  message: string,
  success: boolean,
  windowTitle = 'Antigravity Account Manager',
  autoClose = false,
): { html: string; nonce: string } {
  const color = success ? '#22c55e' : '#ef4444';
  const symbol = success ? '✓' : '✕';
  const nonce = crypto.randomBytes(16).toString('base64');
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${windowTitle}</title>
  <style nonce="${nonce}">
    body {
      margin: 0; min-height: 100vh; display: grid; place-items: center;
      background: #0d1117; color: #e6edf3;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    }
    .card {
      max-width: 420px; padding: 32px; border-radius: 12px;
      background: #161b22; border: 1px solid #30363d; text-align: center;
    }
    .badge {
      width: 48px; height: 48px; margin: 0 auto 16px; border-radius: 50%;
      display: grid; place-items: center; font-size: 24px; font-weight: 700;
      color: ${color}; background: ${color}20; border: 1px solid ${color}55;
    }
    h1 { font-size: 18px; margin: 0 0 8px; }
    p { font-size: 14px; color: #8b949e; margin: 0; line-height: 1.5; }
  </style>
</head>
<body>
  <div class="card">
    <div class="badge">${symbol}</div>
    <h1>${title}</h1>
    <p>${message}</p>
  </div>
  ${
    autoClose
      ? `<script nonce="${nonce}">setTimeout(() => window.close(), 150);</script>`
      : ''
  }
</body>
</html>`;
  return { html, nonce };
}

export interface GoogleOAuthOptions {
  loginHint?: string;
  selectAccount?: boolean;
  timeoutMs?: number;
  closeWindow?: boolean;
  openUrl?: (url: string) => Promise<boolean> | boolean;
  onCloseWindow?: (windowTitle: string) => Promise<unknown> | unknown;
}

export async function loginWithGoogleOAuth(
  isGcpTos = false,
  cancellationToken?: vscode.CancellationToken,
  options: GoogleOAuthOptions = {},
): Promise<{ tokenInfo: OAuthTokenInfo; profile: GoogleUserProfile }> {
  const state = crypto.randomBytes(24).toString('hex');
  const codeVerifier = crypto.randomBytes(48).toString('base64url');
  const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');
  const creds = getClientCreds(isGcpTos);

  const server = http.createServer();
  const port = await new Promise<number>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject);
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        reject(new Error('Failed to bind local OAuth callback port.'));
        return;
      }
      resolve(addr.port);
    });
  });

  const redirectUri = `http://localhost:${port}/oauth-callback`;
  const timeoutMs =
    options.timeoutMs && options.timeoutMs > 0 ? options.timeoutMs : OAUTH_TIMEOUT_MS;

  const codePromise = new Promise<string>((resolve, reject) => {
    let settled = false;
    let cancelSub: vscode.Disposable | undefined;

    const finish = (fn: () => void) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      cancelSub?.dispose();
      try {
        server.closeAllConnections?.();
        server.close();
      } catch {
        // Ignore close errors
      }
      fn();
    };

    const timer = setTimeout(() => {
      finish(() => reject(new Error('Timed out waiting for Google sign-in.')));
    }, timeoutMs);

    if (cancellationToken) {
      if (cancellationToken.isCancellationRequested) {
        finish(() => reject(new Error('Sign-in cancelled.')));
        return;
      }
      cancelSub = cancellationToken.onCancellationRequested(() => {
        finish(() => reject(new Error('Sign-in cancelled.')));
      });
    }

    const sendPage = (
      res: http.ServerResponse,
      status: number,
      title: string,
      message: string,
      success: boolean,
    ) => {
      const windowTitle = options.closeWindow
        ? `Antigravity OAuth ${crypto.randomBytes(8).toString('hex')}`
        : 'Antigravity Account Manager';
      const page = renderCallbackHtml(
        title,
        message,
        success,
        windowTitle,
        Boolean(options.closeWindow),
      );
      res.writeHead(status, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'Content-Security-Policy': `default-src 'none'; script-src 'nonce-${page.nonce}'; style-src 'nonce-${page.nonce}'`,
      });
      res.end(page.html);
      if (options.closeWindow && options.onCloseWindow) {
        void Promise.resolve(options.onCloseWindow(windowTitle)).catch(() => undefined);
      }
    };

    server.on('request', (req, res) => {
      const parsed = new URL(req.url ?? '/', redirectUri);
      if (parsed.pathname !== '/oauth-callback') {
        res.writeHead(404);
        res.end();
        return;
      }

      const error = parsed.searchParams.get('error');
      const returnedState = parsed.searchParams.get('state');
      const code = parsed.searchParams.get('code');

      if (error) {
        sendPage(res, 400, 'Sign-In Failed', `Google returned error: ${error}`, false);
        finish(() => reject(new Error(`Google OAuth error: ${error}`)));
        return;
      }

      if (!returnedState || returnedState !== state || !code) {
        sendPage(res, 400, 'Invalid Callback', 'Missing code or CSRF state mismatch.', false);
        finish(() => reject(new Error('OAuth callback failed CSRF/code validation.')));
        return;
      }

      sendPage(
        res,
        200,
        'Account Connected',
        options.closeWindow
          ? 'Sign-in received. This window will close automatically.'
          : 'You can close this browser tab and return to Antigravity IDE.',
        true,
      );
      finish(() => resolve(code));
    });
  });

  const authUrl = new URL(GOOGLE_AUTH_URL);
  authUrl.searchParams.set('client_id', creds.clientId);
  authUrl.searchParams.set('redirect_uri', redirectUri);
  authUrl.searchParams.set('response_type', 'code');
  authUrl.searchParams.set('scope', creds.scopes.join(' '));
  authUrl.searchParams.set('access_type', 'offline');
  authUrl.searchParams.set(
    'prompt',
    options.selectAccount === false ? 'consent' : 'consent select_account',
  );
  authUrl.searchParams.set('code_challenge', codeChallenge);
  authUrl.searchParams.set('code_challenge_method', 'S256');
  authUrl.searchParams.set('state', state);
  if (options.loginHint) {
    authUrl.searchParams.set('login_hint', options.loginHint);
  }

  const opened = options.openUrl
    ? await options.openUrl(authUrl.toString())
    : await vscode.env.openExternal(vscode.Uri.parse(authUrl.toString()));
  if (!opened) {
    try {
      server.closeAllConnections?.();
      server.close();
    } catch {
      // Ignore
    }
    throw new Error('Could not open browser for Google sign-in.');
  }

  const code = await codePromise;

  const tokenRes = await fetch(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code,
      client_id: creds.clientId,
      client_secret: creds.clientSecret,
      redirect_uri: redirectUri,
      grant_type: 'authorization_code',
      code_verifier: codeVerifier,
    }),
  });

  if (!tokenRes.ok) {
    const text = await tokenRes.text();
    throw new Error(`OAuth token exchange failed (${tokenRes.status}): ${text}`);
  }

  const tokenJson = (await tokenRes.json()) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    token_type?: string;
  };

  if (!tokenJson.access_token || !tokenJson.refresh_token) {
    throw new Error('Google did not return a refresh token. Please try again and grant consent.');
  }

  const tokenInfo: OAuthTokenInfo = {
    accessToken: tokenJson.access_token,
    refreshToken: tokenJson.refresh_token,
    expiryDateSeconds: Math.floor(Date.now() / 1000) + (tokenJson.expires_in ?? 3600),
    tokenType: tokenJson.token_type ?? 'Bearer',
    isGcpTos,
  };

  const profile = await fetchUserProfile(tokenInfo.accessToken);
  return { tokenInfo, profile };
}

export async function refreshAccessToken(tokenInfo: OAuthTokenInfo): Promise<OAuthTokenInfo> {
  if (!tokenInfo.refreshToken) {
    throw new OAuthPermanentError('Missing refresh token.');
  }

  const creds = getClientCreds(Boolean(tokenInfo.isGcpTos));
  const res = await fetch(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      refresh_token: tokenInfo.refreshToken,
      client_id: creds.clientId,
      client_secret: creds.clientSecret,
      grant_type: 'refresh_token',
    }),
  });

  if (!res.ok) {
    const body = await res.text();
    let errorCode = '';
    try {
      const parsed = JSON.parse(body) as { error?: string };
      errorCode = parsed.error ?? '';
    } catch {
      // Non-JSON response
    }
    if (errorCode === 'invalid_grant' || errorCode === 'unauthorized_client' || errorCode === 'invalid_client') {
      throw new OAuthPermanentError(`Session expired (${errorCode}). Please sign in again.`);
    }
    throw new Error(`Failed to refresh token (${res.status}): ${body}`);
  }

  const json = (await res.json()) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    token_type?: string;
  };

  if (!json.access_token) {
    throw new Error('Token refresh succeeded without an access token.');
  }

  return {
    accessToken: json.access_token,
    refreshToken: json.refresh_token ?? tokenInfo.refreshToken,
    expiryDateSeconds: Math.floor(Date.now() / 1000) + (json.expires_in ?? 3600),
    tokenType: json.token_type ?? tokenInfo.tokenType ?? 'Bearer',
    isGcpTos: Boolean(tokenInfo.isGcpTos),
  };
}

export async function ensureFreshToken(tokenInfo: OAuthTokenInfo): Promise<{
  tokenInfo: OAuthTokenInfo;
  refreshed: boolean;
}> {
  const nowSec = Math.floor(Date.now() / 1000);
  if (tokenInfo.accessToken && tokenInfo.expiryDateSeconds - nowSec > 180) {
    return { tokenInfo, refreshed: false };
  }
  const updated = await refreshAccessToken(tokenInfo);
  return { tokenInfo: updated, refreshed: true };
}

export async function fetchUserProfile(accessToken: string): Promise<GoogleUserProfile> {
  const res = await fetch(GOOGLE_USERINFO_URL, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Failed to fetch user profile (${res.status}): ${body}`);
  }
  const json = (await res.json()) as {
    email?: string;
    name?: string;
    picture?: string;
  };
  if (!json.email) {
    throw new Error('User profile response did not contain an email.');
  }
  return {
    email: json.email.trim().toLowerCase(),
    name: json.name,
    picture: json.picture,
  };
}

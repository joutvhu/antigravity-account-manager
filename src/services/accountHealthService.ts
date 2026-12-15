import * as crypto from 'node:crypto';
import type { AccountHealthInfo, OAuthTokenInfo } from '../shared/types';

export const DEFAULT_APPEAL_URL = 'https://antigravity.google.com/appeal';

const DAILY_GENERATE_URL = 'https://daily-cloudcode-pa.googleapis.com/v1internal:generateContent';
const PROD_GENERATE_URL = 'https://cloudcode-pa.googleapis.com/v1internal:generateContent';
const LOAD_CODE_ASSIST_URL = 'https://cloudcode-pa.googleapis.com/v1internal:loadCodeAssist';
const PROBE_TIMEOUT_MS = 12_000;
const FALLBACK_HUB_VERSION = '2.40.1';
const FALLBACK_CHANGELIST = '1044234510';

interface RpcErrorDetail {
  '@type'?: string;
  reason?: string;
  metadata?: {
    appeal_url?: string;
    appeal_url_link_text?: string;
    validation_url?: string;
    uiMessage?: string;
  };
}

interface RpcErrorBody {
  error?: {
    code?: number;
    message?: string;
    status?: string;
    details?: RpcErrorDetail[];
  };
}

interface LoadCodeAssistHealthResponse {
  cloudaicompanionProject?: string;
  allowedTiers?: Array<{ id?: string; isDefault?: boolean }>;
  ineligibleTiers?: Array<{
    tierId?: string;
    reasonMessage?: string;
    validationUrl?: string;
  }>;
}

const TOS_PHRASES = [
  'tos_violation',
  'tos violation',
  'tos_ban_error',
  'terms of service',
  'violation of terms',
  'appeal_url',
  'antigravity.google.com/appeal',
  'submit an appeal',
  'this service has been disabled',
  'disabled in this account',
  'account has been disabled',
  'account is disabled',
  'account has been suspended',
  'account is suspended',
  'permanently suspended',
];

const VALIDATION_PHRASES = [
  'validation_required',
  'verification_required',
  'account_verification_required',
  'verify your account',
  'account verification required',
  'further action is required',
];

const REGION_PHRASES = [
  'location is not supported',
  'user location is not supported',
  'geofenced',
];

function getPlatformEnum(): number {
  if (process.platform === 'darwin') {
    return process.arch === 'arm64' ? 2 : 1;
  }
  if (process.platform === 'win32') {
    return 5;
  }
  return process.arch === 'arm64' ? 4 : 3;
}

function getUserAgent(): string {
  const osType = process.platform === 'win32' ? 'windows' : process.platform;
  const arch = process.arch === 'x64' ? 'amd64' : process.arch;
  return `antigravity/hub/${FALLBACK_HUB_VERSION} (os_type=${osType}; arch=${arch}; cl=${FALLBACK_CHANGELIST}; auth_method=oauth)`;
}

export function sanitizeHttpsUrl(raw: string | undefined): string | undefined {
  if (!raw || typeof raw !== 'string') {
    return undefined;
  }
  const unescaped = raw.replace(/\\u0026/gi, '&').trim();
  try {
    const parsed = new URL(unescaped);
    if (parsed.protocol === 'https:') {
      return parsed.toString();
    }
  } catch {
    // Invalid URL
  }
  return undefined;
}

function extractUrlsFromText(text: string): {
  appealUrl?: string;
  validationUrl?: string;
  appealLinkText?: string;
  errorMessage?: string;
  reasons: string[];
} {
  const reasons: string[] = [];
  let appealUrl: string | undefined;
  let validationUrl: string | undefined;
  let appealLinkText: string | undefined;
  let errorMessage: string | undefined;

  const firstBrace = text.indexOf('{');
  const lastBrace = text.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    try {
      const parsed = JSON.parse(text.slice(firstBrace, lastBrace + 1)) as RpcErrorBody;
      if (parsed.error?.message) {
        errorMessage = parsed.error.message;
      }
      if (parsed.error?.status) {
        reasons.push(parsed.error.status.toLowerCase());
      }
      for (const detail of parsed.error?.details ?? []) {
        if (detail.reason) {
          reasons.push(detail.reason.toLowerCase());
        }
        if (detail.metadata?.appeal_url && !appealUrl) {
          appealUrl = sanitizeHttpsUrl(detail.metadata.appeal_url);
        }
        if (detail.metadata?.appeal_url_link_text && !appealLinkText) {
          appealLinkText = detail.metadata.appeal_url_link_text;
        }
        if (detail.metadata?.validation_url && !validationUrl) {
          validationUrl = sanitizeHttpsUrl(detail.metadata.validation_url);
        }
      }
    } catch {
      // Fall back to regex URL scanning below
    }
  }

  if (!appealUrl) {
    const appealMatch = text.match(/https:\/\/antigravity\.google\.com\/appeal[^\s"'\\,}\])>]*/i);
    if (appealMatch) {
      appealUrl = sanitizeHttpsUrl(appealMatch[0]);
    }
  }

  if (!appealUrl) {
    const formsMatch = text.match(/https:\/\/forms\.gle\/[^\s"'\\,}\])>]+/i);
    if (formsMatch) {
      appealUrl = sanitizeHttpsUrl(formsMatch[0]);
    }
  }

  if (!validationUrl) {
    const accountsMatch = text.match(/https:\/\/accounts\.google\.com\/[^\s"'\\,}\])>]+/i);
    if (accountsMatch) {
      validationUrl = sanitizeHttpsUrl(accountsMatch[0]);
    }
  }

  return { appealUrl, validationUrl, appealLinkText, errorMessage, reasons };
}

/**
 * Classifies a CloudCode `generateContent` HTTP response into an account health verdict.
 * HTTP 200 and HTTP 429 (transient quota window exhaustion) are treated as healthy.
 */
export function classifyInferenceProbeResponse(
  httpStatus: number,
  bodyText: string,
  nowMs = Date.now(),
): AccountHealthInfo {
  if (httpStatus === 200) {
    return {
      status: 'ok',
      healthy: true,
      message: 'Account is healthy and accepted inference requests.',
      httpStatus,
      checkedAt: nowMs,
    };
  }

  const lower = bodyText.toLowerCase();
  const extracted = extractUrlsFromText(bodyText);
  const reasons = new Set(extracted.reasons);

  const isTos =
    reasons.has('tos_violation') ||
    reasons.has('tos_ban_error') ||
    Boolean(extracted.appealUrl) ||
    TOS_PHRASES.some((p) => lower.includes(p));

  if (isTos) {
    return {
      status: 'tos_violation',
      healthy: false,
      message:
        extracted.errorMessage ||
        'This service has been disabled in this account. Submit an appeal to continue.',
      httpStatus,
      actionUrl: extracted.appealUrl || DEFAULT_APPEAL_URL,
      actionLabel: extracted.appealLinkText || 'Submit Appeal',
      checkedAt: nowMs,
    };
  }

  const isValidation =
    reasons.has('validation_required') ||
    reasons.has('account_verification_required') ||
    VALIDATION_PHRASES.some((p) => lower.includes(p));

  if (isValidation) {
    return {
      status: 'validation_required',
      healthy: false,
      message:
        extracted.errorMessage ||
        'Google requires interactive account verification before continuing.',
      httpStatus,
      actionUrl: extracted.validationUrl,
      actionLabel: extracted.validationUrl ? 'Verify Account' : undefined,
      checkedAt: nowMs,
    };
  }

  const isRegionRestricted =
    REGION_PHRASES.some((p) => lower.includes(p)) ||
    (httpStatus === 403 && /\b3501\b/.test(lower));

  if (isRegionRestricted) {
    return {
      status: 'region_restricted',
      healthy: false,
      message:
        extracted.errorMessage ||
        'Account is restricted in the current region/IP location.',
      httpStatus,
      checkedAt: nowMs,
    };
  }

  if (httpStatus === 429 || reasons.has('resource_exhausted') || lower.includes('resource_exhausted')) {
    return {
      status: 'quota_exhausted',
      healthy: true,
      message: 'Not locked — current quota window is temporarily exhausted (429).',
      httpStatus,
      checkedAt: nowMs,
    };
  }

  const snippet = extracted.errorMessage || bodyText.replace(/\s+/g, ' ').trim().slice(0, 220);
  return {
    status: 'unknown_error',
    healthy: false,
    message: snippet ? `HTTP ${httpStatus}: ${snippet}` : `HTTP ${httpStatus}`,
    httpStatus,
    checkedAt: nowMs,
  };
}

async function resolveProjectAndCheckIneligible(
  tokenInfo: OAuthTokenInfo,
  knownProjectId?: string,
): Promise<{ projectId: string; earlyLock?: AccountHealthInfo }> {
  if (knownProjectId) {
    return { projectId: knownProjectId };
  }

  try {
    const res = await fetch(LOAD_CODE_ASSIST_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${tokenInfo.accessToken}`,
        'Content-Type': 'application/json',
        'User-Agent': getUserAgent(),
      },
      body: JSON.stringify({
        metadata: {
          ideType: 9,
          platform: getPlatformEnum(),
          pluginType: 2,
        },
        mode: 1,
      }),
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });

    const bodyText = await res.text();
    if (res.status === 403) {
      const classified = classifyInferenceProbeResponse(res.status, bodyText);
      if (!classified.healthy) {
        return { projectId: 'antigravity-hub', earlyLock: classified };
      }
    }

    if (res.ok) {
      const data = JSON.parse(bodyText) as LoadCodeAssistHealthResponse;
      const projectId = data.cloudaicompanionProject || 'antigravity-hub';

      // Check onboarding ineligibleTiers only if no allowedTiers exist
      if (
        (!data.allowedTiers || data.allowedTiers.length === 0) &&
        data.ineligibleTiers &&
        data.ineligibleTiers.length > 0
      ) {
        const ineligible = data.ineligibleTiers[0];
        if (ineligible?.reasonMessage || ineligible?.validationUrl) {
          const msg = ineligible.reasonMessage || 'Account is ineligible for Antigravity.';
          const isTos = TOS_PHRASES.some((p) => msg.toLowerCase().includes(p));
          return {
            projectId,
            earlyLock: {
              status: isTos ? 'tos_violation' : 'validation_required',
              healthy: false,
              message: msg,
              actionUrl:
                sanitizeHttpsUrl(ineligible.validationUrl) ||
                (isTos ? DEFAULT_APPEAL_URL : undefined),
              actionLabel: isTos ? 'Submit Appeal' : 'Verify Account',
              checkedAt: Date.now(),
            },
          };
        }
      }

      return { projectId };
    }
  } catch {
    // Proceed to inference probe with fallback project
  }

  return { projectId: 'antigravity-hub' };
}

/**
 * Probes the CloudCode inference endpoint with a minimal 1-token prompt to detect
 * service locks (TOS / appeal required), identity verification blocks, or region locks.
 */
export async function probeAccountHealth(
  tokenInfo: OAuthTokenInfo,
  knownProjectId?: string,
): Promise<AccountHealthInfo> {
  const { projectId, earlyLock } = await resolveProjectAndCheckIneligible(
    tokenInfo,
    knownProjectId,
  );
  if (earlyLock) {
    return earlyLock;
  }

  const requestId = `agent/${Date.now()}/${crypto.randomBytes(4).toString('hex')}`;
  const payload = {
    project: projectId,
    model: 'gemini-2.5-flash',
    request: {
      contents: [{ parts: [{ text: 'hi' }], role: 'user' }],
      generationConfig: { temperature: 0.0, maxOutputTokens: 5 },
    },
    userAgent: 'antigravity',
    requestType: 'agent',
    requestId,
    enabledCreditTypes: ['GOOGLE_ONE_AI'],
  };

  const urls = tokenInfo.isGcpTos
    ? [PROD_GENERATE_URL, DAILY_GENERATE_URL]
    : [DAILY_GENERATE_URL, PROD_GENERATE_URL];

  let lastResponse: { status: number; body: string } | undefined;
  let lastNetworkError: string | undefined;

  for (const url of urls) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${tokenInfo.accessToken}`,
          'Content-Type': 'application/json',
          'User-Agent': getUserAgent(),
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
      });

      const body = await res.text();
      if (res.status === 200 || res.status === 403 || res.status === 429) {
        return classifyInferenceProbeResponse(res.status, body);
      }

      lastResponse = { status: res.status, body };
    } catch (err) {
      lastNetworkError = err instanceof Error ? err.message : String(err);
    }
  }

  if (lastResponse) {
    return classifyInferenceProbeResponse(lastResponse.status, lastResponse.body);
  }

  return {
    status: 'unknown_error',
    healthy: false,
    message: lastNetworkError || 'Network error while probing inference endpoint.',
    checkedAt: Date.now(),
  };
}

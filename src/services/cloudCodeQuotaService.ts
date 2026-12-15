import type {
  AccountQuotaSnapshot,
  OAuthTokenInfo,
  QuotaBucketItem,
  QuotaBucketKey,
} from '../shared/types';
import { getLsClientMachineInfos } from './antigravityApi';

const LOAD_CODE_ASSIST_URL = 'https://cloudcode-pa.googleapis.com/v1internal:loadCodeAssist';
const DAILY_CLOUDCODE_URL = 'https://daily-cloudcode-pa.googleapis.com';
const PROD_CLOUDCODE_URL = 'https://cloudcode-pa.googleapis.com';
const REQUEST_TIMEOUT_MS = 12_000;

const FALLBACK_HUB_VERSION = '2.40.1';
const FALLBACK_CHANGELIST = '1044234510';

const BUCKET_ORDER: QuotaBucketKey[] = [
  'gemini_5h',
  'gemini_weekly',
  'claude_gpt_5h',
  'claude_gpt_weekly',
];

const BUCKET_LABELS: Record<QuotaBucketKey, string> = {
  gemini_5h: 'Gemini (5h)',
  gemini_weekly: 'Gemini (Weekly)',
  claude_gpt_5h: 'Claude / GPT (5h)',
  claude_gpt_weekly: 'Claude / GPT (Weekly)',
};

export interface LoadCodeAssistResponse {
  currentTier?: { id?: string; name?: string };
  paidTier?: {
    id?: string;
    name?: string;
    description?: string;
    usesGcpTos?: boolean;
    availableCredits?: Array<{
      creditType?: string;
      creditAmount?: string | number;
    }>;
  };
  cloudaicompanionProject?: string;
}

export interface SummaryBucketRaw {
  bucketId?: string;
  displayName?: string;
  window?: string;
  remainingFraction?: number;
  resetTime?: string;
  disabled?: boolean;
}

export interface SummaryGroupRaw {
  displayName?: string;
  buckets?: SummaryBucketRaw[];
}

export interface RetrieveUserQuotaSummaryResponse {
  groups?: SummaryGroupRaw[];
  quotaSummary?: {
    groups?: SummaryGroupRaw[];
  };
  response?: {
    groups?: SummaryGroupRaw[];
  };
}

export interface FetchAvailableModelsResponse {
  models?: Record<
    string,
    {
      isInternal?: boolean;
      quotaInfo?: {
        remainingFraction?: number;
        resetTime?: string;
      };
    }
  >;
}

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

async function postCloudCodeUrl<T>(
  url: string,
  accessToken: string,
  body: unknown,
): Promise<T> {
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
      'User-Agent': getUserAgent(),
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`CloudCode ${url} failed (${res.status}): ${text.slice(0, 200)}`);
  }

  return (await res.json()) as T;
}

function mapBucketToKey(
  bucket: SummaryBucketRaw,
  groupName?: string,
): { key: QuotaBucketKey; isWeekly: boolean } | null {
  const id = (bucket.bucketId || '').toLowerCase();
  if (id === 'gemini-5h') return { key: 'gemini_5h', isWeekly: false };
  if (id === 'gemini-weekly') return { key: 'gemini_weekly', isWeekly: true };
  if (id === '3p-5h' || id === 'claude-gpt-5h' || id === 'claude_gpt_5h') {
    return { key: 'claude_gpt_5h', isWeekly: false };
  }
  if (id === '3p-weekly' || id === 'claude-gpt-weekly' || id === 'claude_gpt_weekly') {
    return { key: 'claude_gpt_weekly', isWeekly: true };
  }

  const g = (groupName || '').toLowerCase();
  const w = `${bucket.window || ''} ${bucket.displayName || ''} ${id}`.toLowerCase();
  const isWeekly = w.includes('week');
  const is5h = !isWeekly && (w.includes('5h') || w.includes('five') || w.includes('daily'));

  const isGeminiGroup = /gemini|argon/.test(g) || id.startsWith('gemini');
  const isClaudeGroup = /claude|gpt|3p/.test(g) || id.startsWith('3p') || id.includes('claude');

  if (isGeminiGroup && isWeekly) return { key: 'gemini_weekly', isWeekly: true };
  if (isGeminiGroup && is5h) return { key: 'gemini_5h', isWeekly: false };
  if (isClaudeGroup && isWeekly) return { key: 'claude_gpt_weekly', isWeekly: true };
  if (isClaudeGroup && is5h) return { key: 'claude_gpt_5h', isWeekly: false };

  return null;
}

export function parseSummaryGroups(
  data: RetrieveUserQuotaSummaryResponse,
  isFreeTier = false,
): Map<QuotaBucketKey, QuotaBucketItem> {
  const map = new Map<QuotaBucketKey, QuotaBucketItem>();
  const groups =
    data.response?.groups ?? data.quotaSummary?.groups ?? data.groups ?? [];

  for (const group of groups) {
    for (const b of group.buckets ?? []) {
      const mapped = mapBucketToKey(b, group.displayName);
      if (!mapped) {
        continue;
      }
      if (isFreeTier && !mapped.isWeekly) {
        continue;
      }
      if (mapped.isWeekly && b.disabled) {
        continue;
      }

      const rawFrac = b.disabled
        ? 0
        : typeof b.remainingFraction === 'number'
          ? b.remainingFraction
          : b.resetTime || b.bucketId
            ? 0
            : null;
      if (rawFrac === null) {
        continue;
      }

      const clamped = Math.max(0, Math.min(1, rawFrac));
      map.set(mapped.key, {
        key: mapped.key,
        label: BUCKET_LABELS[mapped.key],
        remainingPercent: Math.round(clamped * 100),
        resetTime: b.resetTime,
      });
    }
  }
  return map;
}

interface ParsedFamilyStats {
  count: number;
  allZero: boolean;
  minFraction: number;
  minResetTime?: string;
  maxResetTime?: string;
}

function collectFamilyStats(
  models: FetchAvailableModelsResponse['models'],
  family: 'gemini' | 'claude_gpt',
): ParsedFamilyStats | null {
  if (!models) {
    return null;
  }

  let count = 0;
  let allZero = true;
  let minFraction: number | undefined;
  let minResetTime: string | undefined;
  let maxResetTime: string | undefined;

  for (const [modelId, info] of Object.entries(models)) {
    if (!info?.quotaInfo || info.isInternal) {
      continue;
    }
    const id = modelId.toLowerCase();
    if (id.startsWith('tab_') || id.includes('image')) {
      continue;
    }

    const isGemini = id.startsWith('gemini-');
    const isClaudeOrGpt = id.startsWith('claude-') || id.startsWith('gpt-');
    if ((family === 'gemini' && !isGemini) || (family === 'claude_gpt' && !isClaudeOrGpt)) {
      continue;
    }

    const frac = Math.max(0, Math.min(1, info.quotaInfo.remainingFraction ?? 0));
    const pct = Math.round(frac * 100);
    const resetTime = info.quotaInfo.resetTime;

    count += 1;
    if (pct > 0) {
      allZero = false;
    }

    if (minFraction === undefined || frac < minFraction) {
      minFraction = frac;
      minResetTime = resetTime;
    } else if (frac === minFraction && resetTime && (!minResetTime || resetTime < minResetTime)) {
      minResetTime = resetTime;
    }

    if (resetTime && (!maxResetTime || resetTime > maxResetTime)) {
      maxResetTime = resetTime;
    }
  }

  if (count === 0 || minFraction === undefined) {
    return null;
  }

  return { count, allZero, minFraction, minResetTime, maxResetTime };
}

export function reconcileQuotaBuckets(
  summaryResp: RetrieveUserQuotaSummaryResponse | undefined,
  modelsResp: FetchAvailableModelsResponse | undefined,
  isFreeTier: boolean,
): QuotaBucketItem[] {
  const bucketMap = summaryResp
    ? parseSummaryGroups(summaryResp, isFreeTier)
    : new Map<QuotaBucketKey, QuotaBucketItem>();

  if (!isFreeTier && modelsResp?.models) {
    const families: Array<{ family: 'gemini' | 'claude_gpt'; key: QuotaBucketKey }> = [
      { family: 'gemini', key: 'gemini_5h' },
      { family: 'claude_gpt', key: 'claude_gpt_5h' },
    ];

    for (const { family, key } of families) {
      const stats = collectFamilyStats(modelsResp.models, family);
      if (!stats) {
        continue;
      }
      if (!bucketMap.has(key)) {
        bucketMap.set(key, {
          key,
          label: BUCKET_LABELS[key],
          remainingPercent: Math.round(stats.minFraction * 100),
          resetTime: stats.minResetTime,
        });
      }
      if (stats.allZero) {
        const existing = bucketMap.get(key);
        bucketMap.set(key, {
          key,
          label: BUCKET_LABELS[key],
          remainingPercent: 0,
          resetTime: stats.maxResetTime ?? existing?.resetTime,
        });
      }
    }
  }

  return orderBuckets(bucketMap);
}

function orderBuckets(map: Map<QuotaBucketKey, QuotaBucketItem>): QuotaBucketItem[] {
  const ordered: QuotaBucketItem[] = [];
  for (const key of BUCKET_ORDER) {
    const item = map.get(key);
    if (item) {
      ordered.push(item);
    }
  }
  return ordered;
}

export async function fetchAccountQuota(
  tokenInfo: OAuthTokenInfo,
): Promise<AccountQuotaSnapshot> {
  const metadata = {
    ideType: 9,
    platform: getPlatformEnum(),
    pluginType: 2,
  };

  let codeAssist: LoadCodeAssistResponse | undefined;
  try {
    codeAssist = await postCloudCodeUrl<LoadCodeAssistResponse>(
      LOAD_CODE_ASSIST_URL,
      tokenInfo.accessToken,
      { metadata, mode: 1 },
    );
  } catch {
    // Proceed even if loadCodeAssist fails
  }

  const paidTierId = codeAssist?.paidTier?.id;
  const isFreeTier = codeAssist ? !paidTierId || paidTierId === 'free-tier' : false;
  const projectId = codeAssist?.cloudaicompanionProject || undefined;
  const reqBody = projectId ? { project: projectId } : {};

  let summaryResp: RetrieveUserQuotaSummaryResponse | undefined;
  let lastError: string | undefined;
  try {
    summaryResp = await postCloudCodeUrl<RetrieveUserQuotaSummaryResponse>(
      `${DAILY_CLOUDCODE_URL}/v1internal:retrieveUserQuotaSummary`,
      tokenInfo.accessToken,
      reqBody,
    );
  } catch (err) {
    try {
      summaryResp = await postCloudCodeUrl<RetrieveUserQuotaSummaryResponse>(
        `${PROD_CLOUDCODE_URL}/v1internal:retrieveUserQuotaSummary`,
        tokenInfo.accessToken,
        reqBody,
      );
    } catch (fallbackErr) {
      const targetErr = fallbackErr ?? err;
      lastError = targetErr instanceof Error ? targetErr.message : String(targetErr);
    }
  }

  let modelsResp: FetchAvailableModelsResponse | undefined;
  if (!isFreeTier) {
    try {
      modelsResp = await postCloudCodeUrl<FetchAvailableModelsResponse>(
        `${DAILY_CLOUDCODE_URL}/v1internal:fetchAvailableModels`,
        tokenInfo.accessToken,
        reqBody,
      );
    } catch (err) {
      if (!lastError) {
        lastError = err instanceof Error ? err.message : String(err);
      }
    }
  }

  const buckets = reconcileQuotaBuckets(summaryResp, modelsResp, isFreeTier);

  const creditEntry = codeAssist?.paidTier?.availableCredits?.find(
    (c) => c.creditType === 'GOOGLE_ONE_AI',
  );
  const availableCredits =
    creditEntry?.creditAmount !== undefined ? Number(creditEntry.creditAmount) : undefined;

  const tierObj = codeAssist?.paidTier ?? codeAssist?.currentTier;

  return {
    tierName: tierObj?.name || tierObj?.id,
    tierId: tierObj?.id,
    availableCredits: Number.isFinite(availableCredits) ? availableCredits : undefined,
    projectId,
    buckets,
    fetchedAt: Date.now(),
    error: buckets.length === 0 ? lastError : undefined,
  };
}

export interface ActiveLsUserStatus {
  email?: string;
  name?: string;
  profilePictureUrl?: string;
}

export async function fetchActiveLsUserStatus(): Promise<ActiveLsUserStatus | null> {
  const machines = await getLsClientMachineInfos();
  const target = machines.find((m) => m.port > 0 && m.csrfToken);
  if (!target) {
    return null;
  }

  try {
    const res = await fetch(
      `http://127.0.0.1:${target.port}/exa.language_server_pb.LanguageServerService/GetUserStatus`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Connect-Protocol-Version': '1',
          'x-codeium-csrf-token': target.csrfToken,
        },
        body: JSON.stringify({}),
        signal: AbortSignal.timeout(4000),
      },
    );
    if (!res.ok) {
      return null;
    }
    const data = (await res.json()) as {
      userStatus?: {
        email?: string;
        name?: string;
        profilePictureUrl?: string;
      };
    };
    const email = data.userStatus?.email?.trim().toLowerCase();
    if (!email) {
      return null;
    }
    return {
      email,
      name: data.userStatus?.name,
      profilePictureUrl: data.userStatus?.profilePictureUrl,
    };
  } catch {
    return null;
  }
}

export async function fetchActiveLocalQuotaBuckets(): Promise<QuotaBucketItem[] | undefined> {
  const machines = await getLsClientMachineInfos();
  const target = machines.find((m) => m.port > 0 && m.csrfToken);
  if (!target) {
    return undefined;
  }

  try {
    const res = await fetch(
      `http://127.0.0.1:${target.port}/exa.language_server_pb.LanguageServerService/RetrieveUserQuotaSummary`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Connect-Protocol-Version': '1',
          'x-codeium-csrf-token': target.csrfToken,
        },
        body: JSON.stringify({}),
        signal: AbortSignal.timeout(4000),
      },
    );
    if (!res.ok) {
      return undefined;
    }
    const data = (await res.json()) as RetrieveUserQuotaSummaryResponse;
    const map = parseSummaryGroups(data);
    const ordered = orderBuckets(map);
    return ordered.length > 0 ? ordered : undefined;
  } catch {
    return undefined;
  }
}

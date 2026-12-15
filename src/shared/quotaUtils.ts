import type {
  AccountQuotaSnapshot,
  ManagedAccountPublic,
  QuotaBucketItem,
} from './types';

export interface PrimaryQuotaInfo {
  percent: number;
  label: string;
  shortLabel: string;
}

export interface QuotaSummary {
  /** Minimum remaining percent across all buckets, or null if no buckets exist. */
  minPercent: number | null;
  /** Average remaining percent across all buckets, or null if no buckets exist. */
  avgPercent: number | null;
  /** Primary Gemini/fallback bucket info, or null if no buckets exist. */
  primary: PrimaryQuotaInfo | null;
  /** Compact headline string for QuickPick / tooltips / summaries. */
  headline: string;
  /** Detailed per-bucket breakdown string, or undefined if no buckets exist. */
  breakdown?: string;
}

export function getMinQuotaPercent(account: ManagedAccountPublic): number | null {
  const buckets = account.quota?.buckets;
  if (!buckets || buckets.length === 0) {
    return null;
  }
  let min = 100;
  for (const b of buckets) {
    if (b.remainingPercent < min) {
      min = b.remainingPercent;
    }
  }
  return min;
}

export function getAvgQuotaPercent(account: ManagedAccountPublic): number | null {
  const buckets = account.quota?.buckets;
  if (!buckets || buckets.length === 0) {
    return null;
  }
  const sum = buckets.reduce((acc, b) => acc + b.remainingPercent, 0);
  return Math.round(sum / buckets.length);
}

export function getGeminiPrimaryQuota(account: ManagedAccountPublic): PrimaryQuotaInfo | null {
  const buckets = account.quota?.buckets;
  if (!buckets || buckets.length === 0) {
    return null;
  }
  const gemini5h = buckets.find((b) => b.key === 'gemini_5h');
  if (gemini5h) {
    return {
      percent: gemini5h.remainingPercent,
      label: gemini5h.label,
      shortLabel: 'Gemini 5h',
    };
  }
  const geminiWeekly = buckets.find((b) => b.key === 'gemini_weekly');
  if (geminiWeekly) {
    return {
      percent: geminiWeekly.remainingPercent,
      label: geminiWeekly.label,
      shortLabel: 'Gemini Weekly',
    };
  }
  let min = buckets[0];
  for (const b of buckets) {
    if (b.remainingPercent < min.remainingPercent) {
      min = b;
    }
  }
  return { percent: min.remainingPercent, label: min.label, shortLabel: min.label };
}

export function getPrimaryQuotaPercent(account: ManagedAccountPublic): number | null {
  return getGeminiPrimaryQuota(account)?.percent ?? null;
}

export function formatBucketShort(bucket: QuotaBucketItem): string {
  switch (bucket.key) {
    case 'gemini_5h':
      return `Gemini 5h: ${bucket.remainingPercent}%`;
    case 'gemini_weekly':
      return `Gemini Weekly: ${bucket.remainingPercent}%`;
    case 'claude_gpt_5h':
      return `Claude/GPT 5h: ${bucket.remainingPercent}%`;
    case 'claude_gpt_weekly':
      return `Claude/GPT Weekly: ${bucket.remainingPercent}%`;
    default:
      return `${bucket.label}: ${bucket.remainingPercent}%`;
  }
}

export function getQuotaSummary(account: ManagedAccountPublic): QuotaSummary {
  const buckets = account.quota?.buckets ?? [];
  if (buckets.length === 0) {
    const headline = account.quota?.error
      ? 'Quota unavailable'
      : account.quota?.fetchedAt
        ? 'No quota buckets'
        : 'Quota not fetched';
    return {
      minPercent: null,
      avgPercent: null,
      primary: null,
      headline,
    };
  }

  const minPercent = getMinQuotaPercent(account)!;
  const avgPercent = getAvgQuotaPercent(account)!;
  const primary = getGeminiPrimaryQuota(account)!;
  const breakdown = buckets.map(formatBucketShort).join(' · ');

  let headline: string;
  if (buckets.length === 1) {
    headline = `${primary.percent}% (${primary.shortLabel})`;
  } else if (minPercent === primary.percent) {
    headline = `Min ${minPercent}% (${primary.shortLabel})`;
  } else {
    headline = `Min ${minPercent}% · ${primary.percent}% (${primary.shortLabel})`;
  }

  return {
    minPercent,
    avgPercent,
    primary,
    headline,
    breakdown,
  };
}

export function compareAccountsByQuota(
  a: ManagedAccountPublic,
  b: ManagedAccountPublic,
): number {
  const aMin = getMinQuotaPercent(a) ?? -1;
  const bMin = getMinQuotaPercent(b) ?? -1;
  if (bMin !== aMin) {
    return bMin - aMin;
  }
  return (getAvgQuotaPercent(b) ?? -1) - (getAvgQuotaPercent(a) ?? -1);
}

export function isQuotaCacheValid(
  quota: AccountQuotaSnapshot | undefined,
  ttlMs: number,
  nowMs: number,
): boolean {
  if (ttlMs <= 0 || !quota || quota.error || quota.reauthRequired || quota.buckets.length === 0) {
    return false;
  }
  if (nowMs - quota.fetchedAt >= ttlMs) {
    return false;
  }
  for (const b of quota.buckets) {
    if (b.resetTime && b.remainingPercent < 100) {
      const resetMs = Date.parse(b.resetTime);
      if (!Number.isNaN(resetMs) && resetMs > quota.fetchedAt && resetMs <= nowMs) {
        return false;
      }
    }
  }
  return true;
}

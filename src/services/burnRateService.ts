import type {
  AccountQuotaSnapshot,
  BucketBurnRate,
  QuotaBucketItem,
  QuotaBucketKey,
} from '../shared/types';

export interface QuotaSample {
  ts: number;
  frac: number;
}

export type BurnRateSampleStore = Record<string, QuotaSample[]>;

const MAX_WINDOW_MS = 2 * 60 * 60 * 1000; // 2 hours rolling window
const MIN_ELAPSED_MS = 2 * 60 * 1000; // at least 2 minutes between samples
const MIN_SAMPLE_INTERVAL_MS = 60 * 1000;
const MAX_SAMPLES_PER_BUCKET = 12;

export function formatDurationShort(totalMinutes: number): string {
  if (!Number.isFinite(totalMinutes) || totalMinutes <= 0) {
    return '<1m';
  }
  const mins = Math.round(totalMinutes);
  if (mins < 60) {
    return `${mins}m`;
  }
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  if (hours < 24) {
    return remMins > 0 ? `${hours}h ${remMins}m` : `${hours}h`;
  }
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return remHours > 0 ? `${days}d ${remHours}h` : `${days}d`;
}

/**
 * Updates rolling quota samples for an account and computes burn-rate
 * & time-to-empty estimates per quota bucket.
 */
export function recordSamplesAndComputeBurnRates(
  store: BurnRateSampleStore,
  email: string,
  buckets: QuotaBucketItem[],
  now = Date.now(),
): {
  nextStore: BurnRateSampleStore;
  burnRates: Partial<Record<QuotaBucketKey, BucketBurnRate>>;
} {
  const normalizedEmail = email.trim().toLowerCase();
  if (!normalizedEmail || buckets.length === 0) {
    return { nextStore: store, burnRates: {} };
  }

  const nextStore: BurnRateSampleStore = { ...store };
  const burnRates: Partial<Record<QuotaBucketKey, BucketBurnRate>> = {};

  for (const bucket of buckets) {
    const frac = Math.max(0, Math.min(1, bucket.remainingPercent / 100));
    const key = `${normalizedEmail}::${bucket.key}`;
    const existing = Array.isArray(nextStore[key]) ? nextStore[key] : [];

    let filtered = existing.filter((s) => now - s.ts <= MAX_WINDOW_MS);
    const last = filtered[filtered.length - 1];
    if (last && frac > last.frac + 0.02) {
      // Quota replenished; start fresh window
      filtered = [];
    }

    const latestAfterReset = filtered[filtered.length - 1];
    if (
      !latestAfterReset ||
      now - latestAfterReset.ts >= MIN_SAMPLE_INTERVAL_MS ||
      Math.abs(frac - latestAfterReset.frac) >= 0.002
    ) {
      filtered = [...filtered, { ts: now, frac }];
      if (filtered.length > MAX_SAMPLES_PER_BUCKET) {
        filtered = filtered.slice(filtered.length - MAX_SAMPLES_PER_BUCKET);
      }
    }
    nextStore[key] = filtered;

    if (filtered.length >= 2 && frac > 0) {
      const first = filtered[0];
      const latest = filtered[filtered.length - 1];
      const elapsedMs = latest.ts - first.ts;
      const dropFrac = first.frac - latest.frac;

      if (elapsedMs >= MIN_ELAPSED_MS && dropFrac >= 0.005) {
        const dropPerMs = dropFrac / elapsedMs;
        const ratePerHourPercent = Math.round(dropPerMs * 3600 * 1000 * 1000) / 10;
        const estimatedMinutesLeft = latest.frac / dropPerMs / 60_000;

        if (ratePerHourPercent >= 0.2 && estimatedMinutesLeft <= 7 * 24 * 60) {
          burnRates[bucket.key] = {
            ratePerHourPercent,
            estimatedMinutesLeft,
            label: `−${ratePerHourPercent}%/h · ~${formatDurationShort(estimatedMinutesLeft)} left`,
          };
        }
      }
    }
  }

  return { nextStore, burnRates };
}

/**
 * Detects buckets that recovered from exhausted/low (<= 10%) to replenished (>= 80%).
 */
export function detectResetCompletions(
  previous: AccountQuotaSnapshot | undefined,
  current: AccountQuotaSnapshot,
): QuotaBucketItem[] {
  if (!previous || previous.buckets.length === 0 || current.buckets.length === 0) {
    return [];
  }
  const prevByKey = new Map(previous.buckets.map((b) => [b.key, b]));
  const recovered: QuotaBucketItem[] = [];
  for (const b of current.buckets) {
    const prev = prevByKey.get(b.key);
    if (prev && prev.remainingPercent <= 10 && b.remainingPercent >= 80) {
      recovered.push(b);
    }
  }
  return recovered;
}

export interface IdleDrainCheckInput {
  email: string;
  previous?: AccountQuotaSnapshot;
  current: AccountQuotaSnapshot;
  lastUserActivityAt: number;
  isWindowFocused: boolean;
  now?: number;
  idleThresholdMs?: number;
  minDropPercent?: number;
}

/**
 * Returns a warning message if active quota dropped noticeably while the IDE was idle/unfocused.
 */
export function evaluateIdleDrain(input: IdleDrainCheckInput): string | null {
  const {
    email,
    previous,
    current,
    lastUserActivityAt,
    isWindowFocused,
    now = Date.now(),
    idleThresholdMs = 10 * 60 * 1000,
    minDropPercent = 5,
  } = input;

  if (!previous || previous.buckets.length === 0 || current.buckets.length === 0) {
    return null;
  }
  if (isWindowFocused || now - lastUserActivityAt < idleThresholdMs) {
    return null;
  }

  const prevByKey = new Map(previous.buckets.map((b) => [b.key, b]));
  let maxDrop = 0;
  let droppedBucketLabel = '';
  for (const b of current.buckets) {
    const prev = prevByKey.get(b.key);
    if (!prev) continue;
    const drop = prev.remainingPercent - b.remainingPercent;
    if (drop >= minDropPercent && drop > maxDrop) {
      maxDrop = drop;
      droppedBucketLabel = b.label;
    }
  }

  if (maxDrop < minDropPercent) {
    return null;
  }

  const idleMins = Math.round((now - lastUserActivityAt) / 60_000);
  return `Unusual quota drain on ${email}: ${droppedBucketLabel} dropped ${maxDrop}% while IDE was idle (${idleMins}m).`;
}

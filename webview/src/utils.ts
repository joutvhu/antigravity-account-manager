import type { ManagedAccountPublic } from '../../src/shared/types';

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

export function formatResetCountdown(isoTime: string | undefined, nowMs: number): string | null {
  if (!isoTime) {
    return null;
  }
  const target = Date.parse(isoTime);
  if (Number.isNaN(target)) {
    return null;
  }
  const diffMs = target - nowMs;
  if (diffMs <= 0) {
    return 'Resetting soon';
  }
  const totalMinutes = Math.ceil(diffMs / 60_000);
  const days = Math.floor(totalMinutes / (60 * 24));
  const hours = Math.floor((totalMinutes % (60 * 24)) / 60);
  const mins = totalMinutes % 60;

  if (days > 0) {
    return `${days}d ${hours}h`;
  }
  if (hours > 0) {
    return `${hours}h ${mins}m`;
  }
  return `${mins}m`;
}

export function formatRelativeTime(timestampMs: number | undefined, nowMs: number): string {
  if (!timestampMs) {
    return 'Never';
  }
  const diffSec = Math.max(0, Math.floor((nowMs - timestampMs) / 1000));
  if (diffSec < 15) {
    return 'Just now';
  }
  if (diffSec < 60) {
    return `${diffSec}s ago`;
  }
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) {
    return `${diffMin}m ago`;
  }
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) {
    return `${diffHr}h ago`;
  }
  return `${Math.floor(diffHr / 24)}d ago`;
}

export function getQuotaTone(percent: number): 'high' | 'mid' | 'low' {
  if (percent >= 50) {
    return 'high';
  }
  if (percent >= 20) {
    return 'mid';
  }
  return 'low';
}

export function getInitials(account: ManagedAccountPublic): string {
  const source = (account.name || account.label || account.email).trim();
  const parts = source.split(/[\s@._-]+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  }
  return source.slice(0, 2).toUpperCase();
}

export function getAvatarHue(seed: string): number {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) | 0;
  }
  return Math.abs(hash) % 360;
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

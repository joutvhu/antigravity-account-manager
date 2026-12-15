import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { ManagedAccountPublic } from '../src/shared/types.ts';
import {
  compareAccountsByQuota,
  getMinQuotaPercent,
  getQuotaSummary,
  isQuotaCacheValid,
} from '../src/shared/quotaUtils.ts';

function makeAccount(
  email: string,
  buckets: NonNullable<ManagedAccountPublic['quota']>['buckets'],
  overrides?: Partial<ManagedAccountPublic['quota']>,
): ManagedAccountPublic {
  return {
    email,
    isGcpTos: false,
    addedAt: 1000,
    quota: {
      buckets,
      fetchedAt: 5000,
      ...overrides,
    },
  };
}

describe('getQuotaSummary', () => {
  it('computes consistent minPercent and headline across multi-bucket accounts', () => {
    const acc = makeAccount('a@example.com', [
      { key: 'gemini_5h', label: 'Gemini (5h)', remainingPercent: 79 },
      { key: 'gemini_weekly', label: 'Gemini (Weekly)', remainingPercent: 67 },
      { key: 'claude_gpt_5h', label: 'Claude / GPT (5h)', remainingPercent: 100 },
      { key: 'claude_gpt_weekly', label: 'Claude / GPT (Weekly)', remainingPercent: 50 },
    ]);

    const summary = getQuotaSummary(acc);
    assert.equal(summary.minPercent, 50);
    assert.equal(summary.primary?.percent, 79);
    assert.equal(summary.headline, 'Min 50% · 79% (Gemini 5h)');
    assert.match(summary.breakdown ?? '', /Claude\/GPT Weekly: 50%/);
  });

  it('formats single-bucket accounts cleanly without redundant min', () => {
    const acc = makeAccount('b@example.com', [
      { key: 'gemini_weekly', label: 'Gemini (Weekly)', remainingPercent: 0 },
    ]);

    const summary = getQuotaSummary(acc);
    assert.equal(summary.minPercent, 0);
    assert.equal(summary.headline, '0% (Gemini Weekly)');
  });

  it('distinguishes unfetched, fetched-empty, and error states', () => {
    const unfetched: ManagedAccountPublic = { email: 'u@example.com', isGcpTos: false, addedAt: 1 };
    assert.equal(getQuotaSummary(unfetched).headline, 'Quota not fetched');

    const emptyFetched = makeAccount('e@example.com', [], { fetchedAt: 5000 });
    assert.equal(getQuotaSummary(emptyFetched).headline, 'No quota buckets');

    const errored = makeAccount('err@example.com', [], { error: 'boom' });
    assert.equal(getQuotaSummary(errored).headline, 'Quota unavailable');
  });
});

describe('compareAccountsByQuota', () => {
  it('sorts by minPercent descending, then avgPercent descending', () => {
    const a = makeAccount('a@example.com', [
      { key: 'gemini_5h', label: 'Gemini (5h)', remainingPercent: 100 },
      { key: 'gemini_weekly', label: 'Gemini (Weekly)', remainingPercent: 50 },
    ]);
    const b = makeAccount('b@example.com', [
      { key: 'gemini_5h', label: 'Gemini (5h)', remainingPercent: 70 },
      { key: 'gemini_weekly', label: 'Gemini (Weekly)', remainingPercent: 50 },
    ]);
    assert.equal(getMinQuotaPercent(a), 50);
    assert.equal(getMinQuotaPercent(b), 50);
    assert.ok(compareAccountsByQuota(a, b) < 0);
  });
});

describe('isQuotaCacheValid', () => {
  it('returns true within TTL and before resetTime', () => {
    const quota = {
      buckets: [
        {
          key: 'gemini_5h' as const,
          label: 'Gemini (5h)',
          remainingPercent: 80,
          resetTime: new Date(10_000).toISOString(),
        },
      ],
      fetchedAt: 5_000,
    };
    assert.equal(isQuotaCacheValid(quota, 60_000, 8_000), true);
    assert.equal(isQuotaCacheValid(quota, 60_000, 10_000), false);
    assert.equal(isQuotaCacheValid(quota, 2_000, 8_000), false);
  });
});

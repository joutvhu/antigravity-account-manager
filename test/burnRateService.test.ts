import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  detectResetCompletions,
  evaluateIdleDrain,
  formatDurationShort,
  recordSamplesAndComputeBurnRates,
} from '../src/services/burnRateService.ts';
import type { AccountQuotaSnapshot } from '../src/shared/types.ts';

describe('formatDurationShort', () => {
  it('formats minutes, hours, and days cleanly', () => {
    assert.equal(formatDurationShort(0), '<1m');
    assert.equal(formatDurationShort(45), '45m');
    assert.equal(formatDurationShort(125), '2h 5m');
    assert.equal(formatDurationShort(26 * 60), '1d 2h');
  });
});

describe('recordSamplesAndComputeBurnRates', () => {
  it('computes burn rate and time left across samples', () => {
    const t0 = 1_000_000;
    const t1 = t0 + 30 * 60_000; // 30m later
    const step1 = recordSamplesAndComputeBurnRates(
      {},
      'User@Example.com',
      [{ key: 'gemini_5h', label: 'Gemini (5h)', remainingPercent: 80 }],
      t0,
    );
    assert.deepEqual(step1.burnRates, {});

    const step2 = recordSamplesAndComputeBurnRates(
      step1.nextStore,
      'user@example.com',
      [{ key: 'gemini_5h', label: 'Gemini (5h)', remainingPercent: 65 }],
      t1,
    );
    const rate = step2.burnRates.gemini_5h;
    assert.ok(rate);
    assert.equal(rate.ratePerHourPercent, 30);
    assert.ok(Math.abs(rate.estimatedMinutesLeft - 130) < 1);
    assert.match(rate.label, /−30%\/h/);
  });

  it('resets sample window when quota replenishes upward', () => {
    const t0 = 1_000_000;
    const step1 = recordSamplesAndComputeBurnRates(
      {},
      'a@example.com',
      [{ key: 'gemini_5h', label: 'Gemini (5h)', remainingPercent: 10 }],
      t0,
    );
    const step2 = recordSamplesAndComputeBurnRates(
      step1.nextStore,
      'a@example.com',
      [{ key: 'gemini_5h', label: 'Gemini (5h)', remainingPercent: 100 }],
      t0 + 5 * 60_000,
    );
    assert.equal(step2.nextStore['a@example.com::gemini_5h'].length, 1);
    assert.deepEqual(step2.burnRates, {});
  });
});

describe('detectResetCompletions', () => {
  it('detects buckets recovering from <=10% to >=80%', () => {
    const prev: AccountQuotaSnapshot = {
      fetchedAt: 1000,
      buckets: [
        { key: 'gemini_5h', label: 'Gemini (5h)', remainingPercent: 0 },
        { key: 'gemini_weekly', label: 'Gemini (Weekly)', remainingPercent: 50 },
      ],
    };
    const curr: AccountQuotaSnapshot = {
      fetchedAt: 2000,
      buckets: [
        { key: 'gemini_5h', label: 'Gemini (5h)', remainingPercent: 100 },
        { key: 'gemini_weekly', label: 'Gemini (Weekly)', remainingPercent: 90 },
      ],
    };
    const recovered = detectResetCompletions(prev, curr);
    assert.equal(recovered.length, 1);
    assert.equal(recovered[0].key, 'gemini_5h');
  });
});

describe('evaluateIdleDrain', () => {
  it('warns when unfocused and idle for >=10m with >=5% drop', () => {
    const prev: AccountQuotaSnapshot = {
      fetchedAt: 1000,
      buckets: [{ key: 'gemini_5h', label: 'Gemini (5h)', remainingPercent: 70 }],
    };
    const curr: AccountQuotaSnapshot = {
      fetchedAt: 2000,
      buckets: [{ key: 'gemini_5h', label: 'Gemini (5h)', remainingPercent: 55 }],
    };
    const now = 1_000_000;
    const msg = evaluateIdleDrain({
      email: 'a@example.com',
      previous: prev,
      current: curr,
      lastUserActivityAt: now - 15 * 60_000,
      isWindowFocused: false,
      now,
    });
    assert.ok(msg);
    assert.match(msg, /dropped 15%/);

    assert.equal(
      evaluateIdleDrain({
        email: 'a@example.com',
        previous: prev,
        current: curr,
        lastUserActivityAt: now - 15 * 60_000,
        isWindowFocused: true,
        now,
      }),
      null,
    );
  });
});

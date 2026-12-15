import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as path from 'node:path';
import {
  deduplicateChromeAccounts,
  extractProfileAccounts,
  profilesFromLocalState,
} from '../src/services/chromeImportService.ts';
import {
  parseAccountsBackup,
  serializeAccountsBackup,
} from '../src/services/backupService.ts';
import { acquireCrossWindowLease } from '../src/services/leaseService.ts';
import type { ManagedAccountPublic } from '../src/shared/types.ts';

describe('chromeImportService', () => {
  it('parses Local State profiles and blocks path traversal', () => {
    const profiles = profilesFromLocalState({
      profile: {
        info_cache: {
          'Profile 1': { name: 'Work', user_name: 'Work@Example.com' },
          Default: { name: 'Personal', user_name: 'personal@example.com' },
        },
      },
    });
    assert.equal(profiles.length, 2);
    assert.equal(profiles[0].name, 'Personal');

    const accounts = extractProfileAccounts(
      path.resolve('/tmp/chrome/User Data'),
      profiles[1],
      () => JSON.stringify({ account_info: [{ email: 'extra@example.com' }] }),
    );
    assert.deepEqual(
      accounts.map((a) => a.email),
      ['extra@example.com', 'work@example.com'],
    );

    const traversal = extractProfileAccounts(
      path.resolve('/tmp/chrome/User Data'),
      { directory: '../../etc', name: 'Evil', email: 'evil@example.com' },
      () => '{}',
    );
    assert.equal(traversal.length, 0);

    const deduped = deduplicateChromeAccounts([
      ...accounts,
      { directory: 'Default', profileName: 'Personal', email: 'WORK@example.com' },
    ]);
    assert.equal(deduped.length, 2);
  });
});

describe('backupService', () => {
  it('round-trips account metadata and filters invalid emails', () => {
    const sample: ManagedAccountPublic[] = [
      {
        email: 'work@example.com',
        label: 'Work',
        group: 'Company',
        pinned: true,
        isGcpTos: false,
        addedAt: 12345,
      },
    ];
    const json = serializeAccountsBackup(sample);
    const parsed = parseAccountsBackup(json);
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0].email, 'work@example.com');
    assert.equal(parsed[0].group, 'Company');
    assert.equal(parsed[0].pinned, true);

    const withInvalid = parseAccountsBackup(
      JSON.stringify([
        { email: 'bad-email' },
        { email: 'GOOD@example.com', displayName: 'Good' },
      ]),
    );
    assert.equal(withInvalid.length, 1);
    assert.equal(withInvalid[0].email, 'good@example.com');
    assert.equal(withInvalid[0].name, 'Good');
  });
});

describe('leaseService', () => {
  it('prevents concurrent acquisition on same port until released', async () => {
    const testPort = 43199;
    const release1 = await acquireCrossWindowLease(testPort);
    assert.ok(release1);

    const release2 = await acquireCrossWindowLease(testPort);
    assert.equal(release2, null);

    release1();
    const release3 = await acquireCrossWindowLease(testPort);
    assert.ok(release3);
    release3();
  });
});

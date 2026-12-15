import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  CacheCleanerService,
  isPathWithinDirectory,
  isValidUuidId,
} from '../src/services/cacheCleanerService.ts';

describe('cacheCleanerService helpers', () => {
  it('validates UUID format strictly', () => {
    assert.equal(isValidUuidId('12345678-1234-1234-1234-123456789abc'), true);
    assert.equal(isValidUuidId('tempmediaStorage'), false);
    assert.equal(isValidUuidId('..'), false);
  });

  it('prevents sibling directory prefix traversal', () => {
    assert.equal(isPathWithinDirectory('/tmp/brain/abc', '/tmp/brain', false), true);
    assert.equal(isPathWithinDirectory('/tmp/brain-other/abc', '/tmp/brain', false), false);
  });
});

describe('CacheCleanerService plan and execution', () => {
  it('keeps newest keepCount tasks and ignores non-UUID folders', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-cache-test-'));
    try {
      const brainDir = path.join(tmpRoot, 'brain');
      const convDir = path.join(tmpRoot, 'conversations');
      fs.mkdirSync(brainDir, { recursive: true });
      fs.mkdirSync(convDir, { recursive: true });

      const nonUuid = path.join(brainDir, 'tempmediaStorage');
      fs.mkdirSync(nonUuid);
      fs.writeFileSync(path.join(nonUuid, 'keep.txt'), 'important');

      const oldId = '11111111-1111-1111-1111-111111111111';
      const newId = '22222222-2222-2222-2222-222222222222';
      const orphanId = '33333333-3333-3333-3333-333333333333';

      fs.mkdirSync(path.join(brainDir, oldId));
      fs.writeFileSync(path.join(brainDir, oldId, 'data.bin'), 'old-data');
      fs.writeFileSync(path.join(convDir, `${oldId}.pb`), 'old-conv');

      fs.mkdirSync(path.join(brainDir, newId));
      const newFile = path.join(brainDir, newId, 'data.bin');
      fs.writeFileSync(newFile, 'new-data');

      const oldTime = new Date(Date.now() - 3600_000);
      fs.utimesSync(path.join(brainDir, oldId, 'data.bin'), oldTime, oldTime);
      fs.utimesSync(path.join(brainDir, oldId), oldTime, oldTime);
      fs.utimesSync(path.join(convDir, `${oldId}.pb`), oldTime, oldTime);

      fs.writeFileSync(path.join(convDir, `${orphanId}.pb`), 'orphan');
      fs.utimesSync(path.join(convDir, `${orphanId}.pb`), oldTime, oldTime);

      const cleaner = new CacheCleanerService({ brainDir, conversationsDir: convDir });
      const plan = await cleaner.getCleanPlan(1);

      assert.equal(plan.tasks.length, 1);
      assert.equal(plan.tasks[0].id, oldId);
      assert.equal(plan.tasks[0].conversations.length, 1);
      assert.equal(plan.orphanConversations.length, 0); // keeping 1 orphan

      const res = await cleaner.executeCleanPlan(plan);
      assert.equal(res.deletedTasks, 1);
      assert.equal(res.deletedFiles, 1);
      assert.equal(res.failedCount, 0);
      assert.equal(fs.existsSync(path.join(brainDir, oldId)), false);
      assert.equal(fs.existsSync(path.join(convDir, `${oldId}.pb`)), false);
      assert.equal(fs.existsSync(path.join(brainDir, newId)), true);
      assert.equal(fs.existsSync(nonUuid), true);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});

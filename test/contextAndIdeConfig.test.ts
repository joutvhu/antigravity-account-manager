import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  extractLatestContextWindow,
  pickCurrentTrajectory,
  pickExtraAgents,
} from '../src/services/contextMonitorService.ts';
import {
  buildUserStatusJson,
  extractInstalledOAuthConfig,
} from '../src/services/ideConfigService.ts';

describe('contextMonitorService pure selectors', () => {
  it('picks newest top-level conversation and extra running/subagent trajectories', () => {
    const summaries = {
      'top-old': {
        summary: 'Old chat',
        lastModifiedTime: '2026-12-01T00:00:00Z',
        stepCount: 3,
      },
      'top-new': {
        summary: 'Main task',
        lastModifiedTime: '2026-12-02T00:00:00Z',
        stepCount: 10,
        status: 'CASCADE_RUN_STATUS_RUNNING',
      },
      'sub-1': {
        summary: 'Researcher',
        lastModifiedTime: '2026-12-03T00:00:00Z',
        stepCount: 4,
        status: 'CASCADE_RUN_STATUS_RUNNING',
        trajectoryMetadata: {
          parentConversationId: 'top-new',
          nestingDepth: 1,
          subagentSpec: { role: 'Code Researcher' },
        },
      },
    };

    const current = pickCurrentTrajectory(summaries);
    assert.ok(current);
    assert.equal(current[0], 'top-new');

    const extras = pickExtraAgents(summaries, 'top-new');
    assert.equal(extras.length, 1);
    assert.equal(extras[0][0], 'sub-1');
  });

  it('extracts context window using max(estimated, sent) and checkpointIndex', () => {
    const win = extractLatestContextWindow({
      generatorMetadata: [
        {
          chatModel: {
            responseModel: 'gemini-3-pro',
            usage: { inputTokens: 12000, cacheReadTokens: 8000 },
            chatStartMetadata: {
              checkpointIndex: 2,
              contextWindowMetadata: {
                estimatedTokensUsed: 500,
                maxContextTokens: 1000000,
              },
            },
          },
        },
      ],
    });
    assert.ok(win);
    assert.equal(win.usedTokens, 20000);
    assert.equal(win.maxTokens, 1000000);
    assert.equal(win.checkpointIndex, 2);
    assert.equal(win.model, 'gemini-3-pro');
  });
});

describe('ideConfigService', () => {
  it('extracts installed OAuth config from mock appRoot', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-ide-cfg-'));
    try {
      fs.mkdirSync(path.join(dir, 'out'), { recursive: true });
      fs.writeFileSync(
        path.join(dir, 'product.json'),
        JSON.stringify({ ideVersion: '2.5.0' }),
      );
      fs.writeFileSync(
        path.join(dir, 'out', 'main.js'),
        `// common/oauthClient.js
        const id = "12345-test.apps.googleusercontent.com";
        const secret = "GOCSPX-testsecret123";
        const s = ["https://www.googleapis.com/auth/userinfo.email","https://www.googleapis.com/auth/cloud-platform"];`,
      );
      const cfg = extractInstalledOAuthConfig(dir);
      assert.ok(cfg);
      assert.equal(cfg.clientId, '12345-test.apps.googleusercontent.com');
      assert.equal(cfg.clientSecret, 'GOCSPX-testsecret123');
      assert.equal(cfg.version, '2.5.0');
      assert.deepEqual(cfg.scopes, [
        'https://www.googleapis.com/auth/userinfo.email',
        'https://www.googleapis.com/auth/cloud-platform',
      ]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('builds UserStatus JSON payload with catalog and settings', () => {
    const json = buildUserStatusJson({
      identity: { email: 'u@example.com', name: 'User' },
      userSettings: { telemetryEnabled: false },
      catalog: {
        defaultAgentModelId: 'm1',
        models: {
          m1: { displayName: 'Gemini Pro', model: 'MODEL_GEMINI_PRO' },
        },
        agentModelSorts: [
          { displayName: 'Default', groups: [{ displayName: 'Google', modelIds: ['m1'] }] },
        ],
      },
    });
    assert.equal(json.email, 'u@example.com');
    assert.equal(json.disableTelemetry, true);
    assert.ok(json.cascadeModelConfigData);
  });
});

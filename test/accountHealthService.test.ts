import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyInferenceProbeResponse,
  DEFAULT_APPEAL_URL,
  sanitizeHttpsUrl,
} from '../src/services/accountHealthService.ts';

describe('sanitizeHttpsUrl', () => {
  it('accepts https URLs and unescapes \\u0026', () => {
    const out = sanitizeHttpsUrl('https://antigravity.google.com/appeal?a=1\\u0026b=2');
    assert.equal(out, 'https://antigravity.google.com/appeal?a=1&b=2');
  });

  it('rejects non-https protocols', () => {
    assert.equal(sanitizeHttpsUrl('javascript:alert(1)'), undefined);
    assert.equal(sanitizeHttpsUrl('http://antigravity.google.com/appeal'), undefined);
  });
});

describe('classifyInferenceProbeResponse', () => {
  it('marks HTTP 200 as healthy ok', () => {
    const res = classifyInferenceProbeResponse(200, '{"candidates": []}', 1000);
    assert.equal(res.healthy, true);
    assert.equal(res.status, 'ok');
    assert.equal(res.checkedAt, 1000);
  });

  it('treats HTTP 429 RESOURCE_EXHAUSTED as healthy quota_exhausted', () => {
    const body = JSON.stringify({
      error: {
        code: 429,
        status: 'RESOURCE_EXHAUSTED',
        message: 'Quota reached.',
      },
    });
    const res = classifyInferenceProbeResponse(429, body, 2000);
    assert.equal(res.healthy, true);
    assert.equal(res.status, 'quota_exhausted');
  });

  it('extracts appeal_url and marks tos_violation on ErrorInfo', () => {
    const body = JSON.stringify({
      error: {
        code: 403,
        status: 'PERMISSION_DENIED',
        message: 'This service has been disabled in this account for a violation of Terms of Service.',
        details: [
          {
            '@type': 'type.googleapis.com/google.rpc.ErrorInfo',
            reason: 'TOS_VIOLATION',
            metadata: {
              appeal_url: 'https://antigravity.google.com/appeal?case=123',
              appeal_url_link_text: 'Submit Appeal',
              uiMessage: 'true',
            },
          },
        ],
      },
    });
    const res = classifyInferenceProbeResponse(403, body, 3000);
    assert.equal(res.healthy, false);
    assert.equal(res.status, 'tos_violation');
    assert.equal(res.actionUrl, 'https://antigravity.google.com/appeal?case=123');
    assert.equal(res.actionLabel, 'Submit Appeal');
  });

  it('falls back to DEFAULT_APPEAL_URL when appeal phrase appears without URL', () => {
    const res = classifyInferenceProbeResponse(
      403,
      'PERMISSION_DENIED: Please submit an appeal to continue using this product.',
      4000,
    );
    assert.equal(res.healthy, false);
    assert.equal(res.status, 'tos_violation');
    assert.equal(res.actionUrl, DEFAULT_APPEAL_URL);
  });

  it('extracts validation_url for VALIDATION_REQUIRED', () => {
    const body = JSON.stringify({
      error: {
        code: 403,
        message: 'Verify your account to continue.',
        details: [
          {
            '@type': 'type.googleapis.com/google.rpc.ErrorInfo',
            reason: 'VALIDATION_REQUIRED',
            metadata: {
              validation_url: 'https://accounts.google.com/signin/continue?s=abc\\u0026t=1',
            },
          },
        ],
      },
    });
    const res = classifyInferenceProbeResponse(403, body, 5000);
    assert.equal(res.healthy, false);
    assert.equal(res.status, 'validation_required');
    assert.equal(res.actionUrl, 'https://accounts.google.com/signin/continue?s=abc&t=1');
    assert.equal(res.actionLabel, 'Verify Account');
  });

  it('classifies region restriction', () => {
    const res = classifyInferenceProbeResponse(
      403,
      'User location is not supported for the API use.',
      6000,
    );
    assert.equal(res.healthy, false);
    assert.equal(res.status, 'region_restricted');
  });
});

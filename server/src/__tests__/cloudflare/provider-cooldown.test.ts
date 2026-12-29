import { describe, expect, it } from 'vitest';
import {
  MAX_PROVIDER_COOLDOWN_MS,
  parseProviderRetryAfterMs,
  parseProviderRetryBody,
  providerCooldownMs,
} from '../../../../cloudflare/worker/src/provider-cooldown.js';

describe('Worker provider cooldown policy', () => {
  const now = 1_800_000_000_000;

  it.each([
    ['2', 2_000],
    ['0.5', 500],
    ['0', 0],
  ])('parses delta-seconds Retry-After %s', (header, expected) => {
    expect(parseProviderRetryAfterMs(header, now)).toBe(expected);
  });

  it('parses HTTP-date Retry-After values', () => {
    expect(parseProviderRetryAfterMs(new Date(now + 45_000).toUTCString(), now)).toBe(45_000);
  });

  it('ignores malformed Retry-After values', () => {
    expect(parseProviderRetryAfterMs('not-a-date-or-delay', now)).toBeUndefined();
  });

  it('clamps untrusted Retry-After values to one day', () => {
    expect(parseProviderRetryAfterMs('999999999', now)).toBe(MAX_PROVIDER_COOLDOWN_MS);
  });

  it('finds nested retry_after and protobuf retryDelay hints', () => {
    expect(parseProviderRetryBody({ error: { details: [{ retryDelay: '1.25s' }] } })).toBe(1_250);
    expect(parseProviderRetryBody({ metadata: { retry_after: 8 } })).toBe(8_000);
  });

  it('uses header hints before body hints and bounded status defaults', () => {
    expect(providerCooldownMs(429, '3', { retry_after: 20 }, now)).toBe(3_000);
    expect(providerCooldownMs(429, null, { retry_after: 20 }, now)).toBe(20_000);
    expect(providerCooldownMs(503, null, null, now)).toBe(10_000);
    expect(providerCooldownMs(400, null, null, now)).toBe(0);
  });
});

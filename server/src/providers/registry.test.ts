import { describe, expect, it } from 'vitest';
import type { Platform } from '@freellmapi/shared/types.js';
import { getAllProviders, getProvider, resolveProvider } from './index.js';

describe('provider registry identity', () => {
  it('exposes no duplicate platform IDs after Map registration', () => {
    const providers = getAllProviders();
    const platformIds = providers.map((provider) => provider.platform);

    expect(platformIds.length).toBeGreaterThan(0);
    expect(new Set(platformIds).size).toBe(platformIds.length);
  });

  it('keeps representative protocol and specialized families registered', () => {
    const platformIds = new Set(getAllProviders().map((provider) => provider.platform));

    for (const platform of [
      'google',
      'cohere',
      'groq',
      'halx',
      'meganova',
      'cloudinary',
      'typecast',
      'cartesia',
      'modelscope',
      'modelscopeintl',
      'tavily',
      'aihorde',
      '60db',
      'custom',
    ]) {
      expect(platformIds.has(platform as Platform), `expected ${platform} to be registered`).toBe(true);
    }
  });

  it('resolves custom endpoints per key without replacing the registry placeholder', () => {
    const placeholder = getProvider('custom');
    const resolved = resolveProvider('custom', 'https://example.invalid/v1');

    expect(placeholder).toBeDefined();
    expect(resolved).toBeDefined();
    expect(resolved).not.toBe(placeholder);
    expect(resolved?.platform).toBe('custom');
    expect(getProvider('custom')).toBe(placeholder);
  });

  it('does not resolve a custom endpoint without a configured base URL', () => {
    expect(resolveProvider('custom')).toBeUndefined();
    expect(resolveProvider('custom', '   ')).toBeUndefined();
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  fetchProviderWithHeaderTimeout,
  normalizeHostedProviderBaseUrl,
  ProviderTransportError,
} from '../../../../cloudflare/worker/src/provider-transport.js';

afterEach(() => vi.restoreAllMocks());

describe('normalizeHostedProviderBaseUrl', () => {
  it('canonicalizes a public HTTPS provider base URL', () => {
    expect(normalizeHostedProviderBaseUrl('https://api.example.com/v1/')).toBe('https://api.example.com/v1');
  });

  it.each([
    'http://api.example.com/v1',
    'http://localhost:11434/v1',
    'https://localhost/v1',
    'https://127.0.0.1/v1',
    'https://10.0.0.8/v1',
    'https://169.254.169.254/latest',
    // WHATWG URL canonicalizes non-decimal and abbreviated IPv4 forms to
    // dotted decimal. The hosted endpoint policy must reject those too.
    'https://2130706433',
    'https://0177.0.0.1',
    'https://0x7f000001',
    'https://127.1',
    'https://0',
    'https://4294967295',
    'https://[::ffff:127.0.0.1]',
    'https://[::1]/v1',
    'https://provider.local/v1',
    'https://provider.internal/v1',
    'https://user:password@api.example.com/v1',
    'https://api.example.com:8443/v1',
    'https://api.example.com/v1?token=secret',
  ])('rejects a non-hosted or unsafe endpoint: %s', (url) => {
    expect(() => normalizeHostedProviderBaseUrl(url)).toThrow(ProviderTransportError);
  });

  it('rejects malformed URLs with a typed transport error', () => {
    expect(() => normalizeHostedProviderBaseUrl('not a URL')).toThrow(ProviderTransportError);
  });
});

describe('fetchProviderWithHeaderTimeout', () => {
  it('uses manual redirect mode and preserves the downstream abort signal', async () => {
    const downstream = new AbortController();
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('ok'));
    await fetchProviderWithHeaderTimeout('https://api.example.com/v1/chat/completions', {
      method: 'POST',
      signal: downstream.signal,
    });
    expect(fetchSpy).toHaveBeenCalledOnce();
    const init = fetchSpy.mock.calls[0][1] as RequestInit;
    expect(init.redirect).toBe('manual');
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(init.signal?.aborted).toBe(false);
  });

  it('rejects redirects instead of following an unvalidated destination', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/admin' } }),
    );
    await expect(fetchProviderWithHeaderTimeout('https://api.example.com/v1', {}))
      .rejects.toMatchObject({ code: 'redirect_blocked' });
  });

  it('fails a response body that stops producing chunks', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(new ReadableStream<Uint8Array>({ pull() { /* intentionally never enqueue */ } })),
    );
    const response = await fetchProviderWithHeaderTimeout('https://api.example.com/v1', {}, 100, 5);
    await expect(response.text()).rejects.toMatchObject({ code: 'timeout' });
  });

  it('cancels the upstream reader when the downstream cancels', async () => {
    let upstreamCancelled = false;
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(new ReadableStream<Uint8Array>({
        cancel() { upstreamCancelled = true; },
      })),
    );
    const response = await fetchProviderWithHeaderTimeout('https://api.example.com/v1', {}, 100, 100);
    await response.body?.cancel('client disconnected');
    expect(upstreamCancelled).toBe(true);
  });

  it('converts a pre-header abort deadline into a typed timeout', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation((_input, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
    }));
    await expect(fetchProviderWithHeaderTimeout('https://api.example.com/v1', {}, 5))
      .rejects.toMatchObject({ code: 'timeout' });
  });
});

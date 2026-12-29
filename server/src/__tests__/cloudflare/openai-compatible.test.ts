import { describe, expect, it } from 'vitest';
import {
  buildOpenAICompatibleRequest,
  copyOpenAICompatibleResponseHeaders,
  createOpenAICompatibleResponse,
  shouldFallbackToNextProvider,
} from '../../../../cloudflare/worker/src/openai-compatible.js';

describe('OpenAI-compatible request golden fixtures', () => {
  const fixtures = [
    {
      name: 'plain text completion',
      input: {
        model: 'public-alias',
        messages: [{ role: 'user', content: 'Hello' }],
        temperature: 0.2,
        max_tokens: 128,
      },
      expected: {
        model: 'vendor/model-a',
        messages: [{ role: 'user', content: 'Hello' }],
        temperature: 0.2,
        max_tokens: 128,
      },
    },
    {
      name: 'multimodal image content',
      input: {
        model: 'public-alias',
        messages: [{
          role: 'user',
          content: [
            { type: 'text', text: 'Describe this image' },
            { type: 'image_url', image_url: { url: 'https://images.example.test/item.png', detail: 'high' } },
          ],
        }],
      },
      expected: {
        model: 'vendor/model-a',
        messages: [{
          role: 'user',
          content: [
            { type: 'text', text: 'Describe this image' },
            { type: 'image_url', image_url: { url: 'https://images.example.test/item.png', detail: 'high' } },
          ],
        }],
      },
    },
    {
      name: 'tool definitions and assistant tool-call history',
      input: {
        model: 'public-alias',
        tools: [{ type: 'function', function: { name: 'lookup', parameters: { type: 'object' } } }],
        tool_choice: 'auto',
        messages: [
          { role: 'assistant', content: null, tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'lookup', arguments: '{"q":"x"}' } }] },
          { role: 'tool', tool_call_id: 'call_1', content: 'result' },
        ],
      },
      expected: {
        model: 'vendor/model-a',
        tools: [{ type: 'function', function: { name: 'lookup', parameters: { type: 'object' } } }],
        tool_choice: 'auto',
        messages: [
          { role: 'assistant', content: null, tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'lookup', arguments: '{"q":"x"}' } }] },
          { role: 'tool', tool_call_id: 'call_1', content: 'result' },
        ],
      },
    },
    {
      name: 'JSON response format and sampling extensions',
      input: {
        model: 'public-alias',
        response_format: { type: 'json_schema', json_schema: { name: 'answer', strict: true, schema: { type: 'object' } } },
        seed: 7,
        top_p: 0.9,
        presence_penalty: 0.1,
        frequency_penalty: 0.2,
      },
      expected: {
        model: 'vendor/model-a',
        response_format: { type: 'json_schema', json_schema: { name: 'answer', strict: true, schema: { type: 'object' } } },
        seed: 7,
        top_p: 0.9,
        presence_penalty: 0.1,
        frequency_penalty: 0.2,
      },
    },
    {
      name: 'streaming request options',
      input: {
        model: 'public-alias',
        stream: true,
        stream_options: { include_usage: true },
        messages: [{ role: 'user', content: 'Stream this' }],
      },
      expected: {
        model: 'vendor/model-a',
        stream: true,
        stream_options: { include_usage: true },
        messages: [{ role: 'user', content: 'Stream this' }],
      },
    },
  ];

  it.each(fixtures)('preserves $name while rewriting only the upstream model', ({ input, expected }) => {
    const before = structuredClone(input);
    expect(buildOpenAICompatibleRequest(input, 'vendor/model-a')).toEqual(expected);
    expect(input).toEqual(before);
  });

  it('rejects arrays, missing aliases and empty configured upstream models', () => {
    expect(() => buildOpenAICompatibleRequest([] as unknown as Record<string, unknown>, 'model')).toThrow(TypeError);
    expect(() => buildOpenAICompatibleRequest({ messages: [] }, 'model')).toThrow('model field is required');
    expect(() => buildOpenAICompatibleRequest({ model: 'alias' }, '  ')).toThrow('upstream model is empty');
  });
});

describe('OpenAI-compatible response golden fixtures', () => {
  it('copies compatibility headers but excludes cookies and hop-by-hop headers', () => {
    const source = new Headers({
      'content-type': 'text/event-stream',
      'retry-after': '2',
      'x-request-id': 'req_123',
      'openai-processing-ms': '17',
      'set-cookie': 'session=secret',
      connection: 'keep-alive',
      'transfer-encoding': 'chunked',
    });
    const copied = copyOpenAICompatibleResponseHeaders(source);
    expect(copied.get('content-type')).toBe('text/event-stream');
    expect(copied.get('retry-after')).toBe('2');
    expect(copied.get('x-request-id')).toBe('req_123');
    expect(copied.get('openai-processing-ms')).toBe('17');
    expect(copied.has('set-cookie')).toBe(false);
    expect(copied.has('connection')).toBe(false);
    expect(copied.has('transfer-encoding')).toBe(false);
  });

  it('preserves complete structured client-error bodies and retry metadata', async () => {
    const body = JSON.stringify({ error: { message: 'Invalid model parameter', type: 'invalid_request_error', code: 'model_not_found' } });
    const upstream = new Response(body, {
      status: 400,
      statusText: 'Bad Request',
      headers: { 'content-type': 'application/json', 'x-request-id': 'req_error', 'retry-after': '3' },
    });
    const response = createOpenAICompatibleResponse(upstream, 'Example Provider', 'vendor/model-a', {
      'access-control-allow-origin': '*',
    });
    expect(response.status).toBe(400);
    expect(response.headers.get('retry-after')).toBe('3');
    expect(response.headers.get('x-request-id')).toBe('req_error');
    expect(await response.text()).toBe(body);
  });

  it('preserves status and streaming bytes without buffering the body', async () => {
    const chunks = ['data: {"choices":[]}', '\n\n', 'data: [DONE]\n\n'];
    let index = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (index === chunks.length) return controller.close();
        controller.enqueue(new TextEncoder().encode(chunks[index++]));
      },
    });
    const upstream = new Response(body, {
      status: 206,
      statusText: 'Partial Content',
      headers: { 'content-type': 'text/event-stream', 'x-request-id': 'req_stream' },
    });
    const response = createOpenAICompatibleResponse(upstream, 'Example Provider', 'vendor/model-a', {
      'access-control-allow-origin': '*',
    });

    expect(response.status).toBe(206);
    expect(response.statusText).toBe('Partial Content');
    expect(response.headers.get('content-type')).toBe('text/event-stream');
    expect(response.headers.get('x-request-id')).toBe('req_stream');
    expect(response.headers.get('x-freellmapi-provider')).toBe('Example Provider');
    expect(response.headers.get('x-freellmapi-model')).toBe('vendor/model-a');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.text()).toBe(chunks.join(''));
  });
});

describe('provider fallback status policy', () => {
  it.each([408, 425, 429, 500, 502, 503, 599])('tries another provider for transient HTTP %i', (status) => {
    expect(shouldFallbackToNextProvider(status)).toBe(true);
  });

  it.each([200, 301, 400, 401, 403, 404, 422, 499, 600])('does not retry client or nonstandard HTTP %i', (status) => {
    expect(shouldFallbackToNextProvider(status)).toBe(false);
  });
});

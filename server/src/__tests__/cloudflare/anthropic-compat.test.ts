import { describe, expect, it } from 'vitest';
import {
  anthropicMessageFromChat,
  buildChatBodyFromAnthropic,
  createAnthropicResponse,
} from '../../../../cloudflare/worker/src/anthropic-compat.js';

describe('Anthropic Messages compatibility mapping', () => {
  it('maps system, user and assistant messages plus generation settings', () => {
    const result = buildChatBodyFromAnthropic({
      model: 'claude-alias',
      system: 'Be concise.',
      messages: [
        { role: 'user', content: 'Hello' },
        { role: 'assistant', content: [{ type: 'text', text: 'Hi' }] },
      ],
      max_tokens: 120,
      temperature: 0.2,
      top_p: 0.9,
      stop_sequences: ['END'],
      metadata: { user_id: 'client-7' },
    });
    expect(result).toMatchObject({
      model: 'claude-alias',
      messages: [
        { role: 'system', content: 'Be concise.' },
        { role: 'user', content: 'Hello' },
        { role: 'assistant', content: 'Hi' },
      ],
      max_tokens: 120,
      temperature: 0.2,
      top_p: 0.9,
      stop: ['END'],
      user: 'client-7',
    });
    expect(result).not.toHaveProperty('metadata');
  });

  it('maps base64 images, tools and tool results', () => {
    const result = buildChatBodyFromAnthropic({
      model: 'claude-alias',
      max_tokens: 100,
      messages: [
        { role: 'user', content: [
          { type: 'text', text: 'Describe it' },
          { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'aGVsbG8=' } },
        ] },
        { role: 'assistant', content: [
          { type: 'tool_use', id: 'toolu_1', name: 'lookup', input: { q: 'x' } },
        ] },
        { role: 'user', content: [
          { type: 'tool_result', tool_use_id: 'toolu_1', content: 'found' },
        ] },
      ],
      tools: [{ name: 'lookup', description: 'Look up', input_schema: { type: 'object', properties: {} } }],
      tool_choice: { type: 'tool', name: 'lookup' },
    });
    expect(result.messages[0]).toMatchObject({
      role: 'user',
      content: [
        { type: 'text', text: 'Describe it' },
        { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,aGVsbG8=' } },
      ],
    });
    expect(result.messages[1]).toMatchObject({
      role: 'assistant',
      tool_calls: [{ id: 'toolu_1', function: { name: 'lookup', arguments: '{"q":"x"}' } }],
    });
    expect(result.messages[2]).toMatchObject({ role: 'tool', tool_call_id: 'toolu_1', content: 'found' });
    expect(result.tools).toMatchObject([{ function: { name: 'lookup' } }]);
    expect(result.tool_choice).toMatchObject({ type: 'function', function: { name: 'lookup' } });
  });

  it('rejects incomplete and unsupported streaming tool-use requests', () => {
    expect(() => buildChatBodyFromAnthropic({ model: 'm', messages: [] , max_tokens: 20 })).toThrow(/non-empty/);
    expect(() => buildChatBodyFromAnthropic({
      model: 'm', max_tokens: 20, stream: true,
      messages: [{ role: 'user', content: 'hi' }],
      tools: [{ name: 'lookup', input_schema: { type: 'object' } }],
    })).toThrow(/Streaming Anthropic tool-use/);
    expect(() => buildChatBodyFromAnthropic({
      model: 'm', max_tokens: 20, thinking: { type: 'enabled' },
      messages: [{ role: 'user', content: 'hi' }],
    })).toThrow(/thinking configuration/);
  });

  it('maps chat text/tool calls and token usage to a Messages response', () => {
    expect(anthropicMessageFromChat({
      id: 'chatcmpl_123',
      model: 'upstream-model',
      choices: [{
        index: 0,
        message: {
          role: 'assistant',
          content: 'Here is the result.',
          tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'lookup', arguments: '{"q":"x"}' } }],
        },
        finish_reason: 'tool_calls',
      }],
      usage: { prompt_tokens: 10, completion_tokens: 5 },
    })).toMatchObject({
      id: 'msg_123',
      type: 'message',
      role: 'assistant',
      content: [
        { type: 'text', text: 'Here is the result.' },
        { type: 'tool_use', id: 'call_1', name: 'lookup', input: { q: 'x' } },
      ],
      stop_reason: 'tool_use',
      usage: { input_tokens: 10, output_tokens: 5 },
    });
  });

  it('converts upstream errors to Anthropic error envelopes', async () => {
    const response = await createAnthropicResponse(new Response(
      JSON.stringify({ error: { message: 'rate limited' } }),
      { status: 429, headers: { 'content-type': 'application/json' } },
    ));
    expect(response.status).toBe(429);
    expect(await response.json()).toMatchObject({
      type: 'error',
      error: { type: 'rate_limit_error', message: 'rate limited' },
    });
  });

  it('emits Anthropic text SSE lifecycle events for chat streams', async () => {
    const source = [
      'data: {"id":"chatcmpl_stream","object":"chat.completion.chunk","model":"model-x","choices":[{"index":0,"delta":{"content":"hello"},"finish_reason":null}]}',
      '',
      'data: {"id":"chatcmpl_stream","object":"chat.completion.chunk","model":"model-x","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}',
      '',
      'data: [DONE]',
      '',
    ].join('\n');
    const response = await createAnthropicResponse(new Response(source, {
      headers: { 'content-type': 'text/event-stream', 'x-freellmapi-model': 'model-x' },
    }));
    const text = await response.text();
    expect(text).toContain('event: message_start');
    expect(text).toContain('event: content_block_start');
    expect(text).toContain('event: content_block_delta');
    expect(text).toContain('"text":"hello"');
    expect(text).toContain('"stop_reason":"end_turn"');
    expect(text).toContain('event: message_stop');
  });
});

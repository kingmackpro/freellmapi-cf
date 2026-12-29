import { describe, expect, it } from 'vitest';
import {
  buildChatBodyFromLegacyCompletion,
  createLegacyCompletionResponse,
  createLegacyCompletionStream,
  legacyCompletionFromChatResponse,
} from '../../../../cloudflare/worker/src/legacy-completions.js';

describe('legacy OpenAI Completions compatibility', () => {
  it('maps a single prompt and portable generation fields to chat', () => {
    expect(buildChatBodyFromLegacyCompletion({
      model: 'public-model',
      prompt: 'write a short greeting',
      max_tokens: 80,
      temperature: 0.4,
      top_p: 0.9,
      stop: ['END'],
      user: 'client-1',
    })).toEqual({
      model: 'public-model',
      messages: [{ role: 'user', content: 'write a short greeting' }],
      max_tokens: 80,
      temperature: 0.4,
      top_p: 0.9,
      stop: ['END'],
      user: 'client-1',
    });
  });

  it('rejects unsupported semantics instead of silently changing them', () => {
    expect(() => buildChatBodyFromLegacyCompletion({ model: 'm', prompt: ['a', 'b'] })).toThrow(/one string prompt/);
    expect(() => buildChatBodyFromLegacyCompletion({ model: 'm', prompt: 'x', suffix: 'y' })).toThrow(/suffix/);
    expect(() => buildChatBodyFromLegacyCompletion({ model: 'm', prompt: 'x', best_of: 3 })).toThrow(/best_of/);
    expect(() => buildChatBodyFromLegacyCompletion({ model: 'm', prompt: 'x', echo: true })).toThrow(/echo/);
    expect(() => buildChatBodyFromLegacyCompletion({ model: 'm', prompt: 'x', logprobs: 2 })).toThrow(/logprobs/);
  });

  it('maps chat choices and usage to legacy text_completion shape', () => {
    expect(legacyCompletionFromChatResponse({
      id: 'chat-1',
      created: 123,
      model: 'upstream-model',
      choices: [{ index: 0, message: { role: 'assistant', content: 'hello' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3 },
    })).toEqual({
      id: 'chat-1',
      object: 'text_completion',
      created: 123,
      model: 'upstream-model',
      choices: [{ text: 'hello', index: 0, logprobs: null, finish_reason: 'stop' }],
      usage: { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3 },
    });
  });

  it('translates streamed chat deltas to legacy text completion chunks', async () => {
    const source = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('data: {"id":"c1","object":"chat.completion.chunk","created":1,"model":"m","choices":[{"index":0,"delta":{"content":"hi"},"finish_reason":null}]}\n\n'));
        controller.enqueue(new TextEncoder().encode('data: [DONE]\n\n'));
        controller.close();
      },
    });
    const response = await new Response(createLegacyCompletionStream(source)).text();
    expect(response).toContain('"object":"text_completion"');
    expect(response).toContain('"text":"hi"');
    expect(response).toContain('data: [DONE]');
  });

  it('preserves upstream errors without trying to parse them as completions', async () => {
    const original = new Response('{"error":{"message":"invalid"}}', {
      status: 400,
      headers: { 'content-type': 'application/json' },
    });
    const response = await createLegacyCompletionResponse(original);
    expect(response.status).toBe(400);
    expect(await response.text()).toBe('{"error":{"message":"invalid"}}');
  });
});

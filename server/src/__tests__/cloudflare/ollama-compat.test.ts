import { describe, expect, it } from 'vitest';
import {
  buildChatBodyFromOllama,
  createOllamaNdjsonStream,
  createOllamaResponse,
  ollamaResponseFromChat,
} from '../../../../cloudflare/worker/src/ollama-compat.js';

describe('Ollama API compatibility mapping', () => {
  it('maps /api/chat messages, images and generation options', () => {
    expect(buildChatBodyFromOllama({
      model: 'ollama-alias',
      stream: false,
      messages: [{ role: 'user', content: 'Describe this', images: ['aGVsbG8='] }],
      options: { temperature: 0.2, top_p: 0.8, top_k: 30, num_predict: 128, seed: 7 },
      format: 'json',
    })).toMatchObject({
      model: 'ollama-alias',
      stream: false,
      messages: [{
        role: 'user',
        content: [
          { type: 'text', text: 'Describe this' },
          { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,aGVsbG8=' } },
        ],
      }],
      temperature: 0.2,
      top_p: 0.8,
      top_k: 30,
      max_tokens: 128,
      seed: 7,
      response_format: { type: 'json_object' },
    });
  });

  it('maps /api/generate prompt/system and generation options', () => {
    expect(buildChatBodyFromOllama({
      model: 'ollama-alias',
      prompt: 'Write a poem',
      system: 'Be creative',
      stream: false,
      options: { num_predict: 40, stop: ['END'] },
    }, true)).toMatchObject({
      model: 'ollama-alias',
      messages: [
        { role: 'system', content: 'Be creative' },
        { role: 'user', content: 'Write a poem' },
      ],
      max_tokens: 40,
      stop: ['END'],
      stream: false,
    });
  });

  it('rejects invalid messages and unsupported raw prompt modes', () => {
    expect(() => buildChatBodyFromOllama({ model: 'm', messages: [] })).toThrow(/non-empty/);
    expect(() => buildChatBodyFromOllama({ model: 'm', prompt: 'x', raw: true }, true)).toThrow(/raw/);
    expect(() => buildChatBodyFromOllama({
      model: 'm', stream: true, messages: [{ role: 'user', content: 'hi' }],
      tools: [{ type: 'function', function: { name: 'x', parameters: {} } }],
    })).toThrow(/Streaming Ollama tool-call/);
  });

  it('maps chat JSON responses to Ollama chat and generate objects', () => {
    const chat = {
      model: 'upstream-model',
      created: 1,
      choices: [{ message: { role: 'assistant', content: 'hello' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 3, completion_tokens: 2 },
    };
    expect(ollamaResponseFromChat(chat)).toMatchObject({
      model: 'upstream-model',
      message: { role: 'assistant', content: 'hello' },
      done: true,
      prompt_eval_count: 3,
      eval_count: 2,
    });
    expect(ollamaResponseFromChat(chat, true)).toMatchObject({
      model: 'upstream-model',
      response: 'hello',
      done: true,
    });
  });

  it('converts OpenAI SSE events into Ollama newline-delimited JSON', async () => {
    const source = [
      'data: {"model":"upstream","created":1,"choices":[{"delta":{"content":"hello"},"finish_reason":null}]}',
      '',
      'data: {"model":"upstream","created":1,"choices":[{"delta":{},"finish_reason":"stop"}]}',
      '',
      'data: [DONE]',
      '',
    ].join('\n');
    const response = await new Response(createOllamaNdjsonStream(
      new Response(source, { headers: { 'content-type': 'text/event-stream' } }).body!,
    )).text();
    const rows = response.trim().split('\n').map((line) => JSON.parse(line));
    expect(rows[0]).toMatchObject({ message: { content: 'hello' }, done: false });
    expect(rows[rows.length - 1]).toMatchObject({ done: true, done_reason: 'stop' });
  });

  it('converts upstream errors to Ollama error objects', async () => {
    const response = await createOllamaResponse(new Response(
      JSON.stringify({ error: { message: 'provider rejected request' } }),
      { status: 400, headers: { 'content-type': 'application/json' } },
    ));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'provider rejected request' });
  });
});

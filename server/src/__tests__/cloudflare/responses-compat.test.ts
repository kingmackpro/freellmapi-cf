import { describe, expect, it } from 'vitest';
import {
  buildChatBodyFromResponses,
  createResponsesResponse,
  responsesObjectFromChat,
} from '../../../../cloudflare/worker/src/responses-compat.js';

describe('OpenAI Responses compatibility mapping', () => {
  it('maps instructions, string input and generation options', () => {
    expect(buildChatBodyFromResponses({
      model: 'responses-alias',
      instructions: 'Be concise.',
      input: 'Say hello.',
      max_output_tokens: 80,
      temperature: 0.2,
      top_p: 0.9,
      stream: false,
      user: 'client-1',
    })).toMatchObject({
      model: 'responses-alias',
      messages: [
        { role: 'system', content: 'Be concise.' },
        { role: 'user', content: 'Say hello.' },
      ],
      max_tokens: 80,
      temperature: 0.2,
      top_p: 0.9,
      stream: false,
      user: 'client-1',
    });
  });

  it('maps structured input messages, images and function-call history', () => {
    expect(buildChatBodyFromResponses({
      model: 'responses-alias',
      input: [
        { type: 'message', role: 'user', content: [
          { type: 'input_text', text: 'What is in this picture?' },
          { type: 'input_image', image_url: 'https://images.example.test/photo.png' },
        ] },
        { type: 'function_call', call_id: 'call_1', name: 'lookup', arguments: '{"q":"x"}' },
        { type: 'function_call_output', call_id: 'call_1', output: { result: 'found' } },
      ],
      tools: [{ type: 'function', name: 'lookup', parameters: { type: 'object', properties: {} } }],
      tool_choice: { type: 'function', name: 'lookup' },
    })).toMatchObject({
      messages: [
        { role: 'user', content: [
          { type: 'text', text: 'What is in this picture?' },
          { type: 'image_url', image_url: { url: 'https://images.example.test/photo.png' } },
        ] },
        { role: 'assistant', tool_calls: [{ id: 'call_1', function: { name: 'lookup' } }] },
        { role: 'tool', tool_call_id: 'call_1', content: '{"result":"found"}' },
      ],
      tools: [{ function: { name: 'lookup' } }],
      tool_choice: { type: 'function', function: { name: 'lookup' } },
    });
  });

  it('maps JSON schema output format', () => {
    expect(buildChatBodyFromResponses({
      model: 'm',
      input: 'hello',
      text: { format: { type: 'json_schema', name: 'answer', schema: { type: 'object' }, strict: true } },
    }).response_format).toEqual({
      type: 'json_schema',
      json_schema: { name: 'answer', schema: { type: 'object' }, strict: true },
    });
  });

  it('rejects unsupported stateful/reasoning and streaming tool features', () => {
    expect(() => buildChatBodyFromResponses({ model: 'm', input: 'hi', previous_response_id: 'resp_1' })).toThrow(/previous_response_id/);
    expect(() => buildChatBodyFromResponses({ model: 'm', input: 'hi', reasoning: { effort: 'high' } })).toThrow(/reasoning/);
    expect(() => buildChatBodyFromResponses({
      model: 'm', input: 'hi', stream: true,
      tools: [{ type: 'function', name: 'lookup', parameters: {} }],
    })).toThrow(/Streaming Responses function-call/);
  });

  it('converts chat completion results into a Responses object with usage', () => {
    expect(responsesObjectFromChat({
      id: 'chatcmpl_123',
      created: 123,
      model: 'upstream-model',
      choices: [{ message: { role: 'assistant', content: 'Hello' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 },
    })).toMatchObject({
      id: 'resp_123',
      object: 'response',
      status: 'completed',
      output_text: 'Hello',
      output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Hello' }] }],
      usage: { input_tokens: 5, output_tokens: 2, total_tokens: 7 },
    });
  });

  it('finishes the Responses lifecycle when the upstream closes without a [DONE] marker', async () => {
    const finalChunk = 'data: {"id":"chatcmpl_eof","created":1,"model":"model-x","choices":[{"delta":{"content":"tail"},"finish_reason":null}]}';
    const response = await createResponsesResponse(new Response(finalChunk, {
      headers: { 'content-type': 'text/event-stream' },
    }));
    const text = await response.text();
    expect(text).toContain('event: response.output_text.done');
    expect(text).toContain('event: response.content_part.done');
    expect(text).toContain('event: response.output_item.done');
    expect(text).toContain('event: response.completed');
  });

  it('converts chat SSE into Responses text delta lifecycle events', async () => {
    const source = [
      'data: {"id":"chatcmpl_stream","created":1,"model":"model-x","choices":[{"delta":{"content":"hello"},"finish_reason":null}]}',
      '',
      'data: {"id":"chatcmpl_stream","created":1,"model":"model-x","choices":[{"delta":{},"finish_reason":"stop"}]}',
      '',
      'data: [DONE]',
      '',
    ].join('\n');
    const response = await createResponsesResponse(new Response(source, {
      headers: { 'content-type': 'text/event-stream', 'x-freellmapi-model': 'model-x' },
    }));
    const text = await response.text();
    expect(text).toContain('event: response.created');
    expect(text).toContain('event: response.output_text.delta');
    expect(text).toContain('"delta":"hello"');
    expect(text).toContain('event: response.output_text.done');
    expect(text).toContain('event: response.completed');
  });
});

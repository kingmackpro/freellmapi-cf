import { describe, expect, it } from 'vitest';
import {
  buildChatBodyFromGemini,
  createGeminiResponse,
  geminiChunkFromChat,
  geminiResponseFromChat,
} from '../../../../cloudflare/worker/src/gemini-compat.js';

describe('Gemini generateContent compatibility mapping', () => {
  it('maps system instructions, user/model contents and generation config', () => {
    const result = buildChatBodyFromGemini('gemini-alias', {
      systemInstruction: { parts: [{ text: 'Be concise.' }] },
      contents: [
        { role: 'user', parts: [{ text: 'Hello' }] },
        { role: 'model', parts: [{ text: 'Hi' }] },
      ],
      generationConfig: {
        temperature: 0.2,
        topP: 0.8,
        maxOutputTokens: 128,
        stopSequences: ['END'],
        candidateCount: 1,
      },
    });
    expect(result).toMatchObject({
      model: 'gemini-alias',
      stream: false,
      messages: [
        { role: 'system', content: 'Be concise.' },
        { role: 'user', content: 'Hello' },
        { role: 'assistant', content: 'Hi' },
      ],
      temperature: 0.2,
      top_p: 0.8,
      max_tokens: 128,
      stop: ['END'],
      n: 1,
    });
  });

  it('maps inline image data and function declarations', () => {
    const result = buildChatBodyFromGemini('vision-alias', {
      contents: [{ role: 'user', parts: [
        { text: 'Describe this.' },
        { inlineData: { mimeType: 'image/png', data: 'aGVsbG8=' } },
      ] }],
      tools: [{ functionDeclarations: [{
        name: 'lookup',
        description: 'Look up a value',
        parameters: { type: 'object', properties: { key: { type: 'string' } } },
      }] }],
      toolConfig: { functionCallingConfig: { mode: 'ANY', allowedFunctionNames: ['lookup'] } },
    });
    expect(result.messages).toEqual([{
      role: 'user',
      content: [
        { type: 'text', text: 'Describe this.' },
        { type: 'image_url', image_url: { url: 'data:image/png;base64,aGVsbG8=' } },
      ],
    }]);
    expect(result.tools).toMatchObject([{ function: { name: 'lookup' } }]);
    expect(result.tool_choice).toBe('required');
  });

  it('rejects streaming function-call deltas until their partial arguments are mapped', () => {
    expect(() => buildChatBodyFromGemini('m', {
      contents: [{ role: 'user', parts: [{ text: 'lookup' }] }],
      tools: [{ functionDeclarations: [{ name: 'lookup', parameters: { type: 'object' } }] }],
    }, true)).toThrow(/Streaming Gemini function-call/);
  });

  it('rejects Gemini safety/thinking settings it cannot faithfully enforce', () => {
    expect(() => buildChatBodyFromGemini('m', {
      contents: [{ role: 'user', parts: [{ text: 'hi' }] }],
      safetySettings: [],
    })).toThrow(/safetySettings/);
    expect(() => buildChatBodyFromGemini('m', {
      contents: [{ role: 'user', parts: [{ text: 'hi' }] }],
      generationConfig: { thinkingConfig: { thinkingBudget: 1024 } },
    })).toThrow(/thinkingConfig/);
  });

  it('maps chat choices and usage metadata to Gemini candidates', () => {
    expect(geminiResponseFromChat({
      model: 'upstream-model',
      choices: [{ index: 0, message: { role: 'assistant', content: 'Hello' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 4, completion_tokens: 2, total_tokens: 6 },
    })).toEqual({
      candidates: [{
        content: { role: 'model', parts: [{ text: 'Hello' }] },
        index: 0,
        finishReason: 'STOP',
      }],
      modelVersion: 'upstream-model',
      usageMetadata: { promptTokenCount: 4, candidatesTokenCount: 2, totalTokenCount: 6 },
    });
  });

  it('does not emit a terminal finishReason for intermediate stream chunks', () => {
    expect(geminiChunkFromChat({
      choices: [{ index: 0, delta: { content: 'hi' }, finish_reason: null }],
    })).toEqual({ candidates: [{
      content: { role: 'model', parts: [] }, index: 0,
    }] });
  });

  it('converts provider error envelopes to Gemini error shape', async () => {
    const response = await createGeminiResponse(new Response(
      JSON.stringify({ error: { message: 'invalid request' } }),
      { status: 400, headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*' } },
    ));
    expect(response.status).toBe(400);
    expect(response.headers.get('access-control-allow-origin')).toBe('*');
    expect(await response.json()).toMatchObject({
      error: { code: 400, status: 'INVALID_ARGUMENT', message: 'invalid request' },
    });
  });
});

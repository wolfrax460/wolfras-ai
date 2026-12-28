import { diff } from '../src/lib/diff';
import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { liveLabel, segmentsOf, summary } from '../src/lib/activity';
import { applyChunk, type Draft } from '../src/lib/api';
import { boostQuietSpeech, encodeWav } from '../src/lib/audio';
import { exportArchive, fromJsonl, importFiles, toJsonl } from '../src/lib/data';
import { deleteConversation, getMessages, listConversations, saveConversation } from '../src/lib/db';
import { familyOf, modelName } from '../src/lib/models';
import { thinkingParams, toApiMessages } from '../src/lib/request';
import { customJsonError, DEFAULTS, sanitizeSettings } from '../src/lib/settings';
import { leafUnder, pathTo, siblingsOf } from '../src/lib/tree';
import type { Capabilities, Conversation, Message } from '../src/lib/types';

const caps: Capabilities = { vision: false, audio: false, reasoning: true, tools: true, contextSize: 4096 };
const msg = (id: string, parentId: string | null, role: Message['role'], extra: Partial<Message> = {}): Message =>
  ({ id, conversationId: 'c', parentId, role, content: id, createdAt: Number(id.slice(1)), ...extra });
const tree = [msg('m1', null, 'user'), msg('m2', 'm1', 'assistant'), msg('m3', 'm1', 'assistant'), msg('m4', 'm3', 'user')];
const conversation: Conversation = { id: 'c', title: 'Hi', createdAt: 1, updatedAt: 2, leafId: 'm4' };

describe('message tree', () => {
  it('follows branches', () => {
    expect(pathTo(tree, 'm4').map((m) => m.id)).toEqual(['m1', 'm3', 'm4']);
    expect(siblingsOf(tree, tree[1]!)).toHaveLength(2);
    expect(leafUnder(tree, 'm3')).toBe('m4');
  });
});

describe('requests', () => {
  it('maps thinking levels, only for models that think', () => {
    expect(thinkingParams('off', caps)).toEqual({ reasoning_budget_tokens: 0, chat_template_kwargs: { enable_thinking: false } });
    expect(thinkingParams('max', caps)).toMatchObject({ reasoning_budget_tokens: -1 });
    expect(thinkingParams('high', { ...caps, reasoning: false })).toEqual({});
  });

  it('falls back to PDF text for non-vision models and drops unanswered tool calls', () => {
    const user = msg('m1', null, 'user', { content: 'read', attachments: [{ id: 'a', kind: 'pdf', name: 'x.pdf', text: 'page text', images: ['data:image/jpeg;base64,AA'] }] });
    const reply = msg('m2', 'm1', 'assistant', { content: 'ok', toolCalls: [{ id: 't', type: 'function', function: { name: 'f', arguments: '{}' } }] });
    const out = toApiMessages([user, reply], DEFAULTS, caps);
    expect(JSON.stringify(out[0])).toContain('page text');
    expect(JSON.stringify(out[0])).not.toContain('image_url');
    expect(out[1]).not.toHaveProperty('tool_calls');
    expect(JSON.stringify(toApiMessages([user], DEFAULTS, { ...caps, vision: true }))).toContain('image_url');
  });

  it('assembles streamed tool calls', () => {
    const draft: Draft = { content: '', reasoning: '', toolCalls: [], finish: null };
    applyChunk(draft, { choices: [{ delta: { tool_calls: [{ index: 0, id: 'a', function: { name: 'run', arguments: '{"x"' } }] } }] });
    applyChunk(draft, { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: ':1}' } }] }, finish_reason: 'tool_calls' }] });
    expect(draft.toolCalls[0]!.function).toEqual({ name: 'run', arguments: '{"x":1}' });
    expect(draft.finish).toBe('tool_calls');
  });
});

describe('settings', () => {
  it('rejects wrong types and unknown values', () => {
    const out = sanitizeSettings({ theme: 'pink', sendOnEnter: 'no', pdfDpi: 9000, evil: 1, mcpServers: [{}] });
    expect(out).toEqual({ ...DEFAULTS, pdfDpi: 300 });
  });
  it('validates custom JSON', () => {
    expect(customJsonError('{"temperature":1}')).toBeNull();
    expect(customJsonError('[1]')).toBeTruthy();
    expect(customJsonError('{')).toBeTruthy();
  });
});

describe('names and audio', () => {
  it('formats model names', () => {
    const id = 'Qwen/Qwen3-8B-GGUF:Q4_K_M';
    expect(modelName(id, 'short')).toBe('Qwen3-8B');
    expect(modelName(id, 'detailed')).toBe('Qwen / Qwen3-8B · Q4_K_M');
    expect(modelName(id, 'raw')).toBe(id);
    expect(familyOf(id)).toBe('Qwen');
  });
  it('boosts quiet speech at most eight times and leaves loud speech alone', () => {
    const tone = (a: number) => Float32Array.from({ length: 16000 }, (_, i) => a * Math.sin(i / 3));
    const peak = (s: Float32Array) => Math.max(...s);
    expect(peak(boostQuietSpeech(tone(0.001)))).toBeCloseTo(0.001, 4); // below speech level
    expect(peak(boostQuietSpeech(tone(0.005)))).toBeCloseTo(0.04, 3);
    expect(peak(boostQuietSpeech(tone(0.8)))).toBeCloseTo(0.8, 3);
    expect(encodeWav(tone(0.5))).toHaveLength(32044);
  });
});

describe('storage, export and import', () => {
  it('round-trips a backup without leaking the API key', async () => {
    await saveConversation(conversation, tree);
    const zip = await exportArchive({ ...DEFAULTS, apiKey: 'wai_secret', systemMessage: 'hello' });
    await deleteConversation('c');
    expect(await listConversations()).toHaveLength(0);
    expect(await getMessages('c')).toHaveLength(0);

    const result = await importFiles([new File([zip as BlobPart], 'backup.zip')], { ...DEFAULTS, apiKey: 'mine' });
    expect(result.conversations).toBe(1);
    expect(result.settings).toMatchObject({ apiKey: 'mine', systemMessage: 'hello' });
    const [imported] = await listConversations();
    const rows = await getMessages(imported!.id);
    expect(pathTo(rows, imported!.leafId).map((m) => m.content)).toEqual(['m1', 'm3', 'm4']);
    expect(new TextDecoder().decode(zip)).not.toContain('wai_secret');
  });

  it('refuses files that are not conversations', () => {
    expect(() => fromJsonl('{"a":1}')).toThrow();
    expect(() => fromJsonl(toJsonl(conversation, [{ ...tree[0]!, role: 'system' as never }]))).toThrow();
  });
});

describe('status line', () => {
  const call = { id: 't', type: 'function' as const, function: { name: 'run_javascript', arguments: '{}' } };
  const asked = msg('m2', 'm1', 'assistant', { content: '', reasoning: 'hm', thoughtMs: 12_000, toolCalls: [call] });
  const result = msg('m3', 'm2', 'tool', { content: '42', toolCallId: 't' });

  it('names the current step', () => {
    expect(liveLabel([])).toBe('Processing your message');
    expect(liveLabel([asked])).toBe('Running code');
    expect(liveLabel([asked, result])).toBe('Reading the result');
    expect(liveLabel([msg('m4', 'm3', 'assistant', { content: 'x' })])).toBe('Writing the answer');
  });
  it('groups work between answer text and summarizes it', () => {
    const segments = segmentsOf([asked, result, msg('m4', 'm3', 'assistant', { content: 'done' })]);
    expect(segments.map((s) => s.kind)).toEqual(['steps', 'text']);
    expect(segments[0]!.kind === 'steps' && summary(segments[0]!.steps)).toBe('Thought for 12s, ran code');
  });
});

describe('diff', () => {
  it('marks changed lines and folds the rest', () => {
    const before = ['a', 'b', 'c', 'd', 'e', 'f'].join('\n');
    const after = ['a', 'b', 'c', 'd', 'E', 'f'].join('\n');
    expect(diff(before, after).map((l) => `${l.kind}${l.text}`)).toEqual(['…', ' c', ' d', '-e', '+E', ' f']);
    expect(diff('', 'new').map((l) => l.kind)).toEqual(['+']);
  });
});

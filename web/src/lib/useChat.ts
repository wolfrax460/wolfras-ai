/** Conversation state and reply generation, including the tool-call loop. */
import { useCallback, useEffect, useRef, useState } from 'react';
import { agentContext, ApiError, complete, completeMessage, streamChat, type Draft } from './api';
import * as db from './db';
import { requestBody, titleFrom, toApiMessages } from './request';
import { gatherTools, taskTool, type Tool } from './tools';
import { leafUnder, pathTo } from './tree';
import type { Attachment, Capabilities, Conversation, Message, Settings } from './types';

const MAX_TOOL_ROUNDS = 20;

export interface Live {
  conversationId: string;
  messages: Message[];
}

export function useChat(settings: Settings, caps: Capabilities | null, onFailure: () => void, agent = false) {
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [current, setCurrent] = useState<Conversation | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [live, setLive] = useState<Live | null>(null);
  const [error, setError] = useState('');
  const abort = useRef<AbortController | null>(null);
  const prefill = useRef<AbortController | null>(null);
  const busy = useRef(false);
  const [startedAt, setStartedAt] = useState(0);
  const currentId = useRef<string | null>(null);

  const refresh = useCallback(async () => setConversations(await db.listConversations()), []);
  useEffect(() => void refresh(), [refresh]);

  const open = useCallback(async (id: string | null) => {
    currentId.current = id;
    setError('');
    const conversation = id ? await db.getConversation(id) : undefined;
    const rows = conversation ? await db.getMessages(conversation.id) : [];
    if (currentId.current !== id) return;
    setCurrent(conversation ?? null);
    setMessages(rows);
  }, []);

  const reload = useCallback(async () => {
    await refresh();
    await open(currentId.current);
  }, [open, refresh]);

  const save = useCallback(
    async (conversation: Conversation, changed: Message[]) => {
      await db.saveConversation(conversation, changed);
      await refresh();
      if (currentId.current === conversation.id) await open(conversation.id);
    },
    [open, refresh],
  );

  /** Writes a reply after `path`, which ends with a user message. */
  const generate = useCallback(
    async (conversation: Conversation, path: Message[]) => {
      const controller = new AbortController();
      abort.current = controller;
      const { signal } = controller;
      const produced: Message[] = [];
      let parent = path.at(-1)!;
      let shown = 0;
      const blank = (role: Message['role']): Message => ({
        id: db.uid(), conversationId: conversation.id, parentId: parent.id, role, content: '',
        createdAt: Math.max(Date.now(), parent.createdAt + 1),
      });
      const publish = () => setLive({ conversationId: conversation.id, messages: produced.map((m) => ({ ...m })) });
      publish();
      const keep = (m: Message) => {
        produced.push(m);
        parent = m;
      };

      try {
        // Voice messages get a transcript when the model can hear.
        const user = path.at(-1)!;
        if (settings.transcribe && caps?.audio) {
          for (const a of user.attachments ?? []) {
            if (a.kind !== 'audio' || a.transcript || !a.data) continue;
            const ask = [{ role: 'user', content: [
              { type: 'input_audio', input_audio: { data: a.data, format: a.format } },
              { type: 'text', text: 'Transcribe this audio exactly. Reply with only the transcript.' },
            ] }];
            a.transcript = (await complete(settings.apiKey, requestBody(ask, { ...settings, thinking: 'off', systemMessage: '' }, caps), signal)).trim();
            await db.putMessage(user);
            if (currentId.current === conversation.id) setMessages((all) => all.map((m) => (m.id === user.id ? { ...user } : m)));
          }
        }

        let tools: Tool[] = [];
        let notice = '';
        if (settings.toolsEnabled && caps?.tools) {
          const gathered = await gatherTools(settings, agent);
          tools = gathered.tools;
          if (gathered.failed.length) notice = `Could not reach MCP server: ${gathered.failed.join(', ')}`;
        }

        let working = settings;
        if (agent && settings.agentTools && tools.length) {
          const context = await agentContext(settings.apiKey).then((r) => r.text, () => '');
          const plan = settings.permissionMode === 'plan' ? 'Plan mode: investigate, then propose a plan. Change nothing until the user switches plan mode off.' : '';
          working = { ...settings, systemMessage: [context, plan, settings.systemMessage].filter(Boolean).join('\n\n') };
          const ask = (messages: object[], definitions: object[], stop: AbortSignal) =>
            completeMessage(settings.apiKey, requestBody(
              [{ role: 'system', content: working.systemMessage }, ...(messages as Record<string, unknown>[])],
              working, caps, { tools: definitions },
            ), stop);
          tools = [...tools, taskTool(ask, tools)];
        }

        for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
          const reply = blank('assistant');
          if (round === 0 && notice) reply.note = notice;
          keep(reply);
          publish();
          const draft: Draft = { content: '', reasoning: '', toolCalls: [], finish: null };
          const began = Date.now();
          const sync = () => {
            if (draft.reasoning && !reply.thoughtMs && (draft.content || draft.toolCalls.length)) reply.thoughtMs = Date.now() - began;
            reply.content = draft.content;
            reply.reasoning = draft.reasoning || undefined;
            reply.toolCalls = draft.toolCalls.length ? draft.toolCalls.filter(Boolean) : undefined;
            reply.timings = draft.timings;
          };
          const body = requestBody(
            toApiMessages([...path, ...produced.slice(0, -1)], working, caps),
            working,
            caps,
            tools.length ? { tools: tools.map((t) => t.definition) } : {},
          );
          try {
            await streamChat(settings.apiKey, body, signal, draft, () => {
              sync();
              if (Date.now() - shown > 60) {
                shown = Date.now();
                publish();
              }
            });
          } finally {
            sync();
            // Stopped, or the reply was thoughts only.
            if (draft.reasoning) reply.thoughtMs ??= Date.now() - began;
          }
          publish();
          if (draft.finish === 'length') reply.note = 'Stopped at the token limit.';
          if (!reply.toolCalls?.length) break;

          for (const call of reply.toolCalls) {
            signal.throwIfAborted();
            const result = blank('tool');
            result.toolCallId = call.id;
            result.toolName = call.function.name;
            const tool = tools.find((t) => t.definition.function.name === call.function.name);
            try {
              if (!tool) throw new Error('Unknown tool');
              result.content = await tool.run(JSON.parse(call.function.arguments || '{}'), signal);
            } catch (e) {
              result.content = `Error: ${(e as Error).message}`;
            }
            keep(result);
            publish();
          }
          if (round === MAX_TOOL_ROUNDS - 1) reply.note = 'Stopped after too many tool calls.';
        }
      } catch (e) {
        const last = produced.at(-1);
        if (signal.aborted) {
          if (last?.role === 'assistant') last.note = 'Stopped.';
        } else {
          const message = (e as Error).message;
          if (last?.role === 'assistant') last.note = message;
          else setError(message);
          if (e instanceof ApiError && (e.status === 0 || e.status >= 500 || e.status === 401)) onFailure();
        }
      }

      const fresh = (await db.getConversation(conversation.id)) ?? null;
      // The chat may have been deleted while the reply was being written.
      if (fresh) {
        const updated = { ...fresh, leafId: produced.at(-1)?.id ?? path.at(-1)!.id, updatedAt: Date.now() };
        await save(updated, produced);
      }
      setLive(null);
      abort.current = null;
      busy.current = false;
      if (!fresh || signal.aborted) return;

      const answer = produced.at(-1)?.content;
      if (settings.titleMode === 'llm' && path.length === 1 && answer) {
        const ask = [{ role: 'user', content: `Write a title of at most six words for this conversation. Reply with only the title.\n\nUser: ${path[0]!.content.slice(0, 1000)}\nAssistant: ${answer.slice(0, 1000)}` }];
        try {
          const title = titleFrom(await complete(settings.apiKey, requestBody(ask, { ...settings, thinking: 'off', systemMessage: '' }, caps, { max_tokens: 30 })));
          const latest = await db.getConversation(conversation.id);
          if (latest && title !== 'New chat') await save({ ...latest, title: title.replace(/^["']|["'.]$/g, '') }, []);
        } catch {
          // The first-line title stays.
        }
      }
      if (settings.prefillCache && !busy.current) {
        const next = (prefill.current = new AbortController());
        const history = toApiMessages([...path, ...produced], settings, caps);
        // A trailing user turn avoids "assistant prefill" errors; 0 tokens only fills the cache.
        void complete(settings.apiKey, requestBody([...history, { role: 'user', content: ' ' }], settings, caps, { max_tokens: 0 }), next.signal).catch(() => {});
      }
    },
    [agent, caps, onFailure, save, settings],
  );

  const start = useCallback(() => {
    if (busy.current) return false;
    busy.current = true;
    prefill.current?.abort();
    setStartedAt(Date.now());
    setError('');
    return true;
  }, []);

  const send = useCallback(
    /** `target` is for queued messages: a conversation id, or null for a new one. */
    async (text: string, attachments: Attachment[], target?: string | null) => {
      if (!start()) return false;
      const now = Date.now();
      const elsewhere = target !== undefined && target !== (current?.id ?? null);
      const chosen = elsewhere ? (target ? await db.getConversation(target) : undefined) : (current ?? undefined);
      const rows = !elsewhere ? messages : chosen ? await db.getMessages(chosen.id) : [];
      const conversation = chosen ?? {
        id: db.uid(),
        title: titleFrom(text || attachments[0]?.name || ''),
        createdAt: now,
        updatedAt: now,
        leafId: null,
      };
      const path = pathTo(rows, conversation.leafId);
      const user: Message = {
        id: db.uid(), conversationId: conversation.id, parentId: path.at(-1)?.id ?? null,
        role: 'user', content: text, attachments: attachments.length ? attachments : undefined, createdAt: now,
      };
      if (!elsewhere) currentId.current = conversation.id;
      const updated = { ...conversation, leafId: user.id, updatedAt: now };
      await save(updated, [user]);
      void generate(updated, [...path, user]);
      return true;
    },
    [current, generate, messages, save, start],
  );

  /** Answers the same user message again, as a new branch. */
  const regenerate = useCallback(
    async (messageId: string) => {
      if (!current) return;
      const path = pathTo(messages, messageId);
      while (path.length && path.at(-1)!.role !== 'user') path.pop();
      if (!path.length || !start()) return;
      const updated = { ...current, leafId: path.at(-1)!.id };
      await save(updated, []);
      void generate(updated, path);
    },
    [current, generate, messages, save, start],
  );

  const edit = useCallback(
    async (message: Message, content: string) => {
      if (!current || !start()) return;
      const user: Message = { ...message, id: db.uid(), content, createdAt: Date.now() };
      const path = [...pathTo(messages, message.parentId), user];
      const updated = { ...current, leafId: user.id };
      await save(updated, [user]);
      void generate(updated, path);
    },
    [current, generate, messages, save, start],
  );

  const showBranch = useCallback(
    async (messageId: string) => {
      if (current && !busy.current) await save({ ...current, leafId: leafUnder(messages, messageId) }, []);
    },
    [current, messages, save],
  );

  const rename = useCallback(
    async (id: string, title: string) => {
      const c = await db.getConversation(id);
      if (c && title.trim()) await save({ ...c, title: title.trim().slice(0, 200) }, []);
    },
    [save],
  );

  const remove = useCallback(
    async (id: string) => {
      if (live?.conversationId === id) abort.current?.abort();
      await db.deleteConversation(id);
      await refresh();
      if (currentId.current === id) await open(null);
    },
    [live, open, refresh],
  );

  const path = pathTo(messages, current?.leafId ?? null);
  const visible = live && live.conversationId === current?.id ? [...path, ...live.messages] : path;

  return {
    conversations, current, messages, visible, error, startedAt, generating: !!live,
    liveId: live?.conversationId ?? null,
    liveMessages: live?.messages ?? [],
    generatingHere: !!live && live.conversationId === current?.id,
    open, reload, send, regenerate, edit, showBranch, rename, remove,
    stop: () => abort.current?.abort(),
    dismissError: () => setError(''),
  };
}

export type Chat = ReturnType<typeof useChat>;

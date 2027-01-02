/** Conversation state and reply generation, including the tool-call loop. */
import { useCallback, useEffect, useRef, useState } from 'react';
import { agentContext, ApiError, createChatFolder, saveTranscript, complete, completeMessage, streamChat, type Draft } from './api';
import * as db from './db';
import { requestBody, titleFrom, toApiMessages } from './request';
import { gatherTools, taskTool, type Tool } from './tools';
import { leafUnder, pathTo } from './tree';
import type { Attachment, Capabilities, Conversation, Message, Settings } from './types';

const BYPASS =
  'Bypass mode: the user has approved every action in advance, so do not ask for permission. You may use sudo or root:true. In the Linux sandbox, Windows drives can be reached with: sudo mount -t drvfs C: /mnt/c';

export interface Live {
  messages: Message[];
  startedAt: number;
}

/** Each chat answers on its own, so a new one can be started while others are still working. */
export function useChat(
  base: Settings,
  capsFor: (model: string) => Capabilities | null,
  onFailure: () => void,
  agent = false,
  newFolder?: string,
) {
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [current, setCurrent] = useState<Conversation | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [lives, setLives] = useState<Record<string, Live>>({});
  const [error, setError] = useState('');
  const aborts = useRef(new Map<string, AbortController>());
  const prefill = useRef<AbortController | null>(null);
  const creating = useRef(false);
  const currentId = useRef<string | null>(null);
  /** Messages for a reply that is still being written; it takes them at its next step. */
  const steering = useRef(new Map<string, { text: string; attachments: Attachment[] }[]>());
  const [steers, setSteers] = useState<Record<string, number>>({});
  /** Replies that are finishing and can take nothing more. */
  const closing = useRef(new Set<string>());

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
    async (conversation: Conversation, path: Message[], controller: AbortController) => {
      const { signal } = controller;
      // The chat keeps its own model, whatever another chat is using.
      const settings = { ...base, externalModel: conversation.model ?? base.externalModel };
      const caps = capsFor(settings.externalModel);
      const startedAt = Date.now();
      const produced: Message[] = [];
      let parent = path.at(-1)!;
      let shown = 0;
      const blank = (role: Message['role']): Message => ({
        id: db.uid(), conversationId: conversation.id, parentId: parent.id, role, content: '',
        createdAt: Math.max(Date.now(), parent.createdAt + 1),
      });
      const publish = () => setLives((all) => ({ ...all, [conversation.id]: { startedAt, messages: produced.map((m) => ({ ...m })) } }));
      publish();
      const keep = (m: Message) => {
        produced.push(m);
        parent = m;
      };

      const takeSteering = () => {
        const waiting = steering.current.get(conversation.id) ?? [];
        steering.current.delete(conversation.id);
        setSteers(({ [conversation.id]: _taken, ...rest }) => rest);
        for (const { text, attachments } of waiting)
          keep({ ...blank('user'), content: text, attachments: attachments.length ? attachments : undefined });
        return waiting.length > 0;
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
          const gathered = await gatherTools(settings, agent, conversation.folder, { id: conversation.id, title: conversation.title });
          tools = gathered.tools;
          if (gathered.failed.length) notice = `FAILED: loading tools. Raw error: ${gathered.failed.join('; ')}. This reply is written without them. Check the address and that the server is running.`;
        }

        let working = settings;
        if (agent && settings.agentTools && tools.length) {
          const context = await agentContext(settings.apiKey, conversation.folder).then((r) => r.text, (e: Error) => `FAILED: opening this chat's folder. Raw error: ${e.message}. Tell the user; file and shell tools will fail until they pick another folder.`);
          const plan = settings.permissionMode === 'plan' ? 'Plan mode: investigate, then propose a plan. Change nothing until the user switches plan mode off.' : '';
          const bypass = settings.permissionMode === 'bypass' ? BYPASS : '';
          working = { ...settings, systemMessage: [context, plan, bypass, settings.systemMessage].filter(Boolean).join('\n\n') };
          const ask = (messages: object[], definitions: object[], stop: AbortSignal) =>
            completeMessage(settings.apiKey, requestBody(
              [{ role: 'system', content: working.systemMessage }, ...(messages as Record<string, unknown>[])],
              working, caps, { tools: definitions },
            ), stop);
          tools = [...tools, taskTool(ask, tools)];
        }

        // No limit on tool calls: it goes on until the model answers or the user presses Stop.
        for (let round = 0; ; round++) {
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
          if (!reply.toolCalls?.length) {
            if (takeSteering()) continue;
            break;
          }

          for (const call of reply.toolCalls) {
            signal.throwIfAborted();
            const result = blank('tool');
            result.toolCallId = call.id;
            result.toolName = call.function.name;
            const tool = tools.find((t) => t.definition.function.name === call.function.name);
            try {
              if (!tool) throw new Error('Unknown tool');
              result.content = await tool.run(JSON.parse(call.function.arguments || '{}'), signal, (out) => {
                if (out.image) result.images = [out.image];
                if (out.media) result.media = out.media;
              });
            } catch (e) {
              result.content = `Error: ${(e as Error).message}`;
            }
            keep(result);
            publish();
          }
          // After every tool result, before the model is asked again.
          if (takeSteering()) publish();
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

      // Stopped or failed first: keep what was typed, and say it was not answered.
      if (takeSteering()) keep({ ...blank('assistant'), note: 'Stopped before this message was answered.' });
      closing.current.add(conversation.id);
      const fresh = (await db.getConversation(conversation.id)) ?? null;
      // The chat may have been deleted while the reply was being written.
      if (fresh) {
        const updated = { ...fresh, leafId: produced.at(-1)?.id ?? path.at(-1)!.id, updatedAt: Date.now() };
        await save(updated, produced);
        if (agent) {
          // A copy stays with the work, when the chat has a folder of the user's own.
          const markdown = [...path, ...produced]
            .filter((m) => m.role !== 'tool' && m.content)
            .map((m) => `## ${m.role === 'user' ? 'You' : 'Wolfras AI'}\n\n${m.content}`)
            .join('\n\n');
          void saveTranscript(settings.apiKey, { folder: updated.folder, id: updated.id, title: updated.title, markdown: `# ${updated.title}\n\n${markdown}\n` }).catch(() => {});
        }
      }
      setLives(({ [conversation.id]: _done, ...rest }) => rest);
      aborts.current.delete(conversation.id);
      closing.current.delete(conversation.id);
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
      if (settings.prefillCache && !aborts.current.size) {
        const next = (prefill.current = new AbortController());
        const history = toApiMessages([...path, ...produced], settings, caps);
        // A trailing user turn avoids "assistant prefill" errors; 0 tokens only fills the cache.
        void complete(settings.apiKey, requestBody([...history, { role: 'user', content: ' ' }], settings, caps, { max_tokens: 0 }), next.signal).catch(() => {});
      }
    },
    [agent, base, capsFor, onFailure, save],
  );

  /** Null when that chat is already answering. */
  const start = useCallback((id: string) => {
    if (aborts.current.has(id)) return null;
    const controller = new AbortController();
    aborts.current.set(id, controller);
    prefill.current?.abort();
    setError('');
    return controller;
  }, []);

  const send = useCallback(
    /** `target` is for queued messages: a conversation id, or null for a new one. */
    async (text: string, attachments: Attachment[], target?: string | null) => {
      const now = Date.now();
      const elsewhere = target !== undefined && target !== (current?.id ?? null);
      let conversation = elsewhere ? (target ? await db.getConversation(target) : undefined) : (current ?? undefined);
      const rows = !elsewhere ? messages : conversation ? await db.getMessages(conversation.id) : [];
      if (!conversation) {
        if (creating.current) return false;
        creating.current = true;
        const id = db.uid();
        const title = titleFrom(text || attachments[0]?.name || '');
        let folder = newFolder;
        // Every new chat gets a workspace of its own, unless one was picked for it.
        if (folder === undefined && agent && base.agentTools) {
          folder = await createChatFolder(base.apiKey, id, title).then((r) => r.folder, (e: Error) => {
            setError(`FAILED: creating a workspace for this chat. Raw error: ${e.message}. The chat uses the shared workspace instead.`);
            return undefined;
          });
        }
        conversation = { id, title, createdAt: now, updatedAt: now, leafId: null, folder, model: base.externalModel };
        creating.current = false;
      } else if (!elsewhere) conversation = { ...conversation, model: base.externalModel };
      // A chat that opened with only a greeting is named from its first real request.
      const greeting = /^(hi|hello|hey)( (there|claude|bro))?[\s!.?]*$/i;
      if (greeting.test(conversation.title) && text.trim() && !greeting.test(text.trim())) conversation = { ...conversation, title: titleFrom(text) };
      const controller = start(conversation.id);
      if (!controller) return false;
      const path = pathTo(rows, conversation.leafId);
      const user: Message = {
        id: db.uid(), conversationId: conversation.id, parentId: path.at(-1)?.id ?? null,
        role: 'user', content: text, attachments: attachments.length ? attachments : undefined, createdAt: now,
      };
      if (!elsewhere) currentId.current = conversation.id;
      const updated = { ...conversation, leafId: user.id, updatedAt: now };
      await save(updated, [user]);
      void generate(updated, [...path, user], controller);
      return true;
    },
    [agent, base, current, generate, messages, newFolder, save, start],
  );

  /** Sends into the reply being written, without stopping it. False when nothing is being written. */
  const steer = useCallback((text: string, attachments: Attachment[], chat?: string) => {
    const id = chat ?? currentId.current;
    if (!id || !aborts.current.has(id) || closing.current.has(id)) return false;
    const list = [...(steering.current.get(id) ?? []), { text, attachments }];
    steering.current.set(id, list);
    setSteers((all) => ({ ...all, [id]: list.length }));
    return true;
  }, []);

  /** Answers the same user message again, as a new branch. */
  const regenerate = useCallback(
    async (messageId: string) => {
      if (!current) return;
      const path = pathTo(messages, messageId);
      while (path.length && path.at(-1)!.role !== 'user') path.pop();
      const controller = path.length ? start(current.id) : null;
      if (!controller) return;
      const updated = { ...current, leafId: path.at(-1)!.id, model: base.externalModel };
      await save(updated, []);
      void generate(updated, path, controller);
    },
    [base, current, generate, messages, save, start],
  );

  const edit = useCallback(
    async (message: Message, content: string) => {
      const controller = current && start(current.id);
      if (!current || !controller) return;
      const user: Message = { ...message, id: db.uid(), content, createdAt: Date.now() };
      const path = [...pathTo(messages, message.parentId), user];
      const updated = { ...current, leafId: user.id, model: base.externalModel };
      await save(updated, [user]);
      void generate(updated, path, controller);
    },
    [base, current, generate, messages, save, start],
  );

  const showBranch = useCallback(
    async (messageId: string) => {
      if (current && !aborts.current.has(current.id)) await save({ ...current, leafId: leafUnder(messages, messageId) }, []);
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

  const setFolder = useCallback(
    async (folder: string) => {
      const c = currentId.current ? await db.getConversation(currentId.current) : undefined;
      if (c) await save({ ...c, folder }, []);
    },
    [save],
  );

  const setModel = useCallback(
    async (model: string) => {
      const c = currentId.current ? await db.getConversation(currentId.current) : undefined;
      if (c) await save({ ...c, model }, []);
    },
    [save],
  );

  const remove = useCallback(
    async (id: string) => {
      aborts.current.get(id)?.abort();
      await db.deleteConversation(id);
      await refresh();
      if (currentId.current === id) await open(null);
    },
    [open, refresh],
  );

  const path = pathTo(messages, current?.leafId ?? null);
  const live = current ? lives[current.id] : undefined;
  const visible = live ? [...path, ...live.messages] : path;

  return {
    conversations, current, messages, visible, error,
    startedAt: live?.startedAt ?? 0,
    generating: !!live,
    generatingHere: !!live,
    running: Object.entries(lives).map(([id, l]) => ({ id, messages: l.messages })),
    isRunning: (id: string) => aborts.current.has(id),
    steering: current ? (steers[current.id] ?? 0) : 0,
    open, reload, send, steer, regenerate, edit, showBranch, rename, remove, setFolder, setModel,
    stop: () => current && aborts.current.get(current.id)?.abort(),
    stopAll: () => aborts.current.forEach((c) => c.abort()),
    stopChat: (id: string) => aborts.current.get(id)?.abort(),
    dismissError: () => setError(''),
  };
}

export type Chat = ReturnType<typeof useChat>;

/** Wording for the status line that shows what a reply is doing. */
import type { Message } from './types';

export type Step =
  | { kind: 'thought'; id: string; text: string; ms?: number }
  | { kind: 'tool'; id: string; name: string; args: string; result?: string; diff?: { before: string; after: string } };

export type Segment = { kind: 'steps'; id: string; steps: Step[] } | { kind: 'text'; id: string; text: string } | { kind: 'note'; id: string; text: string };

const TOOLS: Record<string, { now: string; done: string }> = {
  current_time: { now: 'Checking the time', done: 'checked the time' },
  run_javascript: { now: 'Running code', done: 'ran code' },
  web_search: { now: 'Searching the web', done: 'searched the web' },
  fetch_page: { now: 'Reading a page', done: 'read a page' },
  http_request: { now: 'Sending a request', done: 'sent a request' },
  browser_open: { now: 'Opening a page', done: 'browsed the web' },
  browser_read: { now: 'Reading the page', done: 'browsed the web' },
  browser_click: { now: 'Clicking', done: 'clicked on a page' },
  browser_type: { now: 'Typing', done: 'typed on a page' },
  browser_key: { now: 'Pressing keys', done: 'typed on a page' },
  browser_scroll: { now: 'Scrolling', done: 'browsed the web' },
  browser_wait: { now: 'Waiting for the page', done: 'browsed the web' },
  browser_screenshot: { now: 'Looking at the page', done: 'browsed the web' },
  browser_upload: { now: 'Uploading a file', done: 'uploaded a file' },
  list_files: { now: 'Looking at files', done: 'looked at files' },
  search_files: { now: 'Searching files', done: 'searched files' },
  read_file: { now: 'Reading a file', done: 'read a file' },
  write_file: { now: 'Writing a file', done: 'wrote a file' },
  edit_file: { now: 'Editing a file', done: 'edited a file' },
  run_code: { now: 'Running code', done: 'ran code' },
  run_command: { now: 'Running a command', done: 'ran commands' },
  command_output: { now: 'Checking a command', done: 'checked a command' },
  stop_command: { now: 'Stopping a command', done: 'stopped a command' },
  remember: { now: 'Saving a note', done: 'saved a note' },
  todo_write: { now: 'Updating the task list', done: 'updated tasks' },
  task: { now: 'Working with a helper', done: 'used a helper' },
  search_chats: { now: 'Searching your chats', done: 'searched your chats' },
};

/** Splits a reply into answer text and the runs of work between it. */
export function segmentsOf(replies: Message[]): Segment[] {
  const results = new Map(replies.filter((r) => r.role === 'tool').map((r) => [r.toolCallId, r.content]));
  const out: Segment[] = [];
  const add = (step: Step) => {
    const last = out.at(-1);
    if (last?.kind === 'steps') last.steps.push(step);
    else out.push({ kind: 'steps', id: step.id, steps: [step] });
  };
  for (const m of replies) {
    if (m.role !== 'assistant') continue;
    if (m.reasoning) add({ kind: 'thought', id: `${m.id}-thought`, text: m.reasoning, ms: m.thoughtMs });
    if (m.content) out.push({ kind: 'text', id: m.id, text: m.content });
    for (const call of m.toolCalls ?? []) {
      add({ kind: 'tool', id: `${m.id}-${call.id}`, name: call.function.name, args: call.function.arguments, result: results.get(call.id) });
    }
    if (m.note) out.push({ kind: 'note', id: `${m.id}-note`, text: m.note });
  }
  return out;
}

export function liveLabel(replies: Message[]): string {
  const last = replies.filter((r) => r.role === 'assistant').at(-1);
  if (!last) return 'Processing your message';
  const results = new Set(replies.map((r) => r.toolCallId));
  const running = last.toolCalls?.find((c) => !results.has(c.id));
  if (running) return TOOLS[running.function.name]?.now ?? `Using ${running.function.name}`;
  // Tools have answered and the model has not replied to them yet.
  if (last.toolCalls?.length) return 'Reading the result';
  if (last.content) return 'Writing the answer';
  return last.reasoning ? 'Thinking' : 'Processing your message';
}

export const duration = (ms: number) => {
  const s = Math.max(1, Math.round(ms / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
};

export function summary(steps: Step[]): string {
  const parts: string[] = [];
  const thoughts = steps.filter((s) => s.kind === 'thought');
  if (thoughts.length) {
    const ms = thoughts.reduce((sum, s) => sum + (s.ms ?? 0), 0);
    parts.push(ms ? `thought for ${duration(ms)}` : 'thought about it');
  }
  const tools = steps.filter((s) => s.kind === 'tool');
  for (const tool of tools) {
    const text = tool.result === undefined ? `did not finish ${tool.name}` : (TOOLS[tool.name]?.done ?? `used ${tool.name}`);
    if (!parts.includes(text)) parts.push(text);
  }
  const line = parts.join(', ');
  return line.charAt(0).toUpperCase() + line.slice(1);
}

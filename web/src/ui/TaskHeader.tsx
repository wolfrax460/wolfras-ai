/** The step list the model keeps with todo_write, above the chat. */
import { Check, ChevronRight, Undo2 } from 'lucide-react';
import { useState } from 'react';

export interface Todo {
  task: string;
  done: boolean;
}

/** The newest step list among a chat's tool calls. */
export function todosOf(args: string | undefined): Todo[] {
  try {
    const given = (JSON.parse(args || '{}') as { todos?: unknown }).todos;
    return Array.isArray(given) ? given.map((t: { task?: unknown; done?: unknown }) => ({ task: String(t.task), done: !!t.done })) : [];
  } catch {
    return [];
  }
}

export function TaskHeader(props: { todos: Todo[]; running: boolean; canUndo: boolean; onUndo: () => void }) {
  const [open, setOpen] = useState(true);
  const { todos } = props;
  const next = todos.findIndex((t) => !t.done);
  if (!todos.length && !props.canUndo) return null;
  const title = !todos.length ? 'Files changed since Wolfras started' : next < 0 ? `All ${todos.length} steps done` : `Step ${next + 1} of ${todos.length}: ${todos[next]!.task}`;
  return (
    <div className="task-header">
      <div className="task-title">
        <button aria-expanded={open} disabled={!todos.length} onClick={() => setOpen(!open)}>
          {todos.length > 0 && <ChevronRight size={16} className={open ? 'turned' : ''} />}
          <strong>{title}</strong>
        </button>
        {props.canUndo && <button className="button" disabled={props.running} onClick={props.onUndo}><Undo2 size={15} /> Undo changes</button>}
      </div>
      {todos.length > 0 && <span className="bar"><span style={{ width: `${(todos.filter((t) => t.done).length / todos.length) * 100}%` }} /></span>}
      {open && todos.length > 0 && (
        <ol className="steps">
          {todos.map((t, i) => {
            const state = t.done ? 'done' : i === next && props.running ? 'running' : 'next';
            return (
              <li key={i} className={state}>
                <span className="state">{state === 'done' ? <><Check size={13} /> Done</> : state === 'running' ? 'Running' : 'Next'}</span>
                <span>{t.task}</span>
                {state === 'running' && <span className="count">{i + 1} / {todos.length}</span>}
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}

/** Phone remote control: shows the owner's phone what the app is doing and carries out what it asks. */
import { useEffect, useRef } from 'react';
import { remoteCommands, remoteResult, remoteState, type RemoteCommand } from './api';

export function useRemote(on: boolean, apiKey: string, snapshot: () => object, run: (command: RemoteCommand) => Promise<string>) {
  // Read when needed, so nothing is rebuilt on every render while a reply streams.
  const latest = useRef({ snapshot, run });
  latest.current = { snapshot, run };

  useEffect(() => {
    if (!on) return;
    let sent = '';
    let at = 0;
    let busy = false;
    const timer = setInterval(() => {
      if (busy) return;
      const state = latest.current.snapshot();
      const text = JSON.stringify(state);
      // Now and then even if unchanged, for a server that was restarted.
      if (text === sent && Date.now() - at < 15_000) return;
      busy = true;
      void remoteState(apiKey, state)
        .then((r) => r.sent && ((sent = text), (at = Date.now())), () => {})
        .finally(() => (busy = false));
    }, 700);
    return () => clearInterval(timer);
  }, [on, apiKey]);

  useEffect(() => {
    if (!on) return;
    const stop = new AbortController();
    void (async () => {
      while (!stop.signal.aborted) {
        try {
          const { commands } = await remoteCommands(apiKey, stop.signal);
          for (const { id, command } of commands) {
            await latest.current.run(command).then(
              (text) => remoteResult(apiKey, id, true, text),
              (error: Error) => remoteResult(apiKey, id, false, error.message),
            );
          }
        } catch {
          if (!stop.signal.aborted) await new Promise((r) => setTimeout(r, 3000));
        }
      }
    })();
    return () => stop.abort();
  }, [on, apiKey]);
}

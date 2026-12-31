/** The line at the bottom: the computer's memory, the working folder and how many replies are running. */
import { useEffect, useState } from 'react';
import { computerMemory } from '../lib/api';

const gb = (bytes: number) => (bytes / 1024 ** 3).toFixed(1);

export function StatusBar({ apiKey, admin, folder, running, remote }: { remote?: boolean; apiKey: string; admin: boolean; folder: string; running: number }) {
  const [memory, setMemory] = useState<{ used: number; total: number } | null>(null);
  useEffect(() => {
    if (!admin) return;
    const read = () => void computerMemory(apiKey).then(setMemory, () => setMemory(null));
    read();
    const timer = setInterval(read, 5000);
    return () => clearInterval(timer);
  }, [apiKey, admin]);

  return (
    <footer className="status-bar">
      {memory && <span>Memory used: {gb(memory.used)} of {gb(memory.total)} GB</span>}
      {folder && <span title={folder}>Folder: {folder}</span>}
      <span>{running === 1 ? '1 running task' : `${running} running tasks`}</span>
      {remote && <span className="remote-on">Phone control is on</span>}
    </footer>
  );
}

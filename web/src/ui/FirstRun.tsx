/** Asked once on each computer: where the AI should keep its work. */
import { Folder } from 'lucide-react';
import { useState } from 'react';
import { setAgentFolder } from '../lib/api';

export function FirstRun({ apiKey, onDone }: { apiKey: string; onDone: (folder: string) => void }) {
  const [path, setPath] = useState('');
  const [error, setError] = useState('');
  const save = (folder: string) =>
    void setAgentFolder(apiKey, folder).then((r) => onDone(r.folder), (e: Error) => setError(e.message));
  return (
    <div className="backdrop">
      <div className="first-run" role="dialog" aria-label="Choose a workspace">
        <img className="wordmark" src="/wolfras-ai-logo.png" alt="Wolfras AI" width={140} />
        <h2>Where should Wolfras AI work on this computer?</h2>
        <p className="help">Files it creates, and a copy of each chat, are kept there. A folder on an SSD is fastest. You can change it for any chat.</p>
        {window.wolfrasDesktop ? (
          <button className="allow" onClick={() => void window.wolfrasDesktop!.pickFolder().then((f) => f !== null && save(f))}>
            <Folder size={15} /> Choose a folder…
          </button>
        ) : (
          <form onSubmit={(e) => (e.preventDefault(), save(path))}>
            <input aria-label="Workspace path" placeholder="D:\Wolfras work" value={path} onChange={(e) => setPath(e.target.value)} />
            <button className="allow" disabled={!path.trim()}>Use this folder</button>
          </form>
        )}
        {error && <p className="term-code" role="alert">{error}</p>}
        <button className="button" onClick={() => save('')}>Use the built-in workspace</button>
      </div>
    </div>
  );
}

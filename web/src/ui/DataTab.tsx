import { Upload } from 'lucide-react';
import { useRef, useState } from 'react';
import { download, exportableSettings, exportArchive, importFiles } from '../lib/data';
import { deleteEverything } from '../lib/db';
import { Row } from './common';
import type { SettingsProps } from './Settings';

export function DataTab({ settings, update, onDataChanged }: SettingsProps) {
  const [status, setStatus] = useState('');
  const [over, setOver] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  const take = async (files: File[]) => {
    setStatus('Importing...');
    try {
      const result = await importFiles(files, settings);
      if (result.settings) update(result.settings);
      await onDataChanged();
      setStatus(`Imported ${result.conversations} conversation(s)${result.settings ? ' and settings' : ''}.`);
    } catch (e) {
      await onDataChanged();
      setStatus(`Import failed: ${(e as Error).message}`);
    }
  };
  const day = () => new Date().toISOString().slice(0, 10);

  return (
    <>
      <h3>Import</h3>
      <div
        className={`drop ${over ? 'over' : ''}`} role="button" tabIndex={0}
        onClick={() => input.current?.click()}
        onKeyDown={(e) => e.key === 'Enter' && input.current?.click()}
        onDragOver={(e) => { e.preventDefault(); setOver(true); }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          void take([...e.dataTransfer.files]);
        }}
      >
        <Upload size={20} />
        <span>Drop .jsonl, .zip, settings .json or a full backup here, or click to choose</span>
        <input ref={input} type="file" hidden multiple accept=".jsonl,.zip,.json" data-testid="import-input" onChange={(e) => { void take([...(e.target.files ?? [])]); e.target.value = ''; }} />
      </div>
      {status && <p className="help" role="status">{status}</p>}
      <h3>Export</h3>
      <Row title="Conversations" help="A .zip with one .jsonl file per conversation.">
        <button className="button" onClick={async () => download(`wolfras-chats-${day()}.zip`, await exportArchive(null), 'application/zip')}>Export</button>
      </Row>
      <Row title="Settings" help="A .json file. Your API key and MCP tokens are left out.">
        <button className="button" onClick={() => download('wolfras-settings.json', JSON.stringify(exportableSettings(settings), null, 2), 'application/json')}>Export</button>
      </Row>
      <Row title="Everything" help="A full backup: conversations and settings.">
        <button className="button" onClick={async () => download(`wolfras-backup-${day()}.zip`, await exportArchive(settings), 'application/zip')}>Export</button>
      </Row>
      <h3>Delete</h3>
      <Row title="Delete all data" help="Removes every conversation and setting from this browser.">
        <button
          className="button danger"
          onClick={async () => {
            if (!confirm('Delete all conversations and settings in this browser? This cannot be undone.')) return;
            await deleteEverything();
            location.reload();
          }}
        >
          Delete all
        </button>
      </Row>
    </>
  );
}

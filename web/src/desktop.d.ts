/** Present only inside the desktop app (desktop/preload.js). */
interface Window {
  wolfrasDesktop?: {
    pickFolder: () => Promise<string | null>;
    chooseFolder: () => Promise<string | null>;
    voiceModels: () => Promise<{ names: string[]; current: string } | null>;
    setVoiceModel: (name: string) => Promise<boolean>;
    confirm: (message: string) => boolean;
    alert: (message: string) => void;
    keepAwake: (on: boolean) => Promise<void>;
    openIn: (app: 'explorer' | 'vscode' | 'powershell', folder: string) => Promise<void>;
    terminal: {
      shells: () => Promise<{ id: string; label: string }[]>;
      open: (id: string, folder: string, cols: number, rows: number) => Promise<{ key?: number; error?: string }>;
      write: (key: number, data: string) => void;
      resize: (key: number, cols: number, rows: number) => void;
      kill: (key: number) => void;
      onData: (listener: (key: number, data: string) => void) => void;
      onExit: (listener: (key: number, code: number) => void) => void;
    };
  };
}

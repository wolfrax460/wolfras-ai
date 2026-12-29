/** Present only inside the desktop app (desktop/preload.js). */
interface Window {
  wolfrasDesktop?: {
    pickFolder: () => Promise<string | null>;
    confirm: (message: string) => boolean;
    alert: (message: string) => void;
    openIn: (app: 'explorer' | 'vscode' | 'powershell', folder: string) => Promise<void>;
  };
}

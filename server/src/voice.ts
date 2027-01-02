/**
 * Voice typing: speech-to-text for the message box. Like llama-server, the engine is a binary the
 * owner supplies (a whisper.cpp build, `whisper-server`) and the desktop app spawns; this just talks
 * to it over HTTP. With no engine configured, voice typing honestly stays off rather than pretend.
 */
import type { Config } from './config.js';

export class Voice {
  constructor(private readonly config: Config) {}

  /** A whisper-server address was found and set; says nothing about whether it's actually running. */
  get configured(): boolean {
    return !!this.config.whisperUrl;
  }

  async healthy(): Promise<boolean> {
    if (!this.config.whisperUrl) return false;
    try {
      // whisper.cpp's server example has no dedicated health route; any response at all means it's up.
      await fetch(this.config.whisperUrl, { signal: AbortSignal.timeout(3000) });
      return true;
    } catch {
      return false;
    }
  }

  /** Sends a short recording to the engine and returns what was said. */
  async transcribe(audio: Buffer, mimeType: string): Promise<string> {
    if (!this.config.whisperUrl) throw new Error('No speech-to-text engine is set up on this computer.');
    if (!audio.length) return '';
    const form = new FormData();
    form.append('file', new Blob([Uint8Array.from(audio)], { type: mimeType || 'audio/webm' }), 'speech.webm');
    form.append('response_format', 'json');
    let res: Response;
    try {
      res = await fetch(`${this.config.whisperUrl}/inference`, { method: 'POST', body: form, signal: AbortSignal.timeout(60_000) });
    } catch {
      return Promise.reject(new Error('Could not reach the speech-to-text engine.'));
    }
    if (!res.ok) throw new Error(`The speech-to-text engine answered ${res.status}.`);
    const data = (await res.json().catch(() => null)) as { text?: string } | null;
    return (data?.text ?? '').trim();
  }
}

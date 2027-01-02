import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { Voice } from '../src/voice.js';
import { startFakeWhisper } from './fake-whisper.js';

describe('voice typing', () => {
  it('stays off with no engine configured, rather than pretend one exists', async () => {
    const voice = new Voice(loadConfig({ WHISPER_URL: '' }));
    expect(voice.configured).toBe(false);
    expect(await voice.healthy()).toBe(false);
    await expect(voice.transcribe(Buffer.from('x'), 'audio/wav')).rejects.toThrow('No speech-to-text engine is set up');
  });

  it('sends the recording to the engine and returns what it heard', async () => {
    const fake = await startFakeWhisper({ said: 'hello Wolfras' });
    const voice = new Voice(loadConfig({ WHISPER_URL: fake.url }));
    expect(voice.configured).toBe(true);
    expect(await voice.healthy()).toBe(true);
    const audio = Buffer.from('RIFF....WAVEfmt ', 'utf8');
    const text = await voice.transcribe(audio, 'audio/wav');
    expect(text).toBe('hello Wolfras');
    expect(fake.requests).toHaveLength(2); // the healthy() probe, then the real transcribe
    expect(fake.requests.at(-1)!.bytes).toBeGreaterThan(0);
    fake.server.close();
  });

  it('reports a bad answer from the engine honestly', async () => {
    const fake = await startFakeWhisper({ status: 500 });
    const voice = new Voice(loadConfig({ WHISPER_URL: fake.url }));
    await expect(voice.transcribe(Buffer.from('x'), 'audio/wav')).rejects.toThrow('answered 500');
    fake.server.close();
  });

  it('strips a trailing slash from the configured address', () => {
    expect(loadConfig({ WHISPER_URL: 'http://127.0.0.1:9/' }).whisperUrl).toBe('http://127.0.0.1:9');
  });
});

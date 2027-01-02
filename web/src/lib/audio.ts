/** Microphone recording and conversion to the 16 kHz mono WAV that llama-server can read. */

export const SAMPLE_RATE = 16_000;
export const MAX_SECONDS = 300;

/** Raises quiet speech by up to 8x. Level is measured on speech frames only; loud speech is untouched. */
export function boostQuietSpeech(samples: Float32Array, rate = SAMPLE_RATE): Float32Array {
  const size = Math.round(rate * 0.02);
  const levels: number[] = [];
  for (let i = 0; i + size <= samples.length; i += size) {
    let sum = 0;
    for (let j = i; j < i + size; j++) sum += samples[j]! ** 2;
    levels.push(Math.sqrt(sum / size));
  }
  if (!levels.length) return samples;
  const sorted = [...levels].sort((a, b) => a - b);
  const loudest = sorted[sorted.length - 1]!;
  // Speech stands above the noise floor; capping by the loudest frame covers clips with no pauses.
  const threshold = Math.max(0.002, Math.min(sorted[Math.floor(sorted.length * 0.1)]! * 3, loudest * 0.5));
  const speech = levels.filter((l) => l >= threshold);
  if (!speech.length) return samples;
  const level = Math.sqrt(speech.reduce((s, l) => s + l * l, 0) / speech.length);
  const gain = Math.min(8, Math.max(1, 0.1 / level));
  return gain === 1 ? samples : samples.map((v) => Math.max(-1, Math.min(1, v * gain)));
}

export function encodeWav(samples: Float32Array, rate = SAMPLE_RATE): Uint8Array {
  const view = new DataView(new ArrayBuffer(44 + samples.length * 2));
  const ascii = (at: number, s: string) => [...s].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
  ascii(0, 'RIFF');
  view.setUint32(4, 36 + samples.length * 2, true);
  ascii(8, 'WAVE');
  ascii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  ascii(36, 'data');
  view.setUint32(40, samples.length * 2, true);
  samples.forEach((v, i) => view.setInt16(44 + i * 2, Math.max(-1, Math.min(1, v)) * 0x7fff, true));
  return new Uint8Array(view.buffer);
}

export function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

export const peaksOf = (samples: Float32Array, bars = 48) => {
  const step = Math.max(1, Math.floor(samples.length / bars));
  const peaks = Array.from({ length: bars }, (_, i) =>
    samples.subarray(i * step, (i + 1) * step).reduce((m, v) => Math.max(m, Math.abs(v)), 0),
  );
  const top = Math.max(...peaks, 0.01);
  return peaks.map((p) => Math.round((p / top) * 100) / 100);
};

export async function toWav(blob: Blob, boost: boolean) {
  const context = new AudioContext();
  try {
    const decoded = await context.decodeAudioData(await blob.arrayBuffer());
    if (decoded.duration > MAX_SECONDS + 5) throw new Error(`Audio is limited to ${MAX_SECONDS / 60} minutes`);
    const offline = new OfflineAudioContext(1, Math.max(1, Math.ceil(decoded.duration * SAMPLE_RATE)), SAMPLE_RATE);
    const source = offline.createBufferSource();
    source.buffer = decoded;
    source.connect(offline.destination);
    source.start();
    let samples = (await offline.startRendering()).getChannelData(0);
    if (boost) samples = boostQuietSpeech(samples) as Float32Array<ArrayBuffer>;
    return { data: toBase64(encodeWav(samples)), duration: decoded.duration, peaks: peaksOf(samples) };
  } finally {
    void context.close();
  }
}

export interface Recording {
  level: () => number;
  /** What has been recorded so far, while still recording. */
  snapshot: () => Blob;
  stop: () => Promise<Blob>;
  cancel: () => void;
}

export async function record(options: { noiseSuppression: boolean; echoCancellation: boolean; autoGain: boolean }): Promise<Recording> {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error('Recording needs HTTPS or localhost');
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      noiseSuppression: options.noiseSuppression,
      echoCancellation: options.echoCancellation,
      autoGainControl: options.autoGain,
    },
  });
  const context = new AudioContext();
  const analyser = context.createAnalyser();
  analyser.fftSize = 512;
  context.createMediaStreamSource(stream).connect(analyser);
  const data = new Float32Array(analyser.fftSize);

  const recorder = new MediaRecorder(stream);
  const chunks: Blob[] = [];
  recorder.ondataavailable = (e) => chunks.push(e.data);
  recorder.start(500);

  const release = () => {
    stream.getTracks().forEach((t) => t.stop());
    void context.close();
  };
  return {
    level: () => {
      analyser.getFloatTimeDomainData(data);
      return Math.min(1, Math.sqrt(data.reduce((s, v) => s + v * v, 0) / data.length) * 6);
    },
    snapshot: () => new Blob(chunks, { type: recorder.mimeType }),
    stop: () =>
      new Promise((resolve) => {
        recorder.onstop = () => {
          release();
          resolve(new Blob(chunks, { type: recorder.mimeType }));
        };
        recorder.stop();
      }),
    cancel: () => {
      recorder.onstop = release;
      recorder.stop();
    },
  };
}

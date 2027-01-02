/** Pictures and videos the agent makes, shows and looks at. Everything stays inside the chat's folder. */
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, extname, join } from 'node:path';
import { ToolError } from './workspace.js';

export const MEDIA: Record<string, string> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg',
};
type Locate = (name: string) => string;

export function mediaFile(locate: Locate, name: string): { file: string; type: string } {
  const type = MEDIA[extname(name).toLowerCase()];
  if (!type) throw new ToolError('Only pictures, videos and audio can be shown');
  const file = locate(name);
  if (!existsSync(file) || !statSync(file).isFile()) throw new ToolError(`No such file: ${name}`);
  return { file, type };
}

export function view(locate: Locate, name: string) {
  const { file, type } = mediaFile(locate, name);
  if (!type.startsWith('image/')) throw new ToolError('Only pictures can be viewed');
  if (statSync(file).size > 5 * 1024 * 1024) throw new ToolError('Picture is over 5 MB. Make a smaller copy with ffmpeg first.');
  return { text: `Opened ${name}. The picture follows if the model can see images.`, image: `data:${type};base64,${readFileSync(file).toString('base64')}` };
}

const stamp = () => new Date().toISOString().slice(0, 19).replace(/\D/g, '');
const slug = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').slice(0, 40) || 'media';

export async function generateImage(locate: Locate, prompt: string) {
  const key = process.env.POLLINATIONS_API_KEY;
  const base = key ? 'https://gen.pollinations.ai/image/' : 'https://image.pollinations.ai/prompt/';
  const url = `${base}${encodeURIComponent(prompt.slice(0, 800))}?width=1024&height=1024&seed=${Date.now() % 100000}`;
  const res = await fetch(url, { headers: key ? { authorization: `Bearer ${key}` } : {}, signal: AbortSignal.timeout(90_000) });
  const type = res.headers.get('content-type') ?? '';
  if (!res.ok || !type.startsWith('image/')) {
    throw new ToolError(`The image service answered ${res.status}.${key ? ' Check the key and its balance.' : ' Anonymous use is very limited: put POLLINATIONS_API_KEY in .env (keys: enter.pollinations.ai).'}`);
  }
  const name = `media/generated/${slug(prompt)}-${stamp()}.${type.includes('png') ? 'png' : 'jpg'}`;
  const file = locate(name);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, Buffer.from(await res.arrayBuffer()));
  return { text: `Saved ${name} and showed it in the chat.`, files: [name] };
}

const FIT = 'scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30,format=yuv420p';

export interface VideoJob { operation: string; inputs: string[]; audio?: string; text?: string; seconds?: number; start?: number }

export async function makeVideo(locate: Locate, job: VideoJob) {
  const inputs = job.inputs.map((name) => mediaFile(locate, name).file);
  if (!inputs.length || inputs.length > 40) throw new ToolError('Give 1 to 40 input files');
  const name = `media/videos/${slug(job.operation)}-${stamp()}.${job.operation === 'gif' ? 'gif' : 'mp4'}`;
  const output = locate(name);
  mkdirSync(dirname(output), { recursive: true });
  const work = mkdtempSync(join(tmpdir(), 'wolf-video-'));
  const seconds = Math.min(Math.max(job.seconds || 3, 1), 600);
  // Local files only: a playlist must not be able to make ffmpeg fetch something.
  const input = (file: string, ...before: string[]) => ['-protocol_whitelist', 'file', ...before, '-i', file];
  const mp4 = ['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart'];
  let args: string[];
  try {
    if (job.operation === 'slideshow' || job.operation === 'merge') {
      const slides = job.operation === 'slideshow';
      const each = Math.min(seconds, 30);
      let graph = inputs.map((_, i) => `[${i}:v]${FIT}[v${i}]`).join(';');
      let last = '[v0]';
      if (slides) {
        for (let i = 1; i < inputs.length; i++) {
          graph += `;${last}[v${i}]xfade=transition=fade:duration=0.5:offset=${i * (each - 0.5)}[x${i}]`;
          last = `[x${i}]`;
        }
      } else {
        graph += `;${inputs.map((_, i) => `[v${i}]`).join('')}concat=n=${inputs.length}:v=1:a=0[joined]`;
        last = '[joined]';
      }
      if (job.text) {
        // The words go through a file, so nothing in them is read as a filter.
        writeFileSync(join(work, 'text.txt'), job.text.slice(0, 200));
        const font = process.platform === 'win32' ? "fontfile='C\\:/Windows/Fonts/arial.ttf':" : '';
        graph += `;${last}drawtext=${font}textfile=text.txt:expansion=none:fontcolor=white:fontsize=48:box=1:boxcolor=black@0.5:boxborderw=14:x=(w-text_w)/2:y=h-110[titled]`;
        last = '[titled]';
      }
      args = inputs.flatMap((file) => input(file, ...(slides ? ['-loop', '1', '-t', String(each)] : [])));
      if (job.audio) args.push(...input(mediaFile(locate, job.audio).file));
      args.push('-filter_complex', graph, '-map', last, ...(job.audio ? ['-map', `${inputs.length}:a`, '-shortest'] : []), ...mp4);
    } else if (job.operation === 'trim') args = [...input(inputs[0]!, '-ss', String(Math.max(job.start || 0, 0))), '-t', String(seconds), ...mp4];
    else if (job.operation === 'gif') args = [...input(inputs[0]!), '-vf', 'fps=12,scale=480:-1:flags=lanczos'];
    else if (job.operation === 'mp4') args = [...input(inputs[0]!), '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2', ...mp4];
    else if (job.operation === 'add_audio' && job.audio) args = [...input(inputs[0]!), ...input(mediaFile(locate, job.audio).file), '-map', '0:v', '-map', '1:a', '-shortest', '-c:v', 'copy'];
    else throw new ToolError('operation is slideshow, merge, trim, gif, mp4 or add_audio (with audio)');
    await new Promise<void>((done, fail) => {
      execFile(process.env.FFMPEG_PATH || 'ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args, output], { cwd: work, timeout: 300_000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (error, _out, stderr) =>
        error ? fail(new ToolError((error as NodeJS.ErrnoException).code === 'ENOENT' ? 'ffmpeg is not installed on this computer' : `ffmpeg: ${stderr.slice(-400) || error.message}`)) : done());
    });
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  const size = statSync(output).size / 1048576;
  return { text: `Saved ${name} (${size.toFixed(1)} MB) and showed it in the chat. Full path: ${output}`, files: [name] };
}

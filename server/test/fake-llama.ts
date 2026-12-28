/** A stand-in for llama-server, used by the tests and for trying the interface without a model. */
import { createServer, type IncomingMessage, type Server } from 'node:http';

export interface Fake {
  server: Server;
  url: string;
  requests: { path: string; method: string; body: any }[];
}

export interface FakeOptions {
  router?: boolean;
  vision?: boolean;
  audio?: boolean;
  delayMs?: number;
  port?: number;
  /** The first model starts unloaded and takes this long to load. */
  loadMs?: number;
}

const read = async (req: IncomingMessage) => {
  let text = '';
  for await (const chunk of req) text += chunk;
  return text ? JSON.parse(text) : undefined;
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function startFake(options: FakeOptions = {}): Promise<Fake> {
  const requests: Fake['requests'] = [];
  const models = [
    { id: 'Qwen/Secret-Qwen-GGUF:Q4_K_M', status: { value: 'loaded' } },
    { id: 'ggml-org/gemma-3-4b-it-GGUF:Q4_K_M', status: { value: 'unloaded' } },
  ];

  const server = createServer(async (req, res) => {
    const path = req.url!.split('?')[0]!;
    const body = await read(req);
    requests.push({ path: req.url!, method: req.method!, body });
    const json = (data: unknown, status = 200) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(data));
    };

    if (path === '/health') return json({ status: 'ok' });
    if (path === '/v1/models') return json({ data: [{ id: 'big-model' }, { id: 'tiny-model' }] });
    if (path === '/props') {
      return json({
        model_path: '/secret/path/model.gguf',
        chat_template: '{% if enable_thinking %}<think>{% endif %}',
        chat_template_caps: { supports_tools: true },
        modalities: { vision: !!options.vision, audio: !!options.audio },
        default_generation_settings: { n_ctx: 8192 },
      });
    }
    if (path === '/models' && req.method === 'GET') {
      return json({
        data: options.router
          ? models.map((m) => ({ ...m, architecture: { input_modalities: ['text'] } }))
          : [{ id: models[0]!.id }],
      });
    }
    if (path === '/models/load' && options.loadMs && models[0]!.status.value === 'unloaded') {
      models[0]!.status.value = 'loading';
      setTimeout(() => (models[0]!.status.value = 'loaded'), options.loadMs);
      return json({ success: true });
    }
    if (path.startsWith('/models')) return options.router ? json({ success: true }) : json({ error: { message: 'no' } }, 404);

    if (path === '/v1/chat/completions') {
      const last = body.messages.at(-1);
      const text = typeof last.content === 'string' ? last.content : last.content.map((p: any) => p.text ?? '').join(' ');
      if (text.includes('overflow')) return json({ error: { message: 'exceeds the available context size /secret' } }, 400);
      const base = { id: 'x', object: 'chat.completion', created: 1, model: models[0]!.id, system_fingerprint: 'secret-build' };
      const timings = { prompt_n: 5, predicted_n: 7, predicted_per_second: 12.5 };
      const browse = /browse (\S+)/.exec(text)?.[1];
      const [toolName, args]: [string | null, object] = text.includes('javascript')
        ? ['run_javascript', { code: 'console.log(typeof fetch, location.origin); 6 * 7' }]
        : text.includes('what time')
          ? ['current_time', {}]
          : text.includes('run the shell')
            ? ['run_command', { command: 'echo shell-works-$((40+2))' }]
            : text.includes('ask a helper')
              ? ['task', { description: 'what time is it' }]
              : text.includes('save a note')
            ? ['write_file', { path: 'note.txt', content: 'remember the wolf' }]
            : browse
              ? ['browser_open', { url: browse }]
              : text.includes('click the button')
                ? ['browser_click', { ref: 1 }]
                : [null, {}];
      const wantsTool = body.tools?.length && last.role === 'user' && toolName;
      const toolArgs = JSON.stringify(args);
      const reply =
        last.role === 'tool'
          ? `The tool said: ${last.content}`
          : `Hello from **Wolfras AI**.\n\n\`\`\`ts\nconst answer: number = 42;\n\`\`\`\n\n<img src=x onerror=alert(1)>\n\nYou said: ${text}`;

      if (!body.stream) {
        return json({ ...base, choices: [{ index: 0, message: { role: 'assistant', content: body.tools ? 'Helper finished the job' : 'A short title' }, finish_reason: 'stop' }], timings });
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const send = (delta: object, finish: string | null = null, extra: object = {}) =>
        res.write(`data: ${JSON.stringify({ ...base, object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: finish }], ...extra })}\n\n`);
      send({ reasoning_content: 'Thinking about it.' });
      if (wantsTool) {
        send({ tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: toolName, arguments: '' } }] });
        send({ tool_calls: [{ index: 0, function: { arguments: toolArgs } }] });
        send({}, 'tool_calls', { timings });
      } else {
        for (const piece of reply.match(/[\s\S]{1,8}/g)!) {
          if (res.destroyed) return;
          if (options.delayMs) await sleep(options.delayMs);
          send({ content: piece });
        }
        send({}, 'stop', { timings });
      }
      res.end('data: [DONE]\n\n');
      return;
    }
    json({ error: { message: 'not found' } }, 404);
  });

  if (options.loadMs) models[0]!.status.value = 'unloaded';

  await new Promise<void>((r) => server.listen(options.port ?? 0, '127.0.0.1', r));
  const { port } = server.address() as { port: number };
  return { server, url: `http://127.0.0.1:${port}`, requests };
}

import { createReadStream } from 'node:fs';
import type { BrowserInput } from './agent/browser.js';
import { freemem, totalmem } from 'node:os';
import { existsSync } from 'node:fs';
import { Readable } from 'node:stream';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import { createAgent } from './agent/tools.js';
import { createConnector, type ConnectorSettings } from './connector.js';
import { ToolError } from './agent/workspace.js';
import { BadRequest, buildExternalBody, buildUpstreamBody, PUBLIC_MODEL, publicError, publicResponse, publicSseLine } from './chat.js';
import type { Config } from './config.js';
import { KeyStore, type KeyRecord } from './keys.js';
import { QueueFullError, RateLimiter, RequestQueue } from './limits.js';
import { Llama, MODEL_OFF, ModelLoading } from './llama.js';
import { Voice } from './voice.js';
import { adjustFor, ProviderStore } from './providers.js';
import { report } from './agent/report.js';
import { callTool, listTools, readTarget } from './mcp.js';
import { BlockedUrl } from './safefetch.js';
import { systemStats } from './system.js';

declare module 'fastify' {
  interface FastifyRequest {
    key: KeyRecord | null;
  }
}

const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "worker-src 'self' blob:",
  "frame-src 'self'",
  "frame-ancestors 'self'",
  "base-uri 'none'",
  "form-action 'self'",
].join('; ');

// The JavaScript tool runs here: opaque origin and no network.
const SANDBOX_CSP =
  "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' blob:; worker-src blob:; frame-ancestors 'self'";

const fail = (reply: FastifyReply, status: number, message: string) => reply.code(status).send({ error: { message } });

/** Line-by-line rewrite of the upstream event stream. */
async function* rewriteStream(body: ReadableStream<Uint8Array>, name: string): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let buffer = '';
  for await (const chunk of body as unknown as AsyncIterable<Uint8Array>) {
    buffer += decoder.decode(chunk, { stream: true });
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      const out = publicSseLine(line, name);
      if (out !== null) yield `${out}\n`;
    }
  }
}

export function buildApp(config: Config, log: (line: string) => void = console.log) {
  // Fastify's logger is off on purpose: only method, path, status and time are ever written.
  const app = Fastify({ logger: false, bodyLimit: config.maxBodyBytes, trustProxy: config.trustProxy });
  const keys = new KeyStore(config.dataDir);
  const llama = new Llama(config);
  const voice = new Voice(config);
  // Audio blobs from the mic, for voice typing; not JSON, so they need their own parser.
  app.addContentTypeParser(['audio/webm', 'audio/ogg', 'audio/wav', 'audio/wave', 'audio/mp4', 'audio/mpeg'], { parseAs: 'buffer' }, (_req, body, done) => done(null, body));
  const limiter = new RateLimiter(config.rateLimitPerMinute);
  const failures = new RateLimiter(config.authFailuresPerMinute);
  const queue = new RequestQueue(config.concurrency, config.queueSize, config.queuePerKey);

  const providers = new ProviderStore(config.dataDir);
  const agent = createAgent(config);
  app.addHook('onClose', () => agent.close());
  // The extension's socket for "My browser". Open sockets would keep the server from closing.
  if (config.agentEnabled) {
    agent.attachBrowser(app.server);
    app.addHook('preClose', async () => agent.detachBrowser());
  }
  const connector = createConnector(config);
  connector.start();
  app.addHook('onClose', () => connector.stop());

  app.decorateRequest('key', null);

  const clientIp = (req: FastifyRequest) => {
    const cf = req.headers['cf-connecting-ip'];
    return config.trustProxy && typeof cf === 'string' ? cf : req.ip;
  };

  app.addHook('onRequest', async (req, reply) => {
    reply.header('x-content-type-options', 'nosniff');
    reply.header('referrer-policy', 'no-referrer');
    reply.header('content-security-policy', req.url.startsWith('/sandbox.html') ? SANDBOX_CSP : CSP);
  });

  app.addHook('onResponse', async (req, reply) => {
    const path = req.routeOptions.url ?? '(unknown)';
    log(`${req.method} ${path} ${reply.statusCode} ${Math.round(reply.elapsedTime)}ms`);
  });

  async function authenticate(req: FastifyRequest, reply: FastifyReply) {
    const ip = clientIp(req);
    let wait = failures.blocked(ip);
    if (wait) return fail(reply.header('retry-after', wait), 429, 'Too many failed attempts. Try again shortly.');
    const header = req.headers.authorization ?? '';
    const key = header.startsWith('Bearer ') ? keys.verify(header.slice(7).trim()) : undefined;
    if (!key) {
      if (header) failures.take(ip);
      return fail(reply, 401, 'A valid API key is required. Add it in Settings → General.');
    }
    wait = limiter.take(key.id);
    if (wait) return fail(reply.header('retry-after', wait), 429, `Rate limit reached. Try again in ${wait}s.`);
    req.key = key;
  }

  async function adminOnly(req: FastifyRequest, reply: FastifyReply) {
    await authenticate(req, reply);
    if (reply.sent) return reply;
    if (!req.key?.admin) return fail(reply, 403, 'Only the admin key can manage models.');
  }

  app.setErrorHandler((error: Error & { statusCode?: number }, _req, reply) => {
    if (error instanceof BadRequest || error instanceof BlockedUrl) return fail(reply, 400, error.message);
    if (error.statusCode === 413) return fail(reply, 413, 'The request is too large.');
    if (error.statusCode && error.statusCode < 500) return fail(reply, error.statusCode, 'Invalid request.');
    log(`error ${error.name}`); // never the message: it can quote request data
    return fail(reply, 500, 'Internal server error.');
  });

  // Public, and says only whether the model is reachable.
  app.get('/api/health', async () => ({ ok: true, upstream: await llama.healthy() }));

  const modelCard = { id: PUBLIC_MODEL, object: 'model', created: 0, owned_by: PUBLIC_MODEL };
  app.get('/v1/models', { onRequest: authenticate }, async (req) => ({
    object: 'list',
    // Outside models cost the owner money, so only the admin sees or uses them.
    data: [modelCard, ...(req.key!.admin ? providers.modelIds().map((id) => ({ ...modelCard, id, owned_by: id.split('::')[0]! })) : [])],
  }));

  app.get('/api/info', { onRequest: authenticate }, async (req, reply) => {
    const admin = req.key!.admin;
    const externalModels = admin ? providers.modelIds() : [];
    const base = { model: PUBLIC_MODEL, admin, maxTokens: config.maxTokens, maxBodyBytes: config.maxBodyBytes, externalModels, agent: admin && config.agentEnabled, voice: await voice.healthy() };
    try {
      if (!llama.enabled && (await llama.switchable())) return { ...base, capabilities: null, off: true };
      return { ...base, capabilities: await llama.capabilities() };
    } catch (error) {
      if (error instanceof ModelLoading) return { ...base, capabilities: null, loading: true };
      // With an outside model available the app is still usable without llama-server.
      if (externalModels.length) return { ...base, capabilities: null };
      return fail(reply, 503, 'Server is not running or unreachable');
    }
  });

  // Voice typing: a short recording from the mic, turned into the words it said.
  app.post('/api/voice/transcribe', { onRequest: authenticate, bodyLimit: 25 * 1024 * 1024 }, async (req, reply) => {
    if (!voice.configured) return fail(reply, 503, 'No speech-to-text engine is set up on this computer.');
    if (!Buffer.isBuffer(req.body)) return fail(reply, 400, 'Send the recording as audio, not JSON.');
    try {
      return { text: await voice.transcribe(req.body, String(req.headers['content-type'] ?? '')) };
    } catch (error) {
      return fail(reply, 502, (error as Error).message);
    }
  });

  app.post('/v1/chat/completions', { onRequest: authenticate }, async (req, reply) => {
    const gone = new AbortController();
    reply.raw.once('close', () => {
      if (!reply.raw.writableFinished) gone.abort();
    });
    // Validate before queueing, so bad requests never take a slot.
    const asked = (req.body as { model?: unknown } | null)?.model;
    let outside: ReturnType<ProviderStore['find']>;
    if (typeof asked === 'string' && asked.includes('::')) {
      if (!req.key!.admin) return fail(reply, 403, 'Only the admin key can use outside models.');
      outside = providers.find(asked);
      if (!outside) return fail(reply, 400, 'That outside model is not set up.');
    }
    const name = outside ? String(asked) : PUBLIC_MODEL;
    const body = outside ? adjustFor(outside.provider.baseUrl, buildExternalBody(req.body, config, outside.model)) : buildUpstreamBody(req.body, config, null);

    let release = () => {};
    const signal = AbortSignal.any([gone.signal, AbortSignal.timeout(config.requestTimeoutMs)]);

    // Queueing plus the wait for llama-server's first byte. Failures come back as values.
    const connect = async (): Promise<{ upstream: Response } | { status: number; message: string }> => {
      if (outside) {
        // Runs on someone else's hardware, so it does not wait in the local queue.
        try {
          const upstream = await fetch(`${outside.provider.baseUrl}/chat/completions`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', authorization: `Bearer ${outside.provider.apiKey}` },
            body: JSON.stringify(body),
            redirect: 'error',
            signal,
          });
          if (upstream.ok) return { upstream };
          const data = (await upstream.json().catch(() => null)) as { error?: { message?: string } } | null;
          // Only the admin gets here, so the provider's own words help.
          const message = data?.error?.message ?? `${outside.provider.name} answered ${upstream.status}`;
          return { status: upstream.status < 500 ? 400 : 502, message };
        } catch {
          return { status: 502, message: `Could not reach ${outside.provider.name}` };
        }
      }
      try {
        if (!llama.enabled && (await llama.switchable())) return { status: 409, message: MODEL_OFF };
      } catch {
        return { status: 503, message: 'Server is not running or unreachable' };
      }
      try {
        release = await queue.acquire(req.key!.id, gone.signal);
      } catch (error) {
        return { status: 429, message: error instanceof QueueFullError ? error.message : 'Cancelled' };
      }
      try {
        const model = await llama.activeModel();
        if (model) body.model = model;
        const upstream = await llama.fetch('/v1/chat/completions', { method: 'POST', body: JSON.stringify(body), signal });
        if (upstream.ok) return { upstream };
        return publicError(upstream.status, await upstream.json().catch(() => null));
      } catch {
        return { status: 503, message: 'Server is not running or unreachable' };
      }
    };

    const sendStream = (stream: Readable) => {
      stream.once('close', () => release());
      stream.once('error', () => release());
      reply.header('content-type', 'text/event-stream; charset=utf-8');
      reply.header('cache-control', 'no-cache, no-transform');
      reply.header('x-accel-buffering', 'no');
      return reply.send(stream);
    };

    const pending = connect();
    let timer: NodeJS.Timeout | undefined;
    const tick = () => new Promise<null>((resolve) => (timer = setTimeout(resolve, config.keepAliveMs, null)));
    let outcome = await (body.stream ? Promise.race([pending, tick()]) : pending);
    clearTimeout(timer);

    if (!outcome) {
      // Still waiting: start the stream and send comments, so proxies do not drop an idle connection.
      return sendStream(
        Readable.from(
          (async function* () {
            let late: Awaited<typeof pending> | null = null;
            while (!late) {
              yield ': waiting\n\n';
              late = await Promise.race([pending, tick()]);
              clearTimeout(timer);
            }
            if ('upstream' in late) yield* rewriteStream(late.upstream.body!, name);
            else yield `data: ${JSON.stringify({ error: { message: late.message } })}\n\n`;
          })(),
        ),
      );
    }

    if (!('upstream' in outcome)) {
      release();
      if (gone.signal.aborted) return reply;
      if (outcome.status === 429) reply.header('retry-after', 5);
      return fail(reply, outcome.status, outcome.message);
    }
    if (body.stream) return sendStream(Readable.from(rewriteStream(outcome.upstream.body!, name)));
    try {
      return publicResponse(await outcome.upstream.json(), name);
    } catch {
      return fail(reply, 502, 'The model could not process this request.');
    } finally {
      release();
    }
  });

  // ---- Model management: admin key only ----
  const modelId = (value: unknown) => {
    if (typeof value !== 'string' || !/^[\w.\-/:]{1,200}$/.test(value)) throw new BadRequest('Invalid model name');
    return value;
  };

  async function upstreamAction(reply: FastifyReply, action: () => Promise<unknown>) {
    try {
      await action();
      return { success: true };
    } catch (error) {
      return fail(reply, 502, (error as Error).message);
    }
  }

  app.get('/api/models', { onRequest: adminOnly }, async (_req, reply) => {
    try {
      return await llama.listModels();
    } catch {
      return fail(reply, 503, 'Server is not running or unreachable');
    }
  });

  app.post<{ Body: { on?: unknown } }>('/api/local-model', { onRequest: adminOnly }, async (req, reply) => {
    const on = req.body?.on;
    if (typeof on !== 'boolean') throw new BadRequest('"on" must be true or false');
    return upstreamAction(reply, () => llama.setEnabled(on));
  });

  app.post<{ Body: { model?: unknown } }>('/api/models/load', { onRequest: adminOnly }, async (req, reply) => {
    const model = modelId(req.body?.model);
    return upstreamAction(reply, async () => {
      const { models } = await llama.listModels();
      const target = models.find((m) => m.id === model);
      if (!target) throw new Error('Unknown model');
      if (target.status !== 'loaded' && target.status !== 'sleeping') await llama.manage('POST', '/models/load', { model });
      llama.setActive(model);
      llama.enabled = true;
    });
  });

  app.post<{ Body: { model?: unknown } }>('/api/models/unload', { onRequest: adminOnly }, async (req, reply) => {
    const model = modelId(req.body?.model);
    return upstreamAction(reply, async () => {
      // Unloading the model in use also switches it off, or the app would load it straight back.
      if (model === (await llama.activeModel())) llama.enabled = false;
      await llama.manage('POST', '/models/unload', { model });
    });
  });

  app.post<{ Body: { model?: unknown } }>('/api/models/download', { onRequest: adminOnly }, async (req, reply) => {
    const model = modelId(req.body?.model);
    return upstreamAction(reply, () => llama.manage('POST', '/models', { model }));
  });

  app.delete<{ Querystring: { model?: string } }>('/api/models', { onRequest: adminOnly }, async (req, reply) => {
    const model = modelId(req.query.model);
    return upstreamAction(reply, () => llama.manage('DELETE', `/models?model=${encodeURIComponent(model)}`));
  });

  app.get<{ Querystring: { q?: string } }>('/api/hf/search', { onRequest: adminOnly }, async (req, reply) => {
    const q = (req.query.q ?? '').trim().slice(0, 100);
    if (!q) return { results: [] };
    try {
      const url = `https://huggingface.co/api/models?filter=gguf&sort=downloads&limit=20&search=${encodeURIComponent(q)}`;
      const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
      if (!res.ok) throw new Error();
      const data = (await res.json()) as { id: string; downloads?: number }[];
      return { results: data.map((m) => ({ id: m.id, downloads: m.downloads ?? 0 })) };
    } catch {
      return fail(reply, 502, 'Hugging Face could not be reached.');
    }
  });

  // ---- MCP: only public servers, through the safe fetch ----
  /** Says why, from the kind of failure only: the server's own words are not repeated. */
  function mcpProblem(error: unknown): string {
    const { code, name } = error as { code?: unknown; name?: string };
    if (code === 'ENOENT') return 'That command was not found. Check the spelling and that it is on the PATH, or give its full path.';
    if (code === 'EACCES') return 'That command is not allowed to run (permission denied).';
    if (name === 'UnauthorizedError' || code === 401 || code === 403)
      return `That MCP server refused the sign-in (${typeof code === 'number' ? code : 401}). Put its token in Settings > MCP. Servers that only offer a browser sign-in (OAuth) are not supported yet.`;
    if (code === 404 || code === 405) return `That MCP server answered ${code}. Check the address: it often ends in /mcp.`;
    if (code === 429) return 'That MCP server says there were too many requests. Wait a minute.';
    if (typeof code === 'number' && code >= 500) return `That MCP server has a problem of its own (${code}).`;
    return 'Could not talk to that MCP server. A remote one must be reachable on the internet and support Streamable HTTP; a local command must start and speak MCP on stdio.';
  }
  async function mcpAction(reply: FastifyReply, action: () => Promise<unknown>) {
    try {
      return await action();
    } catch (error) {
      if (error instanceof BadRequest || error instanceof BlockedUrl) return fail(reply, 400, error.message);
      const cause = (error as { cause?: unknown }).cause;
      if (cause instanceof BlockedUrl) return fail(reply, 400, cause.message);
      return fail(reply, 502, mcpProblem(error));
    }
  }

  app.post('/api/mcp/tools', { onRequest: authenticate }, async (req, reply) =>
    mcpAction(reply, async () => ({ tools: await listTools(readTarget(req.body, req.key?.admin === true)) })),
  );

  app.post('/api/mcp/call', { onRequest: authenticate }, async (req, reply) =>
    mcpAction(reply, async () => {
      const target = readTarget(req.body, req.key?.admin === true);
      const { name, arguments: args } = req.body as { name?: unknown; arguments?: unknown };
      if (typeof name !== 'string') throw new BadRequest('"name" is required');
      return callTool(target, name, typeof args === 'object' && args ? (args as Record<string, unknown>) : {});
    }),
  );

  // ---- Other engine endpoints. Text generation stays on /v1/chat/completions, which adds the core prompt ----
  for (const path of ['/v1/embeddings', '/v1/rerank', '/tokenize', '/detokenize']) {
    app.post(path, { onRequest: adminOnly }, async (req, reply) => {
      if (typeof req.body !== 'object' || !req.body) throw new BadRequest('Body must be a JSON object');
      if (!llama.enabled) return fail(reply, 409, MODEL_OFF);
      try {
        const model = await llama.activeModel();
        const res = await llama.fetch(path, {
          method: 'POST',
          body: JSON.stringify({ ...req.body, ...(model ? { model } : {}) }),
          signal: AbortSignal.timeout(config.requestTimeoutMs),
        });
        const data = (await res.json()) as Record<string, unknown>;
        if (!res.ok) return fail(reply, 502, 'The model cannot do this. Embeddings and reranking need a model made for them.');
        return 'model' in data ? { ...data, model: PUBLIC_MODEL } : data;
      } catch {
        return fail(reply, 503, 'Server is not running or unreachable');
      }
    });
  }

  // ---- Outside providers: admin only; keys are never sent back ----
  const summary = () => ({ providers: providers.list().map((p) => ({ name: p.name, baseUrl: p.baseUrl, models: p.models })) });
  app.get('/api/providers', { onRequest: adminOnly }, async () => summary());
  app.post('/api/providers/models', { onRequest: adminOnly }, async (req) => ({ models: await providers.available(req.body) }));
  app.post('/api/providers', { onRequest: adminOnly }, async (req) => {
    await providers.add(req.body);
    return summary();
  });
  app.delete<{ Querystring: { name?: string } }>('/api/providers', { onRequest: adminOnly }, async (req) => {
    providers.remove(req.query.name ?? '');
    return summary();
  });

  app.get('/api/system', { onRequest: adminOnly }, async () => systemStats(config.rootDir));

  // ---- Agent tools: they act from this computer, so admin only ----
  if (config.agentEnabled) {
    app.get<{ Querystring: { folder?: string } }>('/api/agent/changes', { onRequest: adminOnly }, async (req) =>
      inChat(req.query.folder, () => ({ changes: agent.changes() })));
    app.post('/api/agent/undo', { onRequest: adminOnly }, async () => ({ restored: agent.undo() }));
    app.post('/api/agent/stop', { onRequest: adminOnly }, async () => {
      agent.stopAll();
      return { success: true };
    });
    app.get('/api/agent/folder', { onRequest: adminOnly }, async () => ({ folder: agent.home(), chosen: agent.chosen(), path: agent.home() || config.workspaceDir }));
    app.post<{ Body: { folder?: unknown } }>('/api/agent/folder', { onRequest: adminOnly }, async (req, reply) => {
      if (typeof req.body?.folder !== 'string') throw new BadRequest('"folder" is required');
      try {
        agent.setFolder(req.body.folder);
      } catch (error) {
        if (error instanceof ToolError) return fail(reply, 400, error.message);
        throw error;
      }
      return { folder: agent.home(), chosen: true };
    });
    /** Runs in the chat's own folder, when it has one. */
    const inChat = async <T>(folder: unknown, run: () => T | Promise<T>): Promise<T> => {
      try {
        return await agent.within(typeof folder === 'string' ? folder : undefined, run);
      } catch (error) {
        if (error instanceof ToolError) throw new BadRequest(error.message);
        throw error;
      }
    };
    app.get<{ Querystring: { folder?: string } }>('/api/agent/context', { onRequest: adminOnly }, async (req) =>
      inChat(req.query.folder, () => ({ text: agent.context() })));
    app.get<{ Querystring: { folder?: string; path?: string; filter?: string } }>('/api/files', { onRequest: adminOnly }, async (req) =>
      inChat(req.query.folder, () =>
        req.query.filter ? { matches: agent.names(req.query.filter) } : { entries: agent.list(req.query.path ?? '') }));
    app.get<{ Querystring: { folder?: string; path?: string } }>('/api/files/media', { onRequest: adminOnly }, async (req, reply) => {
      const { file, type } = await inChat(req.query.folder, () => agent.media(req.query.path ?? ''));
      return reply.type(type).header('x-content-type-options', 'nosniff').send(createReadStream(file));
    });
    app.get<{ Querystring: { folder?: string; path?: string } }>('/api/files/content', { onRequest: adminOnly }, async (req) =>
      inChat(req.query.folder, () => ({ text: agent.read(req.query.path ?? '') })));
    /** The owner's own edit. "was" is what they started from, so a change made meanwhile is not lost. */
    app.put<{ Body: { folder?: unknown; path?: unknown; text?: unknown; was?: unknown } }>('/api/files/content', { onRequest: adminOnly }, async (req, reply) => {
      const { folder, path, text, was } = req.body ?? {};
      if (typeof path !== 'string' || typeof text !== 'string' || typeof was !== 'string') throw new BadRequest('"path", "text" and "was" are required');
      return inChat(folder, () =>
        agent.save(path, text, was)
          ? { saved: true }
          : fail(reply, 409, 'The file changed on disk since you opened it. Close its tab and open it again.'));
    });
    app.post<{ Body: { id?: unknown; title?: unknown } }>('/api/agent/chat-folder', { onRequest: adminOnly }, async (req) => {
      const { id, title } = req.body ?? {};
      if (typeof id !== 'string' || typeof title !== 'string') throw new BadRequest('"id" and "title" are required');
      return { folder: agent.createFolder(id, title) };
    });
    app.post<{ Body: { folder?: unknown; id?: unknown; title?: unknown; markdown?: unknown } }>(
      '/api/agent/transcript',
      { onRequest: adminOnly },
      async (req) => {
        const { folder, id, title, markdown } = req.body ?? {};
        if (typeof id !== 'string' || typeof title !== 'string' || typeof markdown !== 'string') throw new BadRequest('"id", "title" and "markdown" are required');
        return inChat(folder, () => ({ file: agent.transcript(id, title, markdown) }));
      },
    );
    /** The Browser panel: the AI's own browser, which the owner can also drive. */
    app.get('/api/browser', { onRequest: adminOnly }, async () => agent.browserView());
    app.get('/api/browser/export', { onRequest: adminOnly }, async (_req, reply) => {
      const data = await agent.browserExport();
      reply.header('content-type', 'application/zip').header('content-disposition', 'attachment; filename="wolfras-browser-data.zip"');
      return data;
    });
    app.post<{ Body: Record<string, unknown> }>('/api/browser', { onRequest: adminOnly }, async (req, reply) => {
      const { type, url, x, y, dy, key, text, choice } = req.body ?? {};
      const number = (value: unknown) => typeof value === 'number' && Number.isFinite(value);
      const word = (value: unknown) => typeof value === 'string' && value.length > 0 && value.length <= 4000;
      const valid =
        type === 'back' || type === 'forward' || type === 'reload' || type === 'close' || type === 'clear' || type === 'pause' || type === 'resume' || type === 'pair' || type === 'stop' || type === 'unpair' ||
        (type === 'go' && word(url)) || (type === 'click' && number(x) && number(y)) ||
        (type === 'scroll' && number(dy)) || (type === 'key' && word(key)) || (type === 'text' && word(text));
      try {
        if (type === 'use' && (choice === 'auto' || choice === 'edge' || choice === 'chrome' || choice === 'mine')) await agent.chooseBrowser(choice);
        else if (valid) await agent.browserInput(req.body as unknown as BrowserInput);
        else throw new BadRequest('Unknown browser action');
      } catch (error) {
        if (error instanceof BadRequest) throw error;
        // Playwright adds its own call log after the first line.
        return fail(reply, 500, (error as Error).message.split('\n')[0]!.replace(/^\w+\.\w+: /, ''));
      }
      return agent.browserView();
    });
    /** Claude on claude.ai reaching this computer, through the owner's own connector server. */
    /** The computer's memory, for the status bar. */
    app.get('/api/memory', { onRequest: adminOnly }, async () => ({ used: totalmem() - freemem(), total: totalmem() }));
    app.get('/api/connector', { onRequest: adminOnly }, async () => connector.view());
    app.put<{ Body: Partial<ConnectorSettings> }>('/api/connector', { onRequest: adminOnly }, async (req) => {
      try {
        connector.save(req.body ?? {});
      } catch (error) {
        if (error instanceof ToolError) throw new BadRequest(error.message);
        throw error;
      }
      return connector.view();
    });
    /** The desktop app's side of phone remote control. */
    app.put<{ Body: { state?: unknown } }>('/api/remote/state', { onRequest: adminOnly, bodyLimit: 2_000_000 }, async (req) => ({ sent: await connector.publish(req.body?.state ?? null) }));
    app.get('/api/remote/commands', { onRequest: adminOnly }, async (req, reply) => {
      const gone = new AbortController();
      reply.raw.once('close', () => gone.abort());
      return { commands: await connector.commands(gone.signal) };
    });
    app.post<{ Body: { id?: unknown; ok?: unknown; text?: unknown } }>('/api/remote/result', { onRequest: adminOnly }, async (req) => {
      const { id, ok, text } = req.body ?? {};
      if (typeof id !== 'string') throw new BadRequest('"id" is required');
      connector.answer(id, ok === true, String(text ?? ''));
      return { received: true };
    });
    app.post('/api/remote/sign-out', { onRequest: adminOnly }, async () => {
      connector.signOutPhones();
      return connector.view();
    });
    app.post<{ Body: { text?: unknown; image?: { mimeType?: unknown; data?: unknown } } }>(
      '/api/connector/message',
      { onRequest: adminOnly, bodyLimit: 2_000_000 },
      async (req) => {
        const text = typeof req.body?.text === 'string' ? req.body.text : '';
        const raw = req.body?.image;
        if (raw !== undefined && (typeof raw.mimeType !== 'string' || typeof raw.data !== 'string')) throw new BadRequest('"image" needs "mimeType" and "data"');
        const image = raw && typeof raw.mimeType === 'string' && typeof raw.data === 'string' ? { mimeType: raw.mimeType, data: raw.data } : undefined;
        try {
          connector.send(text.trim(), image);
        } catch (error) {
          if (error instanceof ToolError) throw new BadRequest(error.message);
          throw error;
        }
        return connector.view();
      },
    );
    app.get('/api/terminal', { onRequest: adminOnly }, async () => ({ shells: agent.shells() }));
    // Output is sent as it arrives. The last line, after a record separator, says where it ended.
    app.post<{ Body: { target?: unknown; command?: unknown; cwd?: unknown; root?: unknown; folder?: unknown } }>(
      '/api/terminal',
      { onRequest: adminOnly },
      async (req, reply) => {
        const { target, command, cwd, root, folder } = req.body ?? {};
        if (typeof command !== 'string' || !command.trim()) throw new BadRequest('"command" is required');
        const stop = new AbortController();
        reply.hijack();
        reply.raw.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
        reply.raw.on('close', () => stop.abort());
        const send = (text: string) => void (text && !reply.raw.writableEnded && reply.raw.write(text));
        let end = { code: -1 as number | null, cwd: typeof cwd === 'string' ? cwd : '' };
        try {
          end = await agent.within(typeof folder === 'string' ? folder : undefined, () =>
            agent.terminal(target, command, end.cwd, root === true, send, stop.signal));
        } catch (error) {
          send((error as Error).message);
        }
        reply.raw.end(`\x1e${JSON.stringify(end)}`);
      },
    );

    app.get('/api/agent/tools', { onRequest: adminOnly }, async () => ({ tools: agent.definitions() }));
    app.post<{ Body: { name?: unknown; arguments?: unknown; approved?: unknown; folder?: unknown } }>(
      '/api/agent/call',
      { onRequest: adminOnly },
      async (req) => {
        const { name, arguments: args, approved, folder } = req.body ?? {};
        const input = typeof args === 'object' && args ? (args as Record<string, unknown>) : {};
        if (typeof name !== 'string') throw new BadRequest('"name" is required');
        return inChat(folder, async () => {
          if (agent.needsApproval(name, input) && approved !== true) return { needsApproval: true, sandboxed: agent.isSandboxed(name, input), edit: agent.isEdit(name) };
          try {
            const out = await agent.call(name, input, approved === true);
            return typeof out === 'string' ? { text: out } : out;
          } catch (error) {
            const message = (error as Error).message ?? 'failed';
            if (message.startsWith('FAILED:')) return { text: message };
            const ours = error instanceof ToolError || error instanceof BlockedUrl;
            return { text: report(`the ${name} tool`, `Error: ${message}`, 'Nothing was retried.', ours ? { why: message, side: 'A rule of this app, or the request itself.', fix: 'Change the request to fit the rule above.' } : undefined) };
          }
        });
      },
    );
  }

  if (existsSync(config.webDir)) void app.register(fastifyStatic, { root: config.webDir });

  return app;
}

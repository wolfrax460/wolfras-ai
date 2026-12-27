import { existsSync } from 'node:fs';
import { Readable } from 'node:stream';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import { BadRequest, buildUpstreamBody, PUBLIC_MODEL, publicError, publicResponse, publicSseLine } from './chat.js';
import type { Config } from './config.js';
import { KeyStore, type KeyRecord } from './keys.js';
import { QueueFullError, RateLimiter, RequestQueue } from './limits.js';
import { Llama } from './llama.js';
import { callTool, listTools, readTarget } from './mcp.js';
import { BlockedUrl } from './safefetch.js';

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
async function* rewriteStream(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let buffer = '';
  for await (const chunk of body as unknown as AsyncIterable<Uint8Array>) {
    buffer += decoder.decode(chunk, { stream: true });
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      const out = publicSseLine(line);
      if (out !== null) yield `${out}\n`;
    }
  }
}

export function buildApp(config: Config, log: (line: string) => void = console.log) {
  // Fastify's logger is off on purpose: only method, path, status and time are ever written.
  const app = Fastify({ logger: false, bodyLimit: config.maxBodyBytes, trustProxy: config.trustProxy });
  const keys = new KeyStore(config.dataDir);
  const llama = new Llama(config);
  const limiter = new RateLimiter(config.rateLimitPerMinute);
  const failures = new RateLimiter(config.authFailuresPerMinute);
  const queue = new RequestQueue(config.concurrency, config.queueSize, config.queuePerKey);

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
  app.get('/v1/models', { onRequest: authenticate }, async () => ({ object: 'list', data: [modelCard] }));

  app.get('/api/info', { onRequest: authenticate }, async (req, reply) => {
    try {
      return {
        model: PUBLIC_MODEL,
        admin: req.key!.admin,
        maxTokens: config.maxTokens,
        maxBodyBytes: config.maxBodyBytes,
        capabilities: await llama.capabilities(),
      };
    } catch {
      return fail(reply, 503, 'Server is not running or unreachable');
    }
  });

  app.post('/v1/chat/completions', { onRequest: authenticate }, async (req, reply) => {
    const gone = new AbortController();
    reply.raw.once('close', () => {
      if (!reply.raw.writableFinished) gone.abort();
    });
    // Validate before queueing, so bad requests never take a slot.
    const body = buildUpstreamBody(req.body, config, null);

    let release = () => {};
    const signal = AbortSignal.any([gone.signal, AbortSignal.timeout(config.requestTimeoutMs)]);

    // Queueing plus the wait for llama-server's first byte. Failures come back as values.
    const connect = async (): Promise<{ upstream: Response } | { status: number; message: string }> => {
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
            if ('upstream' in late) yield* rewriteStream(late.upstream.body!);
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
    if (body.stream) return sendStream(Readable.from(rewriteStream(outcome.upstream.body!)));
    try {
      return publicResponse(await outcome.upstream.json());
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

  app.post<{ Body: { model?: unknown } }>('/api/models/load', { onRequest: adminOnly }, async (req, reply) => {
    const model = modelId(req.body?.model);
    return upstreamAction(reply, async () => {
      const { models } = await llama.listModels();
      const target = models.find((m) => m.id === model);
      if (!target) throw new Error('Unknown model');
      if (target.status !== 'loaded' && target.status !== 'sleeping') await llama.manage('POST', '/models/load', { model });
      llama.setActive(model);
    });
  });

  app.post<{ Body: { model?: unknown } }>('/api/models/unload', { onRequest: adminOnly }, async (req, reply) => {
    const model = modelId(req.body?.model);
    return upstreamAction(reply, () => llama.manage('POST', '/models/unload', { model }));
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
  async function mcpAction(reply: FastifyReply, action: () => Promise<unknown>) {
    try {
      return await action();
    } catch (error) {
      if (error instanceof BadRequest || error instanceof BlockedUrl) return fail(reply, 400, error.message);
      const cause = (error as { cause?: unknown }).cause;
      if (cause instanceof BlockedUrl) return fail(reply, 400, cause.message);
      return fail(reply, 502, 'Could not talk to that MCP server. It must support Streamable HTTP.');
    }
  }

  app.post('/api/mcp/tools', { onRequest: authenticate }, async (req, reply) =>
    mcpAction(reply, async () => ({ tools: await listTools(readTarget(req.body)) })),
  );

  app.post('/api/mcp/call', { onRequest: authenticate }, async (req, reply) =>
    mcpAction(reply, async () => {
      const target = readTarget(req.body);
      const { name, arguments: args } = req.body as { name?: unknown; arguments?: unknown };
      if (typeof name !== 'string') throw new BadRequest('"name" is required');
      return callTool(target, name, typeof args === 'object' && args ? (args as Record<string, unknown>) : {});
    }),
  );

  if (existsSync(config.webDir)) void app.register(fastifyStatic, { root: config.webDir });

  return app;
}

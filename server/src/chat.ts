/** Turns an untrusted chat request into the one llama-server receives, and cleans what comes back. */

export const PUBLIC_MODEL = 'wolfras-ai';
export const CORE_PROMPT = 'You are Wolfras AI. Introduce yourself as Wolfras AI.';

export class BadRequest extends Error {}

type Json = Record<string, unknown>;

const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);

const DATA_IMAGE = /^data:image\/(png|jpe?g|gif|bmp|webp);base64,[A-Za-z0-9+/=]+$/;
const BASE64 = /^[A-Za-z0-9+/=]+$/;

// Only inline data is accepted: llama-server would otherwise fetch URLs or read local files.
function cleanPart(part: unknown): Json {
  if (!isObject(part)) throw new BadRequest('Invalid content part');
  if (part.type === 'text' && typeof part.text === 'string') return { type: 'text', text: part.text };
  if (part.type === 'image_url' && isObject(part.image_url)) {
    const url = part.image_url.url;
    if (typeof url !== 'string' || !DATA_IMAGE.test(url)) throw new BadRequest('Images must be base64 data URLs');
    return { type: 'image_url', image_url: { url } };
  }
  if (part.type === 'input_audio' && isObject(part.input_audio)) {
    const { data, format } = part.input_audio;
    if (typeof data !== 'string' || !BASE64.test(data) || (format !== 'wav' && format !== 'mp3')) {
      throw new BadRequest('Audio must be inline base64 wav or mp3');
    }
    return { type: 'input_audio', input_audio: { data, format } };
  }
  throw new BadRequest('Unsupported content part');
}

function cleanContent(content: unknown): string | Json[] {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map(cleanPart);
  throw new BadRequest('Message content must be text or a list of parts');
}

const textOf = (content: string | Json[]) =>
  typeof content === 'string' ? content : content.map((p) => (typeof p.text === 'string' ? p.text : '')).join('\n');

export function buildMessages(input: unknown, maxMessages: number): Json[] {
  if (!Array.isArray(input) || input.length === 0) throw new BadRequest('"messages" must be a non-empty list');
  if (input.length > maxMessages) throw new BadRequest(`Too many messages (limit ${maxMessages})`);

  const system: string[] = [CORE_PROMPT];
  const rest: Json[] = [];

  for (const message of input) {
    if (!isObject(message)) throw new BadRequest('Invalid message');
    const { role } = message;
    if (role === 'system' || role === 'developer') {
      const text = textOf(cleanContent(message.content)).trim();
      if (text) system.push(text);
    } else if (role === 'user') {
      rest.push({ role, content: cleanContent(message.content) });
    } else if (role === 'assistant') {
      const out: Json = { role, content: message.content == null ? '' : cleanContent(message.content) };
      if (typeof message.reasoning_content === 'string') out.reasoning_content = message.reasoning_content;
      if (Array.isArray(message.tool_calls) && message.tool_calls.length) out.tool_calls = message.tool_calls;
      rest.push(out);
    } else if (role === 'tool') {
      if (typeof message.tool_call_id !== 'string') throw new BadRequest('Tool messages need tool_call_id');
      rest.push({ role, tool_call_id: message.tool_call_id, content: cleanContent(message.content) });
    } else {
      throw new BadRequest('Unknown message role');
    }
  }
  // One system message: many chat templates (Qwen among them) reject a second one.
  return [{ role: 'system', content: system.join('\n\n') }, ...rest];
}

// Anything not listed here never reaches llama-server.
const PASSTHROUGH = [
  'temperature', 'top_p', 'top_k', 'min_p', 'typical_p', 'repeat_penalty', 'repeat_last_n',
  'presence_penalty', 'frequency_penalty', 'seed', 'stop', 'response_format',
  'dynatemp_range', 'dynatemp_exponent', 'xtc_probability', 'xtc_threshold',
  'dry_multiplier', 'dry_base', 'dry_allowed_length', 'dry_penalty_last_n',
  'mirostat', 'mirostat_tau', 'mirostat_eta', 'tools', 'tool_choice', 'parallel_tool_calls',
  'cache_prompt', 'timings_per_token',
] as const;

export function buildUpstreamBody(
  input: unknown,
  limits: { maxTokens: number; maxMessages: number },
  model: string | null,
): Json {
  if (!isObject(input)) throw new BadRequest('Body must be a JSON object');
  const body: Json = {};
  for (const key of PASSTHROUGH) if (input[key] !== undefined) body[key] = input[key];

  body.messages = buildMessages(input.messages, limits.maxMessages);
  body.stream = input.stream === true;
  if (body.stream) body.stream_options = { include_usage: true };

  const asked = [input.max_tokens, input.max_completion_tokens, input.n_predict].find(
    (v): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0,
  );
  // 0 is allowed: it only warms the KV cache.
  body.max_tokens = Math.min(asked ?? limits.maxTokens, limits.maxTokens);

  const budget = input.reasoning_budget_tokens;
  if (typeof budget === 'number' && Number.isInteger(budget) && budget >= -1) body.reasoning_budget_tokens = budget;
  if (typeof input.reasoning_effort === 'string') body.reasoning_effort = input.reasoning_effort;
  if (isObject(input.chat_template_kwargs) && typeof input.chat_template_kwargs.enable_thinking === 'boolean') {
    body.chat_template_kwargs = { enable_thinking: input.chat_template_kwargs.enable_thinking };
  }
  body.reasoning_format = 'auto';
  if (model) body.model = model;
  return body;
}

/** The smaller set of fields outside OpenAI-compatible APIs understand. */
export function buildExternalBody(input: unknown, limits: { maxTokens: number; maxMessages: number }, model: string): Json {
  const full = buildUpstreamBody(input, limits, model);
  const body: Json = {};
  for (const key of ['model', 'stream', 'stream_options', 'max_tokens', 'temperature', 'top_p', 'stop', 'seed', 'response_format', 'tools', 'tool_choice']) {
    if (full[key] !== undefined) body[key] = full[key];
  }
  // Some providers reject max_tokens 0 and llama-only message fields.
  if (body.max_tokens === 0) body.max_tokens = 1;
  body.messages = (full.messages as Json[]).map(({ reasoning_content: _, ...message }) => message);
  return body;
}

/** Rebuilds a response object from known fields, so file names and build details cannot leak. */
export function publicResponse(data: unknown, name: string = PUBLIC_MODEL): Json {
  const out: Json = { model: name };
  if (!isObject(data)) return out;
  for (const key of ['id', 'object', 'created', 'choices', 'usage', 'timings']) {
    if (data[key] !== undefined) out[key] = data[key];
  }
  return out;
}

/** llama-server error text can contain paths, so only known cases are passed on. */
export function publicError(status: number, data: unknown): { status: number; message: string } {
  const message = isObject(data) && isObject(data.error) ? String(data.error.message ?? '') : '';
  if (/context/i.test(message) && /(size|exceed|too long)/i.test(message)) {
    return { status: 400, message: 'This conversation is longer than the model context. Start a new chat or shorten it.' };
  }
  if (/image|audio|multimodal/i.test(message)) {
    return { status: 400, message: 'The model cannot read this kind of attachment.' };
  }
  if (status === 503) return { status: 503, message: 'The model is still loading. Try again shortly.' };
  return { status: status >= 400 && status < 500 ? 400 : 502, message: 'The model could not process this request.' };
}

/** Rewrites one line of the server-sent event stream. */
export function publicSseLine(line: string, name: string = PUBLIC_MODEL): string | null {
  if (!line.startsWith('data:')) return line.startsWith(':') || line === '' ? line : null;
  const payload = line.slice(5).trim();
  if (payload === '[DONE]') return 'data: [DONE]';
  try {
    const data: unknown = JSON.parse(payload);
    if (isObject(data) && data.error) {
      return `data: ${JSON.stringify({ error: { message: publicError(500, data).message } })}`;
    }
    return `data: ${JSON.stringify(publicResponse(data, name))}`;
  } catch {
    return null;
  }
}

/** A stand-in for whisper-server (whisper.cpp's HTTP server), used by the tests. */
import { createServer, type Server } from 'node:http';

export interface FakeWhisper {
  server: Server;
  url: string;
  requests: { bytes: number; contentType: string }[];
}

export async function startFakeWhisper(options: { said?: string; status?: number } = {}): Promise<FakeWhisper> {
  const requests: FakeWhisper['requests'] = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    requests.push({ bytes: Buffer.concat(chunks).length, contentType: req.headers['content-type'] ?? '' });
    if (req.url !== '/inference') {
      res.writeHead(404);
      return res.end();
    }
    res.writeHead(options.status ?? 200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ text: options.said ?? 'hello from the fake engine' }));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as { port: number };
  return { server, url: `http://127.0.0.1:${port}`, requests };
}

/**
 * A local proxy the agent's browser is forced through. It resolves names itself and
 * refuses anything that is not a public address, so pages cannot reach this computer or the LAN.
 */
import { lookup } from 'node:dns/promises';
import { createServer, request, type Server } from 'node:http';
import { connect, isIP, type AddressInfo } from 'node:net';
import { isPublicAddress } from '../safefetch.js';

export const rules = { allow: isPublicAddress };

export async function resolveAllowed(host: string): Promise<string> {
  const name = host.replace(/^\[|\]$/g, '');
  const addresses = isIP(name) ? [{ address: name }] : await lookup(name, { all: true });
  if (!addresses.length || !addresses.every((a) => rules.allow(a.address))) throw new Error('blocked');
  return addresses[0]!.address;
}

export async function startProxy(): Promise<{ url: string; server: Server }> {
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '');
      if (url.protocol !== 'http:') throw new Error('blocked');
      const host = await resolveAllowed(url.hostname);
      const upstream = request({ host, port: url.port || 80, path: url.pathname + url.search, method: req.method, headers: req.headers }, (answer) => {
        res.writeHead(answer.statusCode ?? 502, answer.headers);
        answer.pipe(res);
      });
      upstream.on('error', () => res.destroy());
      req.pipe(upstream);
    } catch {
      res.writeHead(403, { 'content-type': 'text/plain' }).end('Blocked by Wolfras AI');
    }
  });
  // HTTPS arrives as CONNECT host:port.
  server.on('connect', async (req, client, head) => {
    client.on('error', () => client.destroy());
    try {
      const target = new URL(`http://${req.url}`);
      const upstream = connect(Number(target.port) || 443, await resolveAllowed(target.hostname), () => {
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        upstream.write(head);
        upstream.pipe(client);
        client.pipe(upstream);
      });
      upstream.on('error', () => client.destroy());
    } catch {
      client.end('HTTP/1.1 403 Forbidden\r\n\r\n');
    }
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, server };
}

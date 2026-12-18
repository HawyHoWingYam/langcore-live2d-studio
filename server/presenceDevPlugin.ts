import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Plugin } from 'vite';
import { isAuthorizedLocalRequest } from './agentDriverCore.ts';
import { touchPresence } from './presenceCore.ts';

const MAX_BODY_BYTES = 1024;

export function createPresenceDevMiddleware({ allowLan = false } = {}) {
  const sessions = new Map<string, number>();
  return (req: IncomingMessage, res: ServerResponse) => {
    res.setHeader('content-type', 'application/json; charset=utf-8');
    res.setHeader('cache-control', 'no-store');
    if (!isAuthorizedLocalRequest(req, allowLan)) {
      res.statusCode = 403;
      res.end(JSON.stringify({ ok: false, error: 'LOCAL_ONLY' }));
      return;
    }
    function respond(id: string) {
      const count = touchPresence(sessions, id, Date.now());
      res.end(JSON.stringify({ count }));
    }
    if (req.method === 'GET') return respond('');
    if (req.method !== 'POST') {
      res.statusCode = 405;
      res.end();
      return;
    }

    const chunks: Buffer[] = [];
    let bytes = 0;
    req.on('data', (chunk: Buffer) => {
      if (bytes > MAX_BODY_BYTES) return;
      bytes += Buffer.byteLength(chunk);
      if (bytes > MAX_BODY_BYTES) {
        res.statusCode = 413;
        res.end(JSON.stringify({ ok: false, error: 'PAYLOAD_TOO_LARGE' }));
        return;
      }
      chunks.push(Buffer.from(chunk));
    });
    req.on('end', () => {
      if (bytes > MAX_BODY_BYTES) return;
      let id = '';
      try {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (typeof body?.id === 'string') id = body.id;
      } catch {
        // Malformed requests can only read the current count.
      }
      respond(id);
    });
  };
}

export function presenceDevPlugin(): Plugin {
  return {
    name: 'studio-presence',
    apply: 'serve',
    configureServer(server) {
      const allowLan = process.env.STUDIO_ALLOW_LAN === '1' || process.env.AGENT_DRIVER_ALLOW_LAN === '1';
      server.middlewares.use('/api/presence', createPresenceDevMiddleware({ allowLan }));
    },
  };
}

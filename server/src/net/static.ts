import { existsSync, readFileSync, statSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';

import { applyPublicCors } from './cors.js';

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

export function createStaticHandler(distDir: string): (req: IncomingMessage, res: ServerResponse) => boolean {
  const root = path.resolve(distDir);
  if (!existsSync(root)) return () => false;
  return (req, res) => {
    const rawPath = new URL(req.url ?? '/', 'http://localhost').pathname;
    if (rawPath === '/healthz') return false;
    if (req.method === 'OPTIONS') {
      applyPublicCors(res);
      res.writeHead(204).end();
      return true;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return false;
    applyPublicCors(res);
    let decoded: string;
    try {
      decoded = decodeURIComponent(rawPath);
    } catch {
      res.writeHead(400).end();
      return true;
    }
    const rel = decoded.replace(/^\/+/, '');
    let target = path.resolve(root, rel || 'index.html');
    if (target !== root && !target.startsWith(root + path.sep)) {
      res.writeHead(403).end();
      return true;
    }
    if (!existsSync(target) || !statSync(target).isFile()) {
      const indexFile = path.join(root, 'index.html');
      if (!existsSync(indexFile)) return false;
      target = indexFile;
    }
    const ext = path.extname(target).toLowerCase();
    const contentType = MIME_TYPES[ext] ?? 'application/octet-stream';
    const body = readFileSync(target);
    res.writeHead(200, { 'content-type': contentType, 'content-length': body.length });
    if (req.method === 'HEAD') res.end();
    else res.end(body);
    return true;
  };
}

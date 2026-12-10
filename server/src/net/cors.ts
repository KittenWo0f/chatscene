import type { IncomingMessage, ServerResponse } from 'node:http';

export interface CorsOptions {
  allowedOrigins?: readonly string[];
  allowSameOrigin?: boolean;
  trustProxy?: boolean;
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

function extractRequestHost(req: IncomingMessage, _trustProxy: boolean): string | null {
  const raw = req.headers['x-forwarded-host'] ?? req.headers.host;
  const val = (Array.isArray(raw) ? raw[0] : raw)?.split(',')[0]?.trim();
  return val || null;
}

function hostWithoutPort(host: string): string {
  if (host.startsWith('[')) {
    const end = host.indexOf(']');
    return end >= 0 ? host.slice(0, end + 1).toLowerCase() : host.toLowerCase();
  }
  return host.split(':')[0]!.toLowerCase();
}

export function isRequestOriginAllowed(origin: string, req: IncomingMessage, opt: CorsOptions = {}): boolean {
  if (opt.allowedOrigins?.includes(origin)) return true;

  let parsedOrigin: URL;
  try {
    parsedOrigin = new URL(origin);
  } catch {
    return false;
  }

  const reqHost = extractRequestHost(req, opt.trustProxy ?? false);
  if (opt.allowSameOrigin !== false && reqHost) {
    if (parsedOrigin.host.toLowerCase() === reqHost.toLowerCase()) return true;
  }

  if (reqHost && LOOPBACK_HOSTS.has(parsedOrigin.hostname.toLowerCase()) && LOOPBACK_HOSTS.has(hostWithoutPort(reqHost))) {
    return true;
  }

  return false;
}

export function applyPublicCors(res: ServerResponse): void {
  res.setHeader('access-control-allow-origin', '*');
  res.setHeader('access-control-allow-methods', 'GET, HEAD, OPTIONS');
  res.setHeader('access-control-max-age', '86400');
}

export function applyAdminCors(
  req: IncomingMessage,
  res: ServerResponse,
  opt: CorsOptions = {},
): { hasOrigin: boolean; allowed: boolean } {
  const rawOrigin = req.headers.origin;
  const origin = typeof rawOrigin === 'string' && rawOrigin.length > 0 ? rawOrigin : null;

  res.setHeader('vary', 'Origin');
  res.setHeader('access-control-allow-methods', 'GET, HEAD, POST, PUT, DELETE, OPTIONS');
  res.setHeader('access-control-allow-headers', 'Authorization, Content-Type');
  res.setHeader('access-control-max-age', '86400');

  if (!origin) return { hasOrigin: false, allowed: true };

  const allowed = isRequestOriginAllowed(origin, req, opt);
  if (allowed) {
    res.setHeader('access-control-allow-origin', origin);
  }
  return { hasOrigin: true, allowed };
}

export function handleAdminPreflight(
  req: IncomingMessage,
  res: ServerResponse,
  cors: { hasOrigin: boolean; allowed: boolean },
): boolean {
  if (req.method !== 'OPTIONS') return false;
  if (cors.hasOrigin && !cors.allowed) {
    res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' }).end('Origin not allowed');
    return true;
  }
  res.writeHead(204).end();
  return true;
}

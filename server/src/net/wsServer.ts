import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer, type WebSocket } from 'ws';
import { PROTOCOL_VERSION, parseClientMessage, type ClientMessage, type ErrorMessage, type HelloMessage, type ServerMessage } from '@chatscene/shared';
import { createBucket, tryConsume, type Bucket } from '../sim/ratelimit.js';

export interface WsServerOptions {
  allowedOrigins: readonly string[];
  allowSameOrigin?: boolean;
  trustProxy: boolean;
  connectionsPerIp: number;
  connectsPerMinPerIp: number;
  hello: () => HelloMessage;
  /** Актуальный снимок для только что подключившегося клиента. */
  currentSnapshot: () => ServerMessage;
  /** История последних сообщений чата для только что подключившегося клиента. */
  currentChatHistory?: () => ServerMessage | null;
  /** Каталог доступных эмоутов для вставки в чат. */
  currentEmoteCatalog?: () => ServerMessage | null;
  /** Каталог беджей Twitch для отображения в чате и карточке пользователя. */
  currentBadgeCatalog?: () => ServerMessage | null;
  /** Дополнительные HTTP-маршруты (/auth/*). Возвращает true, если запрос обработан. */
  httpHandler?: (req: IncomingMessage, res: import('node:http').ServerResponse) => boolean;
  /** Обработка разобранных сообщений клиента. */
  onClientMessage?: (conn: Conn, msg: ClientMessage) => void;
  /** Уведомление об отключении клиента. */
  onClientDisconnect?: (conn: Conn) => void;
}

/** Соединение: отправка и сессия (заполняется после `auth`). */
export interface Conn {
  send(msg: ServerMessage): void;
  session: { userId: string; login: string; name: string } | null;
}

const MAX_BUFFERED = 1_000_000;

/** Определение IP клиента; за прокси берём первый адрес из X-Forwarded-For. */
export function clientIp(req: IncomingMessage, trustProxy: boolean): string {
  if (trustProxy) {
    const xff = req.headers['x-forwarded-for'];
    const first = (Array.isArray(xff) ? xff[0] : xff)?.split(',')[0]?.trim();
    if (first) return first;
  }
  return req.socket.remoteAddress ?? 'unknown';
}

export class SceneServer {
  readonly http: Server;
  private readonly wss = new WebSocketServer({ noServer: true, maxPayload: 4096 });
  private readonly perIp = new Map<string, number>();
  private readonly connectBuckets = new Map<string, Bucket>();
  private heartbeat: NodeJS.Timeout | null = null;
  private cleanup: NodeJS.Timeout | null = null;

  constructor(private readonly opt: WsServerOptions) {
    this.http = createServer((req, res) => {
      if (this.opt.httpHandler?.(req, res)) return;
      if (req.url === '/healthz') {
        res.writeHead(200, { 'content-type': 'text/plain' }).end('ok');
      } else {
        res.writeHead(404).end();
      }
    });
    this.http.on('upgrade', (req, socket, head) => this.onUpgrade(req, socket, head));
  }

  listen(port: number, host = '0.0.0.0'): void {
    this.http.listen(port, host, () => console.log(`[ws] слушаю ${host}:${port}`));
    this.heartbeat = setInterval(() => {
      for (const ws of this.wss.clients) {
        const s = ws as WebSocket & { alive?: boolean };
        if (s.alive === false) {
          ws.terminate();
          continue;
        }
        s.alive = false;
        ws.ping();
      }
    }, 30_000);
    this.cleanup = setInterval(() => {
      const now = Date.now();
      for (const [ip, b] of this.connectBuckets) if (now - b.last > 120_000) this.connectBuckets.delete(ip);
    }, 60_000);
  }

  close(): void {
    if (this.heartbeat) clearInterval(this.heartbeat);
    if (this.cleanup) clearInterval(this.cleanup);
    this.wss.close();
    this.http.close();
  }

  broadcast(msg: ServerMessage): void {
    const data = JSON.stringify(msg);
    for (const ws of this.wss.clients) {
      if (ws.readyState !== ws.OPEN) continue;
      if (ws.bufferedAmount > MAX_BUFFERED) {
        ws.terminate(); // медленный клиент
        continue;
      }
      ws.send(data);
    }
  }

  private reject(socket: Duplex, status: string): void {
    socket.write(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`);
    socket.destroy();
  }

  private originAllowed(origin: string | undefined, req: IncomingMessage): boolean {
    if (origin === undefined) return false;
    if (this.opt.allowedOrigins.includes(origin)) return true;
    if (this.opt.allowSameOrigin) {
      const rawHost = req.headers['x-forwarded-host'] ?? req.headers.host;
      const host = (Array.isArray(rawHost) ? rawHost[0] : rawHost)?.split(',')[0]?.trim();
      if (host) {
        try {
          if (new URL(origin).host === host) return true;
        } catch {
          /* ignore invalid origin */
        }
      }
    }
    return false;
  }

  private onUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    if (!this.originAllowed(req.headers.origin, req)) return this.reject(socket, '403 Forbidden');

    const ip = clientIp(req, this.opt.trustProxy);
    let bucket = this.connectBuckets.get(ip);
    if (!bucket) {
      bucket = createBucket(this.opt.connectsPerMinPerIp, this.opt.connectsPerMinPerIp / 60, Date.now());
      this.connectBuckets.set(ip, bucket);
    }
    if (!tryConsume(bucket, Date.now())) return this.reject(socket, '429 Too Many Requests');
    if ((this.perIp.get(ip) ?? 0) >= this.opt.connectionsPerIp) return this.reject(socket, '429 Too Many Requests');

    this.wss.handleUpgrade(req, socket, head, (ws) => this.onConnection(ws, ip));
  }

  private onConnection(ws: WebSocket & { alive?: boolean }, ip: string): void {
    this.perIp.set(ip, (this.perIp.get(ip) ?? 0) + 1);
    ws.alive = true;
    ws.on('pong', () => (ws.alive = true));

    // Защита от флуда по WebSocket с достаточным запасом под ходьбу, снежки и чат.
    const inbound = createBucket(60, 15, Date.now());
    const conn: Conn = { send: (m) => ws.readyState === ws.OPEN && ws.send(JSON.stringify(m)), session: null };
    ws.on('message', (data, isBinary) => {
      if (!tryConsume(inbound, Date.now())) {
        const err: ErrorMessage = { type: 'error', code: 'rate_limit', message: 'Слишком много сообщений' };
        ws.send(JSON.stringify(err));
        ws.close(1008, 'rate limit');
        return;
      }
      if (isBinary) return;
      const msg = parseClientMessage(data.toString());
      if (!msg) return conn.send({ type: 'error', code: 'protocol', message: 'Неверное сообщение' });
      this.opt.onClientMessage?.(conn, msg);
    });
    ws.on('close', () => {
      const n = (this.perIp.get(ip) ?? 1) - 1;
      if (n <= 0) this.perIp.delete(ip);
      else this.perIp.set(ip, n);
      this.opt.onClientDisconnect?.(conn);
    });
    ws.on('error', () => ws.terminate());

    ws.send(JSON.stringify({ ...this.opt.hello(), protocol: PROTOCOL_VERSION }));
    ws.send(JSON.stringify(this.opt.currentSnapshot()));
    const chatHist = this.opt.currentChatHistory?.();
    if (chatHist) ws.send(JSON.stringify(chatHist));
    const emoteCatalog = this.opt.currentEmoteCatalog?.();
    if (emoteCatalog) ws.send(JSON.stringify(emoteCatalog));
    const badgeCatalog = this.opt.currentBadgeCatalog?.();
    if (badgeCatalog) ws.send(JSON.stringify(badgeCatalog));
  }
}

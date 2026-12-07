import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { SceneServer } from '../src/net/wsServer.js';

let server: SceneServer | null = null;
afterEach(() => {
  server?.close();
  server = null;
});

function start(over: Partial<ConstructorParameters<typeof SceneServer>[0]> = {}): Promise<number> {
  server = new SceneServer({
    allowedOrigins: ['https://ok.github.io'],
    trustProxy: false,
    connectionsPerIp: 2,
    connectsPerMinPerIp: 100,
    hello: () => ({ type: 'hello', protocol: 1, location: 'town', tickMs: 200 }),
    currentSnapshot: () => ({ type: 'snapshot', t: 1, characters: [] }),
    ...over,
  });
  server.listen(0);
  return new Promise((resolve) => server!.http.once('listening', () => resolve((server!.http.address() as AddressInfo).port)));
}

function open(port: number, origin?: string): Promise<{ ws: WebSocket; msgs: string[] } | number> {
  return new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`, origin ? { origin } : {});
    const msgs: string[] = [];
    ws.on('message', (d) => {
      msgs.push(d.toString());
      if (msgs.length === 2) resolve({ ws, msgs });
    });
    ws.on('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0));
    ws.on('error', () => undefined);
  });
}

describe('SceneServer', () => {
  it('принимает разрешённый Origin и шлёт hello + snapshot', async () => {
    const port = await start();
    const r = await open(port, 'https://ok.github.io');
    expect(typeof r).toBe('object');
    const { ws, msgs } = r as { ws: WebSocket; msgs: string[] };
    expect(JSON.parse(msgs[0]!)).toMatchObject({ type: 'hello', location: 'town' });
    expect(JSON.parse(msgs[1]!)).toMatchObject({ type: 'snapshot' });
    ws.close();
  });

  it('отклоняет чужой Origin и подключение без Origin', async () => {
    const port = await start();
    expect(await open(port, 'https://evil.example')).toBe(403);
    expect(await open(port)).toBe(403);
  });

  it('ограничивает число подключений с одного IP', async () => {
    const port = await start();
    const a = (await open(port, 'https://ok.github.io')) as { ws: WebSocket };
    const b = (await open(port, 'https://ok.github.io')) as { ws: WebSocket };
    expect(await open(port, 'https://ok.github.io')).toBe(429);
    a.ws.close();
    b.ws.close();
  });

  it('шлёт chatHistory при подключении, если передан currentChatHistory', async () => {
    const port = await start({
      currentChatHistory: () => ({
        type: 'chatHistory',
        messages: [{ id: 'cm1', userId: '1', name: 'Alice', text: 'привет', ts: 1000 }],
      }),
    });
    const msgs = await new Promise<string[]>((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}`, { origin: 'https://ok.github.io' });
      const buf: string[] = [];
      ws.on('message', (d) => {
        buf.push(d.toString());
        if (buf.length === 3) {
          ws.close();
          resolve(buf);
        }
      });
    });
    expect(JSON.parse(msgs[2]!)).toMatchObject({
      type: 'chatHistory',
      messages: [{ id: 'cm1', userId: '1', name: 'Alice', text: 'привет', ts: 1000 }],
    });
  });

  it('не отключает при обычной активной игре (движение и снежки)', async () => {
    let received = 0;
    const port = await start({ onClientMessage: () => received++ });
    const r = await open(port, 'https://ok.github.io');
    const { ws } = r as { ws: WebSocket };
    let closed = false;
    ws.on('close', () => (closed = true));

    for (let i = 0; i < 25; i++) {
      ws.send(JSON.stringify({ type: 'snowball', x: 50 + i, y: 50 }));
    }
    await new Promise((res) => setTimeout(res, 80));
    expect(closed).toBe(false);
    expect(received).toBe(25);
    ws.close();
  });
});

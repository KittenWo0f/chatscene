import { EventEmitter } from 'node:events';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createEmoteProxyHandler, type EmoteProxyHandler } from '../src/emotes/http.js';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'chatscene-emote-cache-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

interface ReqResult {
  handled: boolean;
  status: number;
  headers: Record<string, string>;
  body: Buffer;
}

function sendReq(
  handler: EmoteProxyHandler,
  url: string,
  headers: Record<string, string> = {},
  remoteAddress = '127.0.0.1',
): Promise<ReqResult> {
  return new Promise((resolve) => {
    const resHeaders: Record<string, string> = {};
    const chunks: Buffer[] = [];
    let status = 200;
    let done = false;
    const res = new EventEmitter() as unknown as ServerResponse & {
      writeHead: (code: number, h?: Record<string, string | number>) => ServerResponse;
      end: (b?: Buffer | string) => ServerResponse;
      headersSent: boolean;
    };
    res.headersSent = false;
    res.setHeader = ((k: string, v: string | number | readonly string[]) => {
      resHeaders[k.toLowerCase()] = String(v);
      return res;
    }) as ServerResponse['setHeader'];
    res.writeHead = (code, h) => {
      status = code;
      res.headersSent = true;
      if (h) for (const [k, v] of Object.entries(h)) resHeaders[k.toLowerCase()] = String(v);
      return res;
    };
    res.end = (b) => {
      if (b !== undefined) chunks.push(Buffer.isBuffer(b) ? b : Buffer.from(b));
      if (!done) {
        done = true;
        resolve({ handled: true, status, headers: resHeaders, body: Buffer.concat(chunks) });
      }
      return res;
    };
    const req = {
      method: 'GET',
      url,
      headers,
      socket: { remoteAddress },
    } as unknown as IncomingMessage;
    const handled = handler(req, res);
    if (!handled) resolve({ handled: false, status: 0, headers: {}, body: Buffer.alloc(0) });
  });
}

const emoteUrl = (id: string) => `https://cdn.betterttv.net/emote/${id}/1x.webp`;
const proxyPath = (id: string) => '/emote?u=' + encodeURIComponent(emoteUrl(id));

describe('createEmoteProxyHandler: дисковый кэш, ETag и защита от нагрузки', () => {
  it('отдаёт ETag, отвечает 304 по If-None-Match и переживает перезапуск с диска', async () => {
    const dir = makeTempDir();
    let fetches = 0;
    const payload = Uint8Array.from([1, 2, 3, 4, 5]);
    const fake = (async () => {
      fetches++;
      return new Response(payload, {
        status: 200,
        headers: { 'content-type': 'image/webp', etag: '"up-1"' },
      });
    }) as unknown as typeof fetch;

    const h1 = createEmoteProxyHandler({ cacheDir: dir, fetchFn: fake, ttlMs: 3_600_000 });
    const r1 = await sendReq(h1, proxyPath('abc1'));
    await h1.flush();

    expect(r1.status).toBe(200);
    expect(r1.headers['etag']).toBeTruthy();
    expect(r1.headers['cache-control']).toContain('max-age=3600');
    expect(r1.headers['access-control-expose-headers']).toBe('ETag');
    expect([...r1.body]).toEqual([1, 2, 3, 4, 5]);
    expect(fetches).toBe(1);

    // Повторный запрос с тем же ETag получает 304 без тела
    const r304 = await sendReq(h1, proxyPath('abc1'), { 'if-none-match': r1.headers['etag']! });
    expect(r304.status).toBe(304);
    expect(r304.body.length).toBe(0);
    expect(fetches).toBe(1);

    // Новый экземпляр сервера читает с диска без запроса к CDN
    const h2 = createEmoteProxyHandler({
      cacheDir: dir,
      fetchFn: (async () => {
        throw new Error('CDN не должен вызываться');
      }) as unknown as typeof fetch,
      ttlMs: 3_600_000,
    });
    const r2 = await sendReq(h2, proxyPath('abc1'));
    expect(r2.status).toBe(200);
    expect(r2.headers['etag']).toBe(r1.headers['etag']);
    expect([...r2.body]).toEqual([1, 2, 3, 4, 5]);
  });

  it('обновляет изменённый смайл через 1 час (stale-while-revalidate + If-None-Match)', async () => {
    const dir = makeTempDir();
    let now = 1_000_000;
    let version = 1;
    const seenIfNoneMatch: Array<string | null> = [];

    const fake = (async (_url: string, init?: RequestInit) => {
      const hdrs = new Headers(init?.headers);
      seenIfNoneMatch.push(hdrs.get('if-none-match'));
      if (version === 1) {
        return new Response(Uint8Array.from([10, 10, 10]), {
          status: 200,
          headers: { 'content-type': 'image/webp', etag: '"up-v1"' },
        });
      }
      if (version === 2) {
        return new Response(null, { status: 304, headers: { etag: '"up-v1"' } });
      }
      return new Response(Uint8Array.from([20, 20, 20, 20]), {
        status: 200,
        headers: { 'content-type': 'image/webp', etag: '"up-v2"' },
      });
    }) as unknown as typeof fetch;

    const h = createEmoteProxyHandler({ cacheDir: dir, fetchFn: fake, ttlMs: 3_600_000, now: () => now });
    const first = await sendReq(h, proxyPath('upd1'));
    await h.flush();
    expect([...first.body]).toEqual([10, 10, 10]);

    // Спустя 1 час — CDN отвечает 304 (смайл не изменился)
    version = 2;
    now += 3_600_000 + 1;
    const stale1 = await sendReq(h, proxyPath('upd1'));
    expect([...stale1.body]).toEqual([10, 10, 10]);
    await new Promise((r) => setTimeout(r, 20));
    await h.flush();
    expect(seenIfNoneMatch[1]).toBe('"up-v1"');

    // Спустя ещё 1 час — CDN отдаёт обновлённую картинку
    version = 3;
    now += 3_600_000 + 1;
    const stale2 = await sendReq(h, proxyPath('upd1'));
    expect([...stale2.body]).toEqual([10, 10, 10]);
    await new Promise((r) => setTimeout(r, 20));
    await h.flush();

    // Клиент со старым ETag получает 200 с новым файлом и новым ETag
    const updated = await sendReq(h, proxyPath('upd1'), { 'if-none-match': first.headers['etag']! });
    expect(updated.status).toBe(200);
    expect(updated.headers['etag']).not.toBe(first.headers['etag']);
    expect([...updated.body]).toEqual([20, 20, 20, 20]);
  });

  it('вытесняет редко используемые файлы с диска при превышении лимита maxDiskBytes', async () => {
    const dir = makeTempDir();
    let now = 1000;
    const fake = (async (url: string) => {
      const byte = url.includes('e1') ? 1 : url.includes('e2') ? 2 : 3;
      return new Response(new Uint8Array(60).fill(byte), {
        status: 200,
        headers: { 'content-type': 'image/webp' },
      });
    }) as unknown as typeof fetch;

    const h = createEmoteProxyHandler({ cacheDir: dir, fetchFn: fake, maxDiskBytes: 130, maxMemoryBytes: 0, now: () => now });
    await sendReq(h, proxyPath('e1'));
    now += 10;
    await sendReq(h, proxyPath('e2'));
    now += 10;
    // Обращаемся к e1, чтобы сделать его свежее e2
    await sendReq(h, proxyPath('e1'));
    now += 10;
    // Записываем e3 — должен вытесниться e2 (самый старый по lastAccess)
    await sendReq(h, proxyPath('e3'));
    await h.flush();

    const bins = readdirSync(dir).filter((f) => f.endsWith('.bin'));
    expect(bins.length).toBe(2);

    // Повторная загрузка e1 и e3 не должна звать CDN, а e2 снова пойдёт в сеть
    let refetchUrls: string[] = [];
    const hCheck = createEmoteProxyHandler({
      cacheDir: dir,
      fetchFn: (async (url: string) => {
        refetchUrls.push(url);
        return new Response(new Uint8Array(60).fill(9), { status: 200, headers: { 'content-type': 'image/webp' } });
      }) as unknown as typeof fetch,
      maxDiskBytes: 130,
      now: () => now,
    });
    expect([...(await sendReq(hCheck, proxyPath('e1'))).body][0]).toBe(1);
    expect([...(await sendReq(hCheck, proxyPath('e3'))).body][0]).toBe(3);
    expect(refetchUrls).toHaveLength(0);
    expect([...(await sendReq(hCheck, proxyPath('e2'))).body][0]).toBe(9);
    expect(refetchUrls).toHaveLength(1);
  });

  it('дедуплицирует параллельные запросы (singleflight) и кэширует ошибки CDN', async () => {
    let calls = 0;
    const fake = (async (url: string) => {
      calls++;
      await new Promise((r) => setTimeout(r, 25));
      if (url.includes('missing')) return new Response('', { status: 404 });
      return new Response(Uint8Array.from([7, 8, 9]), { status: 200, headers: { 'content-type': 'image/png' } });
    }) as unknown as typeof fetch;

    const h = createEmoteProxyHandler({ fetchFn: fake, negativeTtlMs: 60_000 });
    const results = await Promise.all(
      Array.from({ length: 8 }, () => sendReq(h, proxyPath('same1'))),
    );
    expect(calls).toBe(1);
    expect(results.every((r) => r.status === 200 && r.body.length === 3)).toBe(true);

    // Ошибка 404 кэшируется
    const miss1 = await sendReq(h, proxyPath('missing'));
    const miss2 = await sendReq(h, proxyPath('missing'));
    expect(miss1.status).toBe(404);
    expect(miss2.status).toBe(404);
    expect(calls).toBe(2);
  });

  it('ограничивает число промахов с одного IP и параллельные запросы к CDN', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const fake = (async () => {
      await gate;
      return new Response(Uint8Array.from([1, 2]), { status: 200, headers: { 'content-type': 'image/png' } });
    }) as unknown as typeof fetch;

    const h = createEmoteProxyHandler({
      fetchFn: fake,
      maxConcurrentUpstream: 1,
      missRateBurst: 2,
      missRatePerSec: 0.01,
    });

    const p1 = sendReq(h, proxyPath('slow1'), {}, '10.0.0.1');
    const busy = await sendReq(h, proxyPath('slow2'), {}, '10.0.0.2');
    expect(busy.status).toBe(503);

    release();
    expect((await p1).status).toBe(200);

    // Тот же IP сжёг 1 токен на slow1, второй — на ip2, третий промах получает 429
    expect((await sendReq(h, proxyPath('ip2'), {}, '10.0.0.1')).status).toBe(200);
    expect((await sendReq(h, proxyPath('ip3'), {}, '10.0.0.1')).status).toBe(429);
    // Но попадание в кэш для того же IP всё равно отдаётся 200
    expect((await sendReq(h, proxyPath('slow1'), {}, '10.0.0.1')).status).toBe(200);
  });
});

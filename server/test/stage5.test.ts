import { EventEmitter } from 'node:events';
import { readdirSync, readFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { describe, expect, it } from 'vitest';
import { isAllowedEmoteUrl, parseClientMessage, twitchEmoteUrl, validateLocation, type Location, type ServerMessage } from '@chatscene/shared';
import { createSessionToken } from '../src/auth/token.js';
import { createEmoteProxyHandler } from '../src/emotes/http.js';
import { ThirdPartyEmotes } from '../src/emotes/providers.js';
import { ClientHandler, type Conn } from '../src/net/clientHandler.js';
import { parseEmoteOffsets } from '../src/net/twitch.js';
import { buildBubble } from '../src/sim/bubbles.js';
import { Store } from '../src/store/store.js';
import { makeWorld, run, say, town } from './helpers.js';

const T = (id: string) => twitchEmoteUrl(id)!;

describe('buildBubble', () => {
  it('эмоуты Twitch: позиции пересчитываются после чистки пробелов', () => {
    const b = buildBubble('  hi   Kappa  yo', [{ start: 7, end: 11, url: T('25') }], 50);
    expect(b.text).toBe('hi Kappa yo');
    expect(b.emotes).toEqual([{ s: 3, l: 5, u: T('25') }]);
  });
  it('кодпоинты: эмодзи считается одним символом', () => {
    const b = buildBubble('😀 Kappa', [{ start: 2, end: 6, url: T('25') }], 50);
    expect(b.emotes[0]).toMatchObject({ s: 2, l: 5 });
  });
  it('отбрасывает пересечения, выход за границы и чужие хосты', () => {
    const b = buildBubble('abcdef', [
      { start: 0, end: 2, url: T('1') },
      { start: 1, end: 3, url: T('2') },
      { start: 4, end: 99, url: T('3') },
      { start: 3, end: 4, url: 'https://evil.example/x.png' },
    ], 50);
    expect(b.emotes).toEqual([{ s: 0, l: 3, u: T('1') }]);
  });
  it('сторонние эмоуты ищутся по целым словам и не перекрывают эмоуты Twitch', () => {
    const words = new Map([['PogU', 'https://cdn.7tv.app/emote/abc/1x.webp']]);
    const b = buildBubble('PogU xPogU PogU', [], 50, words);
    expect(b.emotes.map((e) => e.s)).toEqual([0, 11]);
    const b2 = buildBubble('PogU', [{ start: 0, end: 3, url: T('9') }], 50, words);
    expect(b2.emotes).toEqual([{ s: 0, l: 4, u: T('9') }]);
  });
  it('обрезка не разрезает эмоут', () => {
    const b = buildBubble('aaaa Kappa', [{ start: 5, end: 9, url: T('25') }], 8);
    expect(b.text).toBe('aaaa…');
    expect(b.emotes).toEqual([]);
    const ok = buildBubble('aa Kappa b', [{ start: 3, end: 7, url: T('25') }], 10);
    expect(ok.text).toBe('aa Kappa b');
  });
});

describe('эмоуты: URL и теги', () => {
  it('URL Twitch строится только из безопасного id; хосты в белом списке', () => {
    expect(twitchEmoteUrl('emotesv2_abc123')).toContain('static-cdn.jtvnw.net');
    expect(twitchEmoteUrl('emotesv2_abc-123')).toContain('static-cdn.jtvnw.net');
    expect(twitchEmoteUrl('../x')).toBeNull();
    expect(isAllowedEmoteUrl(T('25'))).toBe(true);
    expect(isAllowedEmoteUrl('http://cdn.7tv.app/x')).toBe(false);
    expect(isAllowedEmoteUrl('https://cdn.7tv.app.evil.io/x')).toBe(false);
  });
  it('parseEmoteOffsets разбирает диапазоны и пропускает мусор', () => {
    const r = parseEmoteOffsets(new Map([['25', ['0-4', '10-14', 'x']], ['bad/id', ['0-1']]]));
    expect(r.map((x) => [x.start, x.end])).toEqual([[0, 4], [10, 14]]);
  });
});

describe('ThirdPartyEmotes', () => {
  it('собирает 7TV и BTTV; канал перекрывает глобальные; сбой источника не ломает остальные', async () => {
    const urls: string[] = [];
    const fake = (async (url: string) => {
      urls.push(url);
      const json = (v: unknown) => new Response(JSON.stringify(v));
      if (url.includes('betterttv.net/3/cached/emotes/global')) return json([{ id: 'b1', code: 'Same' }]);
      if (url.includes('betterttv.net/3/cached/users')) return json({ channelEmotes: [{ id: 'b2', code: 'Same' }], sharedEmotes: [{ id: 'b3', code: 'Shared' }] });
      if (url.includes('emote-sets/global')) return new Response('', { status: 500 });
      if (url.includes('7tv.io/v3/users/twitch/123')) return json({ emote_set: { emotes: [{ id: 'S1', name: 'Seven' }, { id: '../x', name: 'Bad' }] } });
      return new Response('', { status: 404 });
    }) as unknown as typeof fetch;
    const p = new ThirdPartyEmotes({ seventv: true, bttv: true, fetchFn: fake });
    await p.setChannelId('123');
    expect(p.words.get('Same')).toBe('https://cdn.betterttv.net/emote/b2/1x.webp');
    expect(p.words.get('Shared')).toContain('b3');
    expect(p.words.get('Seven')).toBe('https://cdn.7tv.app/emote/S1/1x.webp');
    expect(p.words.has('Bad')).toBe(false);
    const before = urls.length;
    await p.setChannelId('123'); // тот же канал — повторных запросов нет
    expect(urls.length).toBe(before);
  });
  it('параллельный setChannelId дожидается загрузки и 404 канала не ломает глобальные', async () => {
    let chCalls = 0;
    const fake = (async (url: string) => {
      if (url.includes('betterttv.net/3/cached/emotes/global')) return new Response(JSON.stringify([{ id: 'g1', code: 'G1' }]));
      if (url.includes('betterttv.net/3/cached/users')) {
        chCalls++;
        await new Promise((r) => setTimeout(r, 15));
        return new Response('', { status: 404 });
      }
      return new Response(JSON.stringify({ emotes: [] }));
    }) as unknown as typeof fetch;
    const p = new ThirdPartyEmotes({ seventv: false, bttv: true, fetchFn: fake });
    await Promise.all([p.setChannelId('555'), p.setChannelId('555')]);
    expect(chCalls).toBe(1);
    expect(p.words.get('G1')).toBe('https://cdn.betterttv.net/emote/g1/1x.webp');
  });
  it('выключенные источники не запрашиваются', async () => {
    let calls = 0;
    const p = new ThirdPartyEmotes({ seventv: false, bttv: false, fetchFn: (async () => (calls++, new Response('[]'))) as unknown as typeof fetch });
    await p.setChannelId('1');
    expect(calls).toBe(0);
  });
});

describe('createEmoteProxyHandler', () => {
  const runReq = (
    handler: (req: IncomingMessage, res: ServerResponse) => boolean,
    method: string,
    url: string,
  ): Promise<{ handled: boolean; status: number; headers: Record<string, string>; body: Buffer }> =>
    new Promise((resolve) => {
      const headers: Record<string, string> = {};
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
        headers[k.toLowerCase()] = String(v);
        return res;
      }) as ServerResponse['setHeader'];
      res.writeHead = (code, h) => {
        status = code;
        res.headersSent = true;
        if (h) for (const [k, v] of Object.entries(h)) headers[k.toLowerCase()] = String(v);
        return res;
      };
      res.end = (b) => {
        if (b !== undefined) chunks.push(Buffer.isBuffer(b) ? b : Buffer.from(b));
        if (!done) {
          done = true;
          resolve({ handled: true, status, headers, body: Buffer.concat(chunks) });
        }
        return res;
      };
      const req = { method, url } as IncomingMessage;
      const handled = handler(req, res);
      if (!handled) resolve({ handled: false, status: 0, headers: {}, body: Buffer.alloc(0) });
    });

  it('проксирует разрешённый CDN с CORS и кэшем, отклоняет чужие URL', async () => {
    let fetches = 0;
    const fake = (async () => {
      fetches++;
      return new Response(Uint8Array.from([1, 2, 3, 4]), { status: 200, headers: { 'content-type': 'image/webp' } });
    }) as unknown as typeof fetch;
    const h = createEmoteProxyHandler({ fetchFn: fake });

    const miss = await runReq(h, 'GET', '/other');
    expect(miss.handled).toBe(false);

    const bad = await runReq(h, 'GET', '/emote?u=' + encodeURIComponent('https://evil.example/a.png'));
    expect(bad.status).toBe(400);

    const ok1 = await runReq(h, 'GET', '/emote?u=' + encodeURIComponent('https://cdn.betterttv.net/emote/abc/1x.webp'));
    expect(ok1.status).toBe(200);
    expect(ok1.headers['access-control-allow-origin']).toBe('*');
    expect(ok1.headers['content-type']).toBe('image/webp');
    expect([...ok1.body]).toEqual([1, 2, 3, 4]);

    const ok2 = await runReq(h, 'GET', '/emote?u=' + encodeURIComponent('https://cdn.betterttv.net/emote/abc/1x.webp'));
    expect(ok2.status).toBe(200);
    expect(fetches).toBe(1);
  });
});

describe('World: эмоуты и смена локации', () => {
  it('эмоуты попадают в снимок только вместе с активным облачком', () => {
    const w = makeWorld({ bubbleMaxChars: 50, wordEmotes: () => new Map([['PogU', 'https://cdn.7tv.app/emote/a/1x.webp']]) });
    w.onChat({ userId: '1', login: 'u1', displayName: 'U1', text: 'hi Kappa PogU', emotes: [{ start: 3, end: 7, url: T('25') }], now: 0 });
    expect(w.snapshot()[0]!.be).toBeUndefined();
    w.tick(0);
    expect(w.snapshot()[0]!.be).toEqual([
      { s: 3, l: 5, u: T('25') },
      { s: 9, l: 4, u: 'https://cdn.7tv.app/emote/a/1x.webp' },
    ]);
  });

  const park = JSON.parse(readFileSync(new URL('../../shared/locations/park.json', import.meta.url), 'utf8')) as Location;
  it('setLocation: все у входа новой локации, затем расходятся по её точкам; группы собираются заново', () => {
    const w = makeWorld({ groupRebalanceMs: 1000 });
    for (const id of ['1', '2']) say(w, id, 'x', 0);
    say(w, '1', '@user2', 100);
    let t = run(w, 100, 15_000);
    expect(w.groupMembers()).toHaveLength(1);
    w.setLocation(park);
    expect(w.locationId).toBe('park');
    expect(w.groupMembers()).toEqual([]);
    for (const c of w.snapshot()) expect([c.x, c.y]).toEqual([park.entrance.x, park.entrance.y]);
    t = run(w, t, 30_000);
    expect(w.groupMembers()).toEqual([['1', '2']]);
    const first = w.snapshot()[0]!;
    expect(first.x).toBeGreaterThan(park.entrance.x + 20);
  });
  it('все локации в shared/locations корректны', () => {
    const dir = new URL('../../shared/locations/', import.meta.url);
    const files = readdirSync(dir).filter((f) => f.endsWith('.json'));
    expect(files.length).toBeGreaterThanOrEqual(2);
    for (const f of files) {
      const loc = JSON.parse(readFileSync(new URL(f, dir), 'utf8')) as Location;
      expect(validateLocation(loc), f).toEqual([]);
      expect(loc.id).toBe(f.replace('.json', ''));
    }
    expect(town.id).toBe('town');
  });
});

describe('админ: смена локации и настройки', () => {
  const secret = 'z'.repeat(32);
  it('только админ; неизвестная локация отклоняется; выбор сохраняется', async () => {
    const store = new Store(':memory:');
    let cur = 'town';
    const h = new ClientHandler({
      store,
      catalog: { defaults: ['p1'], selectable: ['p1'], private: [], bot: 'robot' },
      adminIds: new Set(['1']),
      sessionSecret: secret,
      applySkin: () => undefined,
      locations: { ids: ['town', 'park'], current: () => cur, switchTo: (id) => ((cur = id), store.setSetting('location', id)) },
      now: () => 1000,
    });
    const mk = (uid: string) => {
      const out: ServerMessage[] = [];
      const conn: Conn = { send: (m) => out.push(m), session: null };
      h.handle(conn, { type: 'auth', token: createSessionToken({ uid, login: 'u', name: 'U' }, secret, 1000, 60_000) });
      return { conn, out };
    };
    const user = mk('2');
    await h.handle(user.conn, { type: 'admin', target: { login: 'x' }, action: { kind: 'setLocation', location: 'park' } });
    expect(user.out.at(-1)).toMatchObject({ code: 'forbidden' });
    expect(cur).toBe('town');

    const admin = mk('1');
    expect(admin.out[1]).toMatchObject({ type: 'adminState', locations: ['town', 'park'], location: 'town' });
    await h.handle(admin.conn, { type: 'admin', target: { login: 'x' }, action: { kind: 'setLocation', location: '../etc' } });
    expect(admin.out.filter((m) => m.type === 'adminResult').at(-1)).toMatchObject({ ok: false });
    await h.handle(admin.conn, { type: 'admin', target: { login: 'x' }, action: { kind: 'setLocation', location: 'park' } });
    expect(cur).toBe('park');
    expect(store.getSetting('location')).toBe('park');
    expect(admin.out.at(-1)).toMatchObject({ type: 'adminState', location: 'park' });
  });
  it('разбор setLocation', () => {
    expect(parseClientMessage(JSON.stringify({ type: 'admin', target: { login: 'a' }, action: { kind: 'setLocation', location: 'park' } }))).not.toBeNull();
    expect(parseClientMessage(JSON.stringify({ type: 'admin', target: { login: 'a' }, action: { kind: 'setLocation', location: '../x' } }))).toBeNull();
  });
});

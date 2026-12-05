import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { createAuthHandler } from '../src/auth/http.js';
import { createSessionToken, createState, safeReturnUrl, verifySessionToken, verifyState } from '../src/auth/token.js';

const S = 'secret-secret-secret';

describe('токены', () => {
  it('сессия: подпись, срок, подделка', () => {
    const t = createSessionToken({ uid: '1', login: 'a', name: 'A' }, S, 1000, 5000);
    expect(verifySessionToken(t, S, 2000)).toMatchObject({ uid: '1', login: 'a' });
    expect(verifySessionToken(t, S, 7000)).toBeNull(); // просрочен
    expect(verifySessionToken(t, 'other', 2000)).toBeNull(); // другой секрет
    const [body, sig] = t.split('.');
    const forged = Buffer.from(JSON.stringify({ uid: '999', login: 'a', name: 'A', exp: 9e12 })).toString('base64url');
    expect(verifySessionToken(`${forged}.${sig}`, S, 2000)).toBeNull();
    expect(verifySessionToken(`${body}.`, S, 2000)).toBeNull();
    expect(verifySessionToken('мусор', S, 2000)).toBeNull();
  });
  it('state: срок 10 минут', () => {
    const st = createState('https://x.github.io/app/', S, 0);
    expect(verifyState(st, S, 1000)?.ret).toBe('https://x.github.io/app/');
    expect(verifyState(st, S, 11 * 60_000)).toBeNull();
  });
  it('safeReturnUrl пропускает только разрешённые origin', () => {
    const allowed = ['https://x.github.io'];
    expect(safeReturnUrl('https://x.github.io/app/?a=1#h', allowed)).toBe('https://x.github.io/app/?a=1');
    expect(safeReturnUrl('https://evil.io/', allowed)).toBeNull();
    expect(safeReturnUrl('https://x.github.io.evil.io/', allowed)).toBeNull();
    expect(safeReturnUrl('javascript:alert(1)', allowed)).toBeNull();
  });
});

describe('HTTP-вход', () => {
  let srv: Server | null = null;
  afterEach(() => srv?.close());

  async function start(): Promise<string> {
    const h = createAuthHandler({
      clientId: 'cid',
      clientSecret: 'csec',
      sessionSecret: S,
      publicUrl: 'https://srv.example',
      allowedOrigins: ['https://x.github.io'],
      sessionTtlMs: 60_000,
      fetchUser: async (code) => {
        if (code !== 'good') throw new Error('bad code');
        return { id: '42', login: 'viewer', displayName: 'Viewer' };
      },
    });
    srv = createServer((req, res) => {
      if (!h(req, res)) res.writeHead(404).end();
    });
    await new Promise<void>((r) => srv!.listen(0, r));
    return `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  }
  const get = (url: string) => fetch(url, { redirect: 'manual' });

  it('login → редирект на Twitch без scope, чужой return отклоняется', async () => {
    const base = await start();
    const r = await get(`${base}/auth/login?return=${encodeURIComponent('https://x.github.io/app/')}`);
    expect(r.status).toBe(302);
    const loc = new URL(r.headers.get('location')!);
    expect(loc.origin + loc.pathname).toBe('https://id.twitch.tv/oauth2/authorize');
    expect(loc.searchParams.get('scope')).toBe('');
    expect(loc.searchParams.get('redirect_uri')).toBe('https://srv.example/auth/callback');
    expect((await get(`${base}/auth/login?return=https://evil.io/`)).status).toBe(400);
  });

  it('callback → токен во фрагменте URL; плохой state и плохой код обрабатываются', async () => {
    const base = await start();
    const state = createState('https://x.github.io/app/', S, Date.now());
    const ok = await get(`${base}/auth/callback?code=good&state=${state}`);
    const loc = ok.headers.get('location')!;
    expect(loc.startsWith('https://x.github.io/app/#token=')).toBe(true);
    expect(verifySessionToken(loc.split('#token=')[1]!, S, Date.now())).toMatchObject({ uid: '42' });

    expect((await get(`${base}/auth/callback?code=good&state=bad`)).status).toBe(400);
    const failed = await get(`${base}/auth/callback?code=nope&state=${state}`);
    expect(failed.headers.get('location')).toBe('https://x.github.io/app/#auth_error=failed');
  });
});

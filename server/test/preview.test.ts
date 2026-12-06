import { EventEmitter } from 'node:events';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { describe, expect, it } from 'vitest';
import { createYouTubeMetaHandler } from '../src/preview/youtube.js';
import {
  collectMessagePreviews,
  extractLinksFromText,
  parseImageLink,
  parseYouTubeLink,
} from '../../client/src/linkPreview.js';

function runReq(
  handler: (req: IncomingMessage, res: ServerResponse) => boolean,
  method: string,
  url: string,
): Promise<{ handled: boolean; status: number; headers: Record<string, string>; body: Buffer }> {
  return new Promise((resolve) => {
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
}

describe('createYouTubeMetaHandler', () => {
  it('валидирует id, кэширует oEmbed и отдаёт CORS/nosniff', async () => {
    let calls = 0;
    const fake = (async () => {
      calls++;
      return new Response(JSON.stringify({ title: 'Winter Walk', author_name: 'Streamer' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as unknown as typeof fetch;

    const h = createYouTubeMetaHandler({ fetchFn: fake });

    const unrelated = await runReq(h, 'GET', '/healthz');
    expect(unrelated.handled).toBe(false);

    const bad = await runReq(h, 'GET', '/yt-meta?v=bad');
    expect(bad.status).toBe(400);

    const ok1 = await runReq(h, 'GET', '/yt-meta?v=dQw4w9WgXcQ');
    expect(ok1.status).toBe(200);
    expect(ok1.headers['access-control-allow-origin']).toBe('*');
    expect(ok1.headers['x-content-type-options']).toBe('nosniff');
    expect(JSON.parse(ok1.body.toString('utf8'))).toEqual({ title: 'Winter Walk', author: 'Streamer' });

    const ok2 = await runReq(h, 'GET', '/yt-meta?v=dQw4w9WgXcQ');
    expect(ok2.status).toBe(200);
    expect(calls).toBe(1);
  });

  it('возвращает 404 при недоступном ролике', async () => {
    const fake = (async () => new Response('', { status: 404 })) as unknown as typeof fetch;
    const h = createYouTubeMetaHandler({ fetchFn: fake });
    const res = await runReq(h, 'GET', '/yt-meta?v=dQw4w9WgXcQ');
    expect(res.status).toBe(404);
  });
});

describe('linkPreview', () => {
  it('извлекает ссылки и корректно отрезает знаки препинания в конце', () => {
    const segs = extractLinksFromText('смотри (https://example.com/a_(b).png), круто!');
    expect(segs).toEqual([
      { kind: 'text', text: 'смотри (' },
      { kind: 'link', url: 'https://example.com/a_(b).png', display: 'https://example.com/a_(b).png' },
      { kind: 'text', text: '), круто!' },
    ]);
  });

  it('распознаёт YouTube watch, youtu.be, shorts, live и время старта', () => {
    expect(parseYouTubeLink('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=1m30s')).toEqual({
      id: 'dQw4w9WgXcQ',
      startSec: 90,
      watchUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=90s',
    });
    expect(parseYouTubeLink('https://youtu.be/dQw4w9WgXcQ?t=42')).toEqual({
      id: 'dQw4w9WgXcQ',
      startSec: 42,
      watchUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42s',
    });
    expect(parseYouTubeLink('https://youtube.com/shorts/dQw4w9WgXcQ')).toMatchObject({ id: 'dQw4w9WgXcQ' });
    expect(parseYouTubeLink('https://www.youtube.com/live/dQw4w9WgXcQ')).toMatchObject({ id: 'dQw4w9WgXcQ' });
    expect(parseYouTubeLink('https://youtube.com/watch?v=evil<script>')).toBeNull();
  });

  it('проверяет https-ссылки на картинки и исключает CDN эмоутов', () => {
    expect(parseImageLink('https://i.imgur.com/abc123.png')).toBe('https://i.imgur.com/abc123.png');
    expect(parseImageLink('https://pbs.twimg.com/media/AbCdEfG?format=jpg&name=large')).toBe(
      'https://pbs.twimg.com/media/AbCdEfG?format=jpg&name=large',
    );
    expect(parseImageLink('http://example.com/cat.png')).toBeNull();
    expect(parseImageLink('https://cdn.7tv.app/emote/abc/1x.webp')).toBeNull();
    expect(parseImageLink('https://example.com/page.html')).toBeNull();
  });

  it('собирает превью без дублей и ограничивает количество на сообщение', () => {
    const previews = collectMessagePreviews(
      'глянь https://youtu.be/dQw4w9WgXcQ https://www.youtube.com/watch?v=dQw4w9WgXcQ https://example.com/1.png https://example.com/2.webp',
      undefined,
      2,
    );
    expect(previews).toHaveLength(2);
    expect(previews[0]).toMatchObject({ kind: 'youtube', video: { id: 'dQw4w9WgXcQ' } });
    expect(previews[1]).toEqual({ kind: 'image', url: 'https://example.com/1.png' });
  });
});

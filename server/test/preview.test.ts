import { EventEmitter } from 'node:events';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { describe, expect, it } from 'vitest';
import { createImageCheckHandler, isBlockedIp } from '../src/preview/imageCheck.js';
import { createTelegramMetaHandler, createTweetMetaHandler } from '../src/preview/social.js';
import { createYouTubeMetaHandler } from '../src/preview/youtube.js';
import {
  collectMessagePreviews,
  extractLinksFromText,
  parseImageLink,
  parseTelegramPostLink,
  parseTweetLink,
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

  it('отправляет ссылки без расширения (kappalol.fun и др.) на проверку probe, игнорируя CDN эмоутов', () => {
    const previews = collectMessagePreviews(
      'смотри https://kappalol.fun/AbC123 и https://cdn.7tv.app/emote/xyz/1x.webp',
      undefined,
      2,
    );
    expect(previews).toEqual([{ kind: 'probe', url: 'https://kappalol.fun/AbC123' }]);
  });
});

describe('createImageCheckHandler', () => {
  it('блокирует приватные и loopback IP (SSRF защита)', () => {
    expect(isBlockedIp('127.0.0.1')).toBe(true);
    expect(isBlockedIp('10.0.0.5')).toBe(true);
    expect(isBlockedIp('169.254.169.254')).toBe(true);
    expect(isBlockedIp('192.168.1.1')).toBe(true);
    expect(isBlockedIp('::1')).toBe(true);
    expect(isBlockedIp('::ffff:127.0.0.1')).toBe(true);
    expect(isBlockedIp('93.184.216.34')).toBe(false);
  });

  it('отклоняет локальные/приватные адреса и пробирует публичные ссылки без расширения', async () => {
    let calls = 0;
    const fakeFetch = (async (url: string, init?: RequestInit) => {
      calls++;
      if (url === 'https://kappalol.fun/xyz') {
        if (init?.method === 'HEAD') return new Response('', { status: 405 });
        return new Response(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), {
          status: 200,
          headers: { 'content-type': 'application/octet-stream' },
        });
      }
      if (url === 'https://kappalol.fun/webp') {
        return new Response('', { status: 200, headers: { 'content-type': 'image/webp' } });
      }
      if (url === 'https://example.com/page') {
        return new Response('<html></html>', { status: 200, headers: { 'content-type': 'text/html' } });
      }
      return new Response('', { status: 404 });
    }) as unknown as typeof fetch;

    const fakeLookup = async (host: string): Promise<readonly string[]> => {
      if (host === 'localhost' || host === 'internal.test') return ['127.0.0.1'];
      return ['93.184.216.34'];
    };

    const h = createImageCheckHandler({ fetchFn: fakeFetch, lookupFn: fakeLookup });

    const ssrf1 = await runReq(h, 'GET', '/img-check?u=' + encodeURIComponent('http://127.0.0.1/secret.png'));
    expect(ssrf1.status).toBe(400);

    const ssrf2 = await runReq(h, 'GET', '/img-check?u=' + encodeURIComponent('https://internal.test/secret'));
    expect(ssrf2.status).toBe(400);

    const webp = await runReq(h, 'GET', '/img-check?u=' + encodeURIComponent('https://kappalol.fun/webp'));
    expect(webp.status).toBe(200);
    expect(JSON.parse(webp.body.toString('utf8'))).toEqual({
      isImage: true,
      url: 'https://kappalol.fun/webp',
      contentType: 'image/webp',
    });

    const cachedWebp = await runReq(h, 'GET', '/img-check?u=' + encodeURIComponent('https://kappalol.fun/webp'));
    expect(cachedWebp.status).toBe(200);
    const beforeFallback = calls;

    const fallback = await runReq(h, 'GET', '/img-check?u=' + encodeURIComponent('https://kappalol.fun/xyz'));
    expect(fallback.status).toBe(200);
    expect(JSON.parse(fallback.body.toString('utf8'))).toEqual({
      isImage: true,
      url: 'https://kappalol.fun/xyz',
      contentType: 'image/png',
    });
    expect(calls - beforeFallback).toBe(2); // HEAD (405) + GET (PNG magic bytes)

    const html = await runReq(h, 'GET', '/img-check?u=' + encodeURIComponent('https://example.com/page'));
    expect(html.status).toBe(200);
    expect(JSON.parse(html.body.toString('utf8'))).toEqual({ isImage: false });
  });
});

describe('social link previews (X.com & Telegram)', () => {
  it('распознаёт ссылки X/Twitter и зеркала (fxtwitter, vxtwitter, /i/web/status)', () => {
    expect(parseTweetLink('https://x.com/durov/status/1830123456789?s=20')).toEqual({
      id: '1830123456789',
      user: 'durov',
      url: 'https://x.com/durov/status/1830123456789',
    });
    expect(parseTweetLink('https://twitter.com/OpenAI/status/1700000000000/photo/1')).toEqual({
      id: '1700000000000',
      user: 'OpenAI',
      url: 'https://x.com/OpenAI/status/1700000000000',
    });
    expect(parseTweetLink('https://fxtwitter.com/jack/status/20')).toEqual({
      id: '20',
      user: 'jack',
      url: 'https://x.com/jack/status/20',
    });
    expect(parseTweetLink('https://x.com/i/web/status/9988776655')).toEqual({
      id: '9988776655',
      user: 'i',
      url: 'https://x.com/i/web/status/9988776655',
    });
    expect(parseTweetLink('https://x.com/durov')).toBeNull();
  });

  it('распознаёт публичные посты Telegram и игнорирует приватные/служебные ссылки', () => {
    expect(parseTelegramPostLink('https://t.me/durov/345?single')).toEqual({
      channel: 'durov',
      postId: '345',
      url: 'https://t.me/durov/345',
    });
    expect(parseTelegramPostLink('https://t.me/s/durov/345')).toEqual({
      channel: 'durov',
      postId: '345',
      url: 'https://t.me/durov/345',
    });
    expect(parseTelegramPostLink('https://telegram.me/news_channel/1234')).toEqual({
      channel: 'news_channel',
      postId: '1234',
      url: 'https://t.me/news_channel/1234',
    });
    expect(parseTelegramPostLink('https://t.me/c/1234567890/42')).toBeNull();
    expect(parseTelegramPostLink('https://t.me/share/123')).toBeNull();
  });

  it('собирает превью твитов и Telegram без дублей и не отправляет их на probe', () => {
    const previews = collectMessagePreviews(
      'пост https://twitter.com/durov/status/123 https://x.com/durov/status/123 и https://t.me/s/durov/55',
      undefined,
      4,
    );
    expect(previews).toEqual([
      { kind: 'tweet', tweet: { id: '123', user: 'durov', url: 'https://x.com/durov/status/123' } },
      { kind: 'telegram', post: { channel: 'durov', postId: '55', url: 'https://t.me/durov/55' } },
    ]);
  });

  it('createTweetMetaHandler парсит FxTwitter, кэширует и умеет fallback в oEmbed', async () => {
    let calls = 0;
    const fake = (async (url: string) => {
      calls++;
      if (url.startsWith('https://api.fxtwitter.com/durov/status/100')) {
        return new Response(
          JSON.stringify({
            code: 200,
            tweet: {
              text: 'Привет из X!',
              created_timestamp: 1730000000,
              likes: 4200,
              retweets: 310,
              author: {
                name: 'Pavel Durov',
                screen_name: 'durov',
                avatar_url: 'https://pbs.twimg.com/profile_images/1/ava.jpg',
              },
              media: {
                photos: [{ url: 'https://pbs.twimg.com/media/abc.jpg' }],
                videos: [{ thumbnail_url: 'https://pbs.twimg.com/ext_tw_video_thumb/1/img/v.jpg' }],
              },
              quote: {
                text: 'Quoted post',
                author: { name: 'Alice', screen_name: 'alice' },
              },
            },
          }),
          { status: 200 },
        );
      }
      if (url.startsWith('https://api.fxtwitter.com/fallback/status/200')) {
        return new Response('', { status: 500 });
      }
      if (url.startsWith('https://publish.twitter.com/oembed') && url.includes('fallback')) {
        return new Response(
          JSON.stringify({
            author_name: 'Bob',
            author_url: 'https://twitter.com/fallback',
            html: '<blockquote><p>Line 1 &amp; &quot;2&quot;<br>Line 3</p></blockquote>',
          }),
          { status: 200 },
        );
      }
      return new Response('', { status: 404 });
    }) as unknown as typeof fetch;

    const h = createTweetMetaHandler({ fetchFn: fake });

    const bad = await runReq(h, 'GET', '/tweet-meta?u=bad-user!&id=100');
    expect(bad.status).toBe(400);

    const ok1 = await runReq(h, 'GET', '/tweet-meta?u=durov&id=100');
    expect(ok1.status).toBe(200);
    expect(JSON.parse(ok1.body.toString('utf8'))).toMatchObject({
      id: '100',
      authorName: 'Pavel Durov',
      authorHandle: 'durov',
      authorAvatar: 'https://pbs.twimg.com/profile_images/1/ava.jpg',
      text: 'Привет из X!',
      hasVideo: true,
      likes: 4200,
      retweets: 310,
      images: [
        'https://pbs.twimg.com/media/abc.jpg',
        'https://pbs.twimg.com/ext_tw_video_thumb/1/img/v.jpg',
      ],
      quote: { authorName: 'Alice', authorHandle: 'alice', text: 'Quoted post' },
    });

    const okCached = await runReq(h, 'GET', '/tweet-meta?u=durov&id=100');
    expect(okCached.status).toBe(200);
    expect(calls).toBe(1);

    const oembedRes = await runReq(h, 'GET', '/tweet-meta?u=fallback&id=200');
    expect(oembedRes.status).toBe(200);
    expect(JSON.parse(oembedRes.body.toString('utf8'))).toMatchObject({
      authorName: 'Bob',
      authorHandle: 'fallback',
      text: 'Line 1 & "2"\nLine 3',
      images: [],
    });

    const missing = await runReq(h, 'GET', '/tweet-meta?u=nobody&id=404');
    expect(missing.status).toBe(404);
  });

  it('createTelegramMetaHandler парсит embed HTML Telegram, декодирует сущности и обрабатывает ошибки', async () => {
    let calls = 0;
    const sampleHtml = `
      <div class="tgme_widget_message" data-post="durov/77">
        <div class="tgme_widget_message_user"><i class="tgme_widget_message_user_photo"><img src="https://cdn4.cdn-telegram.org/file/ava.jpg"></i></div>
        <a class="tgme_widget_message_owner_name"><span dir="auto">Durov&#39;s Channel</span></a>
        <div class="tgme_widget_message_text js-message_text" dir="auto">Привет &amp; добро пожаловать!<br/><div>Вторая строка</div></div>
        <a class="tgme_widget_message_photo_wrap" style="background-image:url('https://cdn4.cdn-telegram.org/file/photo1.jpg')"></a>
        <div class="tgme_widget_message_video_player"><i class="tgme_widget_message_video_thumb" style="background-image:url('https://cdn4.cdn-telegram.org/file/vid.jpg')"></i></div>
        <span class="tgme_widget_message_views">12.4K</span>
        <time datetime="2026-01-02T12:00:00+00:00"></time>
      </div>`;

    const fake = (async (url: string) => {
      calls++;
      if (url.includes('/durov/77')) {
        return new Response(sampleHtml, { status: 200, headers: { 'content-type': 'text/html' } });
      }
      if (url.includes('/missing/1')) {
        return new Response('<div class="tgme_widget_message_error">Post not found</div>', { status: 200 });
      }
      return new Response('', { status: 404 });
    }) as unknown as typeof fetch;

    const h = createTelegramMetaHandler({ fetchFn: fake });

    const bad = await runReq(h, 'GET', '/tg-meta?c=ab&p=1');
    expect(bad.status).toBe(400);

    const ok1 = await runReq(h, 'GET', '/tg-meta?c=durov&p=77');
    expect(ok1.status).toBe(200);
    expect(JSON.parse(ok1.body.toString('utf8'))).toEqual({
      channel: 'durov',
      postId: '77',
      authorName: "Durov's Channel",
      authorAvatar: 'https://cdn4.cdn-telegram.org/file/ava.jpg',
      text: 'Привет & добро пожаловать!\nВторая строка',
      createdAt: '2026-01-02T12:00:00.000Z',
      views: '12.4K',
      images: [
        'https://cdn4.cdn-telegram.org/file/photo1.jpg',
        'https://cdn4.cdn-telegram.org/file/vid.jpg',
      ],
      hasVideo: true,
    });

    const okCached = await runReq(h, 'GET', '/tg-meta?c=durov&p=77');
    expect(okCached.status).toBe(200);
    expect(calls).toBe(1);

    const notFound = await runReq(h, 'GET', '/tg-meta?c=missing&p=1');
    expect(notFound.status).toBe(404);
  });
});

import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { isAllowedBadgeUrl, parseServerMessage, type BadgeCatalogEntry, type ChatHistoryItem } from '@chatscene/shared';
import { HelixClient } from '../src/auth/helix.js';
import { parseUserBadges } from '../src/net/twitch.js';
import { SceneServer } from '../src/net/wsServer.js';
import { Store } from '../src/store/store.js';
import { resolveBadgeMeta, resolveDisplayBadges } from '../../client/src/chatBadges.js';
import { makeWorld } from './helpers.js';

describe('Twitch badges', () => {
  it('parseUserBadges сохраняет порядок и отбрасывает некорректные значения', () => {
    const map = new Map([
      ['moderator', '1'],
      ['subscriber', '12'],
      ['bad/id', '1'],
      ['premium', '1'],
    ]);
    expect(parseUserBadges(map)).toEqual([
      { id: 'moderator', version: '1' },
      { id: 'subscriber', version: '12' },
      { id: 'premium', version: '1' },
    ]);
  });

  it('isAllowedBadgeUrl и parseServerMessage проверяют badgeCatalog и badges в сообщениях', () => {
    const validUrl = 'https://static-cdn.jtvnw.net/badges/v1/3267646d-33f0-4b17-b3df-f923a41db1d0/2';
    expect(isAllowedBadgeUrl(validUrl)).toBe(true);
    expect(isAllowedBadgeUrl('https://evil.example/badge.png')).toBe(false);
    expect(isAllowedBadgeUrl('http://static-cdn.jtvnw.net/badges/v1/a/2')).toBe(false);

    const parsedCatalog = parseServerMessage(
      JSON.stringify({
        type: 'badgeCatalog',
        badges: [{ id: 'moderator', version: '1', url: validUrl, title: 'Moderator' }],
      }),
    );
    expect(parsedCatalog).toEqual({
      type: 'badgeCatalog',
      badges: [{ id: 'moderator', version: '1', url: validUrl, title: 'Moderator' }],
    });

    const badCatalog = parseServerMessage(
      JSON.stringify({
        type: 'badgeCatalog',
        badges: [{ id: 'moderator', version: '1', url: 'https://evil.example/b.png', title: 'Mod' }],
      }),
    );
    expect(badCatalog).toBeNull();

    const parsedMsg = parseServerMessage(
      JSON.stringify({
        type: 'chatMessage',
        message: {
          id: 'cm1',
          userId: '1',
          name: 'Alice',
          text: 'привет',
          role: 'vip',
          badges: [
            { id: 'vip', version: '1' },
            { id: 'subscriber', version: '6' },
          ],
          ts: 1000,
        },
      }),
    );
    expect(parsedMsg).toMatchObject({
      type: 'chatMessage',
      message: {
        role: 'vip',
        badges: [
          { id: 'vip', version: '1' },
          { id: 'subscriber', version: '6' },
        ],
      },
    });
  });

  it('HelixClient.getChatBadges загружает глобальные беджи и переопределяет канальными', async () => {
    const modUrl = 'https://static-cdn.jtvnw.net/badges/v1/mod/2';
    const globalSubUrl = 'https://static-cdn.jtvnw.net/badges/v1/sub-global/2';
    const channelSubUrl = 'https://static-cdn.jtvnw.net/badges/v1/sub-channel/2';
    const fakeFetch = (async (url: string) => {
      if (url.includes('oauth2/token')) {
        return new Response(JSON.stringify({ access_token: 'app-tok', expires_in: 3600 }));
      }
      if (url.endsWith('/chat/badges/global')) {
        return new Response(
          JSON.stringify({
            data: [
              { set_id: 'moderator', versions: [{ id: '1', image_url_2x: modUrl, title: 'Moderator' }] },
              {
                set_id: 'subscriber',
                versions: [
                  { id: '0', image_url_2x: globalSubUrl, title: 'Subscriber' },
                  { id: '1', image_url_2x: 'https://evil.example/bad.png', title: 'Bad' },
                ],
              },
            ],
          }),
        );
      }
      if (url.includes('/chat/badges?broadcaster_id=777')) {
        return new Response(
          JSON.stringify({
            data: [
              { set_id: 'subscriber', versions: [{ id: '0', image_url_2x: channelSubUrl, title: 'Channel Sub' }] },
            ],
          }),
        );
      }
      return new Response('', { status: 404 });
    }) as unknown as typeof fetch;

    const helix = new HelixClient('cid', 'csec', fakeFetch);
    const list = await helix.getChatBadges('777');
    expect(list).toEqual([
      { id: 'moderator', version: '1', url: modUrl, title: 'Moderator' },
      { id: 'subscriber', version: '0', url: channelSubUrl, title: 'Channel Sub' },
    ]);
  });

  it('World и Store сохраняют беджи пользователя для снимков и истории чата', () => {
    const store = new Store(':memory:');
    const logged: ChatHistoryItem[] = [];
    const badges = [
      { id: 'vip', version: '1' },
      { id: 'subscriber', version: '12' },
    ];
    store.setBadges('10', badges);

    const world = makeWorld({
      badgesLookup: (id) => store.getBadges(id),
      onChatMessage: (entry) => logged.push(entry),
    });

    // Вход/движение через сайт подтягивает кэшированные беджи из Store
    world.moveCharacter({ userId: '10', login: 'alice', displayName: 'Alice', x: 100, y: 120, now: 100 });
    expect(world.snapshot().find((c) => c.id === '10')?.badges).toEqual(badges);

    // Сообщение из чата обновляет беджи в снимке и истории
    const updated = [
      { id: 'moderator', version: '1' },
      { id: 'premium', version: '1' },
    ];
    world.onChat({
      userId: '10',
      login: 'alice',
      displayName: 'Alice',
      text: 'всем привет',
      role: 'mod',
      badges: updated,
      now: 200,
    });
    expect(world.snapshot().find((c) => c.id === '10')?.badges).toEqual(updated);
    expect(logged[0]?.badges).toEqual(updated);
  });

  it('SceneServer отправляет badgeCatalog при подключении клиента', async () => {
    const srv = new SceneServer({
      allowedOrigins: ['https://ok.github.io'],
      trustProxy: false,
      connectionsPerIp: 2,
      connectsPerMinPerIp: 50,
      hello: () => ({ type: 'hello', protocol: 1, location: 'town', tickMs: 200 }),
      currentSnapshot: () => ({ type: 'snapshot', t: 1, characters: [] }),
      currentBadgeCatalog: () => ({
        type: 'badgeCatalog',
        badges: [{ id: 'vip', version: '1', url: 'https://static-cdn.jtvnw.net/badges/v1/vip/2', title: 'VIP' }],
      }),
    });
    srv.listen(0);
    try {
      const port = await new Promise<number>((resolve) =>
        srv.http.once('listening', () => resolve((srv.http.address() as AddressInfo).port)),
      );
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
      expect(JSON.parse(msgs[2]!)).toEqual({
        type: 'badgeCatalog',
        badges: [{ id: 'vip', version: '1', url: 'https://static-cdn.jtvnw.net/badges/v1/vip/2', title: 'VIP' }],
      });
    } finally {
      srv.close();
    }
  });

  it('resolveDisplayBadges и resolveBadgeMeta объединяют беджи без дублей и подбирают подписи', () => {
    expect(resolveDisplayBadges([{ id: 'moderator', version: '1' }, { id: 'subscriber', version: '3' }], 'mod')).toEqual([
      { id: 'moderator', version: '1' },
      { id: 'subscriber', version: '3' },
    ]);
    expect(resolveDisplayBadges([], 'vip')).toEqual([{ id: 'vip', version: '1' }]);
    expect(resolveDisplayBadges(undefined, 'broadcaster')).toEqual([{ id: 'broadcaster', version: '1' }]);

    const catalog = new Map<string, BadgeCatalogEntry>([
      ['subscriber/3', { id: 'subscriber', version: '3', url: 'https://static-cdn.jtvnw.net/badges/v1/sub/2', title: '3-Month Subscriber' }],
      ['moderator/1', { id: 'moderator', version: '1', url: 'https://static-cdn.jtvnw.net/badges/v1/mod/2', title: 'Moderator' }],
    ]);
    expect(resolveBadgeMeta({ id: 'subscriber', version: '3' }, catalog)).toEqual({
      url: 'https://static-cdn.jtvnw.net/badges/v1/sub/2',
      title: '3-Month Subscriber',
    });
    expect(resolveBadgeMeta({ id: 'moderator', version: '1' }, catalog)).toEqual({
      url: 'https://static-cdn.jtvnw.net/badges/v1/mod/2',
      title: 'Модератор',
    });
    expect(resolveBadgeMeta({ id: 'vip', version: '1' }, catalog)).toEqual({
      url: null,
      title: 'VIP',
    });
  });
});

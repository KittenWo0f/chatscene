import { describe, expect, it } from 'vitest';
import { parseClientMessage, parseServerMessage, type ChatReplyTarget, type MeMessage, type ServerMessage } from '@chatscene/shared';
import { createSessionToken } from '../src/auth/token.js';
import { ClientHandler, type Conn } from '../src/net/clientHandler.js';
import { Store } from '../src/store/store.js';
import { isUserMentionedInMessage, splitMentionsInText } from '../../client/src/mentions.js';
import { makeWorld } from './helpers.js';

const ME: MeMessage = {
  type: 'me',
  userId: '100',
  login: 'ezhikkorzhik',
  name: 'EzhikKorzhik',
  skin: null,
  skins: ['knight'],
  admin: false,
  canChat: true,
};

describe('mentions', () => {
  it('подсвечивает сообщение при @упоминании логина или имени без учёта регистра', () => {
    expect(isUserMentionedInMessage({ userId: '200', text: 'привет @EzhikKorzhik!' }, ME)).toBe(true);
    expect(isUserMentionedInMessage({ userId: '200', text: '@EZHIKKORZHIK, погнали' }, ME)).toBe(true);
    expect(isUserMentionedInMessage({ userId: '200', text: 'привет @ezhikkorzhik123' }, ME)).toBe(false);
    expect(isUserMentionedInMessage({ userId: '200', text: 'почта foo@ezhikkorzhik.ru' }, ME)).toBe(false);
    expect(isUserMentionedInMessage({ userId: '200', text: 'глянь https://youtube.com/@ezhikkorzhik' }, ME)).toBe(false);
  });

  it('не срабатывает для гостя и учитывает replyTo', () => {
    expect(isUserMentionedInMessage({ userId: '200', text: '@ezhikkorzhik' }, null)).toBe(false);
    expect(isUserMentionedInMessage({ userId: '200', text: 'согласен', replyTo: 'ezhikkorzhik' }, ME)).toBe(true);
    expect(isUserMentionedInMessage({ userId: '100', text: 'сам себе', replyTo: 'ezhikkorzhik' }, ME)).toBe(false);
  });

  it('выделяет только токен собственного @упоминания в сегментах текста', () => {
    expect(splitMentionsInText('эй @EzhikKorzhik и @other, привет', ME)).toEqual([
      { kind: 'text', text: 'эй ' },
      { kind: 'mention', text: '@EzhikKorzhik', isSelf: true },
      { kind: 'text', text: ' и @other, привет' },
    ]);
  });

  it('parseServerMessage принимает replyTo и reply в chatMessage', () => {
    const parsed = parseServerMessage(
      JSON.stringify({
        type: 'chatMessage',
        message: {
          id: 'm1',
          twitchId: 'tw-123',
          userId: '2',
          name: 'Bob',
          text: 'hi',
          replyTo: 'Ezhik',
          reply: { id: 'tw-100', userId: '100', name: 'EzhikKorzhik', text: 'привет' },
          ts: 1000,
        },
      }),
    );
    expect(parsed).toMatchObject({
      type: 'chatMessage',
      message: {
        twitchId: 'tw-123',
        replyTo: 'ezhik',
        reply: { id: 'tw-100', userId: '100', name: 'EzhikKorzhik', text: 'привет' },
      },
    });
  });

  it('подсвечивает сообщение при реплае по reply.userId или reply.name', () => {
    expect(
      isUserMentionedInMessage(
        { userId: '200', text: 'да', reply: { id: 'tw-1', userId: '100', name: 'Somebody' } },
        ME,
      ),
    ).toBe(true);
    expect(
      isUserMentionedInMessage(
        { userId: '200', text: 'да', reply: { name: 'EzhikKorzhik' } },
        ME,
      ),
    ).toBe(true);
  });

  it('parseClientMessage разбирает reply в chat и World прокидывает reply в историю', () => {
    const msg = parseClientMessage(
      JSON.stringify({
        type: 'chat',
        text: 'ответ на сообщение',
        reply: { id: 'cm1', twitchId: '1111-aaaa-2222', name: 'Alice', text: 'оригинал' },
      }),
    );
    expect(msg).toEqual({
      type: 'chat',
      text: 'ответ на сообщение',
      reply: { id: 'cm1', twitchId: '1111-aaaa-2222', name: 'Alice', text: 'оригинал' },
    });

    const out: unknown[] = [];
    const w = makeWorld({ onChatMessage: (e) => out.push(e) });
    w.onChat({
      messageId: 'tw-99',
      userId: '2',
      login: 'bob',
      displayName: 'Bob',
      text: 'точно!',
      replyToId: 'tw-50',
      replyToUserId: '1',
      replyToLogin: 'alice',
      replyToName: 'Alice',
      replyToText: 'как дела?',
      now: 1200,
    });
    expect(out[0]).toMatchObject({
      twitchId: 'tw-99',
      replyTo: 'alice',
      reply: { id: 'tw-50', userId: '1', name: 'Alice', text: 'как дела?' },
    });
  });

  it('ClientHandler пробрасывает reply в sendChat и ограничивает частоту снежков', async () => {
    const secret = 's'.repeat(32);
    let nowMs = 1000;
    const store = new Store(':memory:');
    store.upsertUser('1', 'u1', 'U1', nowMs);
    store.setChatToken('1', { accessToken: 'a', refreshToken: 'r', expiresAt: nowMs + 60_000 });
    let sentReply: ChatReplyTarget | undefined;
    let thrown = 0;

    const h = new ClientHandler({
      store,
      catalog: { defaults: ['p1'], selectable: ['p1'], private: [], bot: 'robot' },
      adminIds: new Set(),
      sessionSecret: secret,
      applySkin: () => undefined,
      locations: { ids: ['winter'], current: () => 'winter', switchTo: () => undefined },
      throwSnowball: () => {
        thrown++;
      },
      sendChat: async (_user, _text, reply) => {
        sentReply = reply;
        return { ok: true };
      },
      now: () => nowMs,
    });

    const msgs: ServerMessage[] = [];
    const conn: Conn = { send: (m) => msgs.push(m), session: null };
    h.handle(conn, { type: 'auth', token: createSessionToken({ uid: '1', login: 'u1', name: 'U1' }, secret, nowMs, 60_000) });

    await h.handle(conn, {
      type: 'chat',
      text: 'привет',
      reply: { id: 'cm1', twitchId: 'abcd-1234', name: 'Alice', text: 'исходный текст' },
    });
    expect(sentReply).toEqual({ id: 'cm1', twitchId: 'abcd-1234', name: 'Alice', text: 'исходный текст' });

    // 2 токена в ведре сразу проходят, последующие без паузы игнорируются без rate_limit ошибки
    for (let i = 0; i < 5; i++) h.handle(conn, { type: 'snowball', x: 50, y: 50 });
    expect(thrown).toBe(2);
    expect(msgs.some((m) => m.type === 'error')).toBe(false);

    nowMs += 1300;
    h.handle(conn, { type: 'snowball', x: 60, y: 60 });
    expect(thrown).toBe(3);
  });
});

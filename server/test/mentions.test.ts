import { describe, expect, it } from 'vitest';
import { parseServerMessage, type MeMessage } from '@chatscene/shared';
import { isUserMentionedInMessage, splitMentionsInText } from '../../client/src/mentions.js';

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

  it('parseServerMessage принимает replyTo в chatMessage', () => {
    const parsed = parseServerMessage(
      JSON.stringify({
        type: 'chatMessage',
        message: { id: 'm1', userId: '2', name: 'Bob', text: 'hi', replyTo: 'Ezhik', ts: 1000 },
      }),
    );
    expect(parsed).toMatchObject({ type: 'chatMessage', message: { replyTo: 'ezhik' } });
  });
});

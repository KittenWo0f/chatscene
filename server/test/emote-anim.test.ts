import { describe, expect, it } from 'vitest';
import { detectEmoteAnimation, matchEmoteNameToAnim, parseClientMessage, type ServerMessage } from '@chatscene/shared';
import { createSessionToken } from '../src/auth/token.js';
import { ClientHandler, type Conn } from '../src/net/clientHandler.js';
import type { SkinCatalog } from '../src/skins.js';
import { Store } from '../src/store/store.js';
import { makeWorld, run, winter } from './helpers.js';

describe('распознавание анимации по смайликам', () => {
  it('распознаёт подстроки sad, dance, pls без учёта регистра', () => {
    expect(matchEmoteNameToAnim('sad')).toBe('sad');
    expect(matchEmoteNameToAnim('Sadge')).toBe('sad');
    expect(matchEmoteNameToAnim('peepoSad')).toBe('sad');
    expect(matchEmoteNameToAnim('SUPER_SAD_CAT')).toBe('sad');
    expect(matchEmoteNameToAnim('BibleThump')).toBe('sad');
    expect(matchEmoteNameToAnim('SadChamp')).toBe('sad');

    expect(matchEmoteNameToAnim('dance')).toBe('dance');
    expect(matchEmoteNameToAnim('peepoDance')).toBe('dance');
    expect(matchEmoteNameToAnim('pls')).toBe('dance');
    expect(matchEmoteNameToAnim('peepoPls')).toBe('dance');
    expect(matchEmoteNameToAnim('AlienPLS')).toBe('dance');
    expect(matchEmoteNameToAnim('catJAM')).toBe('dance');
  });

  it('распознаёт остальные категории эмоутов и избегает ложных срабатываний на короткие корни', () => {
    expect(matchEmoteNameToAnim('HeyGuys')).toBe('wave');
    expect(matchEmoteNameToAnim('peepoHey')).toBe('wave');
    expect(matchEmoteNameToAnim('VoHiYo')).toBe('wave');
    expect(matchEmoteNameToAnim('KEKW')).toBe('laugh');
    expect(matchEmoteNameToAnim('OMEGALUL')).toBe('laugh');
    expect(matchEmoteNameToAnim('PogChamp')).toBe('cheer');
    expect(matchEmoteNameToAnim('GGWP')).toBe('cheer');
    expect(matchEmoteNameToAnim('Madge')).toBe('angry');
    expect(matchEmoteNameToAnim('BabyRage')).toBe('angry');
    expect(matchEmoteNameToAnim('ResidentSleeper')).toBe('sleep');
    expect(matchEmoteNameToAnim('Bedge')).toBe('sleep');
    expect(matchEmoteNameToAnim('peepoHug')).toBe('love');
    expect(matchEmoteNameToAnim('AYAYA')).toBe('love');
    expect(matchEmoteNameToAnim('monkaS')).toBe('panic');
    expect(matchEmoteNameToAnim('NotLikeThis')).toBe('panic');

    expect(matchEmoteNameToAnim('Kappa')).toBeNull();
    expect(matchEmoteNameToAnim('thiccBoi')).toBeNull();
    expect(matchEmoteNameToAnim('shipIt')).toBeNull();
  });

  it('поддерживает эмодзи и классические текстовые смайлики, но не триггерится на обычные слова', () => {
    expect(detectEmoteAnimation('мне грустно 😢', [])).toBe('sad');
    expect(detectEmoteAnimation('погнали 💃', [])).toBe('dance');
    expect(detectEmoteNameOrText('всем привет 👋')).toBe('wave');
    expect(detectEmoteNameOrText('ахаха 😂')).toBe('laugh');
    expect(detectEmoteNameOrText('ну капец 😡')).toBe('angry');
    expect(detectEmoteNameOrText('споки 😴')).toBe('sleep');
    expect(detectEmoteNameOrText('спасибо ❤️')).toBe('love');
    expect(detectEmoteNameOrText('ого 😱')).toBe('panic');
    expect(detectEmoteNameOrText('победа 🎉')).toBe('cheer');

    expect(detectEmoteNameOrText('очень жаль :(')).toBe('sad');
    expect(detectEmoteNameOrText('привет o/')).toBe('wave');
    expect(detectEmoteNameOrText('люблю <3')).toBe('love');
    expect(detectEmoteNameOrText('сердце </3')).toBe('sad');
    expect(detectEmoteNameOrText('что происходит D:')).toBe('panic');
    expect(detectEmoteNameOrText('ура :D')).toBe('laugh');

    // Простые слова без эмоута не запускают анимацию
    expect(detectEmoteAnimation('today i am sad and want to dance pls', [])).toBeNull();
  });

  it('распознаёт xdd, dxd, xdx, xddd без учёта регистра как смех', () => {
    for (const token of ['xdd', 'XDD', 'xDd', 'dxd', 'DXD', 'xdx', 'xDx', 'xddd', 'XDDD']) {
      expect(matchEmoteNameToAnim(token)).toBe('laugh');
      expect(detectEmoteNameOrText(`хаха ${token}!`)).toBe('laugh');
      expect(detectEmoteNameOrText(token)).toBe('laugh');
    }
    expect(matchEmoteNameToAnim('catXdd')).toBe('laugh');
    expect(matchEmoteNameToAnim('peepoXddd')).toBe('laugh');
  });
});

function detectEmoteNameOrText(text: string) {
  return detectEmoteAnimation(text, []);
}

describe('интеграция эмоут-анимаций в World', () => {
  it('запускает sad/dance от Twitch и 7TV/BTTV эмоутов и возвращает в idle после завершения', () => {
    const words = new Map([
      ['peepoSad', 'https://cdn.7tv.app/emote/abc/1x.webp'],
      ['peepoPls', 'https://cdn.7tv.app/emote/def/1x.webp'],
    ]);
    const w = makeWorld({ wordEmotes: () => words });

    w.onChat({ userId: '1', login: 'u1', displayName: 'U1', text: 'привет', now: 0 });
    let t = run(w, 0, 15_000);
    expect(w.snapshot()[0]!.a).toBe('idle');

    // 7TV эмоут с подстрокой sad
    w.onChat({ userId: '1', login: 'u1', displayName: 'U1', text: 'эх peepoSad', now: t });
    w.tick(t);
    expect(w.snapshot()[0]!.a).toBe('sad');

    // По истечении длительности возвращается в idle
    t = run(w, t, 5000);
    expect(w.snapshot()[0]!.a).toBe('idle');

    // Twitch IRC эмоут с подстрокой dance (регистр не важен)
    const ircMsg = 'го MegaDANCE';
    w.onChat({
      userId: '1',
      login: 'u1',
      displayName: 'U1',
      text: ircMsg,
      emotes: [{ start: 3, end: 11, url: 'https://static-cdn.jtvnw.net/emoticons/v2/999/default/dark/1.0' }],
      now: t,
    });
    w.tick(t);
    expect(w.snapshot()[0]!.a).toBe('dance');

    t = run(w, t, 5000);
    expect(w.snapshot()[0]!.a).toBe('idle');

    // 7TV эмоут с pls
    w.onChat({ userId: '1', login: 'u1', displayName: 'U1', text: 'peepoPls', now: t });
    w.tick(t);
    expect(w.snapshot()[0]!.a).toBe('dance');
  });

  it('сохраняет сидячую позу (sit) на скамейке и передаёт ea для верхней части тела', () => {
    const words = new Map([['catJAM', 'https://cdn.7tv.app/emote/jam/1x.webp']]);
    const w = makeWorld({ location: winter, wordEmotes: () => words, presenceTtlMs: 60_000, manualMoveTtlMs: 30_000 });
    w.moveCharacter({ userId: '1', login: 'u1', displayName: 'U1', x: 210, y: 330, now: 0 });
    let t = run(w, 0, 20_000);
    expect(w.snapshot()[0]).toMatchObject({ a: 'sit' });

    w.onChat({ userId: '1', login: 'u1', displayName: 'U1', text: 'catJAM', now: t });
    w.tick(t);
    expect(w.snapshot()[0]).toMatchObject({ a: 'sit', ea: 'dance' });

    t = run(w, t, 5000);
    const after = w.snapshot()[0]!;
    expect(after.a).toBe('sit');
    expect(after.ea).toBeUndefined();
  });

  it('меняет анимацию в соответствии с очередью облачков и сбрасывается при ходьбе', () => {
    const words = new Map([
      ['Sadge', 'https://cdn.7tv.app/emote/s/1x.webp'],
      ['peepoPls', 'https://cdn.7tv.app/emote/p/1x.webp'],
    ]);
    const w = makeWorld({ wordEmotes: () => words });
    w.onChat({ userId: '1', login: 'u1', displayName: 'U1', text: 'начало', now: 0 });
    let t = run(w, 0, 15_000);

    w.onChat({ userId: '1', login: 'u1', displayName: 'U1', text: 'Sadge', now: t });
    w.onChat({ userId: '1', login: 'u1', displayName: 'U1', text: 'peepoPls', now: t });
    w.tick(t);
    expect(w.snapshot()[0]!.a).toBe('sad');

    // После окончания первого облачка включается второе и его анимация
    t = run(w, t, 3000);
    expect(w.snapshot()[0]!.a).toBe('dance');

    // Ручное перемещение отменяет эмоут-анимацию и переключает на walk
    w.moveCharacter({ userId: '1', login: 'u1', displayName: 'U1', x: 100, y: 200, now: t });
    t = run(w, t, 200);
    expect(w.snapshot()[0]!.a).toBe('walk');
  });

  it('запускает и сбрасывает анимации вручную через playAnimation (включая сидя на скамейке)', () => {
    const w = makeWorld({ location: winter, presenceTtlMs: 60_000, manualMoveTtlMs: 30_000 });
    w.onChat({ userId: '1', login: 'u1', displayName: 'U1', text: 'привет', now: 0 });
    let t = run(w, 0, 15_000);
    expect(w.snapshot()[0]!.a).toBe('idle');

    w.playAnimation({ userId: '1', login: 'u1', displayName: 'U1', anim: 'dance', now: t });
    w.tick(t);
    expect(w.snapshot()[0]!.a).toBe('dance');

    // Через 4 секунды всё ещё активна, через 9 секунд возвращается в idle
    t = run(w, t, 4000);
    expect(w.snapshot()[0]!.a).toBe('dance');
    t = run(w, t, 5000);
    expect(w.snapshot()[0]!.a).toBe('idle');

    // Сброс командой idle
    w.playAnimation({ userId: '1', login: 'u1', displayName: 'U1', anim: 'laugh', now: t });
    w.tick(t);
    expect(w.snapshot()[0]!.a).toBe('laugh');
    w.playAnimation({ userId: '1', login: 'u1', displayName: 'U1', anim: 'idle', now: t });
    w.tick(t);
    expect(w.snapshot()[0]!.a).toBe('idle');

    // Сидя на скамейке передаёт ea
    w.moveCharacter({ userId: '1', login: 'u1', displayName: 'U1', x: 210, y: 330, now: t });
    t = run(w, t, 20_000);
    w.playAnimation({ userId: '1', login: 'u1', displayName: 'U1', anim: 'wave', now: t });
    w.tick(t);
    expect(w.snapshot()[0]).toMatchObject({ a: 'sit', ea: 'wave' });

    // Анимация лежачего сна работает стоя, сбрасывается при ходьбе и броске снежка
    w.moveCharacter({ userId: '1', login: 'u1', displayName: 'U1', x: 100, y: 200, now: t });
    t = run(w, t, 20_000);
    w.playAnimation({ userId: '1', login: 'u1', displayName: 'U1', anim: 'sleepLie', now: t });
    w.tick(t);
    expect(w.snapshot()[0]!.a).toBe('sleepLie');
    w.throwSnowball({ userId: '1', login: 'u1', displayName: 'U1', x: 140, y: 200, now: t });
    w.tick(t);
    expect(w.snapshot()[0]!.a).toBe('idle');
  });
});

describe('протокол и обработчик ручных анимаций', () => {
  it('валидирует сообщения playAnim в parseClientMessage', () => {
    expect(parseClientMessage('{"type":"playAnim","anim":"dance"}')).toEqual({ type: 'playAnim', anim: 'dance' });
    expect(parseClientMessage('{"type":"playAnim","anim":"laugh"}')).toEqual({ type: 'playAnim', anim: 'laugh' });
    expect(parseClientMessage('{"type":"playAnim","anim":"sleepLie"}')).toEqual({ type: 'playAnim', anim: 'sleepLie' });
    expect(parseClientMessage('{"type":"playAnim","anim":"idle"}')).toEqual({ type: 'playAnim', anim: 'idle' });
    expect(parseClientMessage('{"type":"playAnim","anim":"walk"}')).toBeNull();
    expect(parseClientMessage('{"type":"playAnim","anim":"sit"}')).toBeNull();
    expect(parseClientMessage('{"type":"playAnim","anim":"unknown"}')).toBeNull();
  });

  it('требует авторизацию и передаёт playAnim из ClientHandler', () => {
    const store = new Store(':memory:');
    const cat: SkinCatalog = { defaults: ['p1'], selectable: ['p1'], private: [], bot: 'robot' };
    const secret = 'x'.repeat(32);
    const played: string[] = [];
    const h = new ClientHandler({
      store,
      catalog: cat,
      adminIds: new Set(),
      sessionSecret: secret,
      applySkin: () => undefined,
      playAnim: (u, anim) => played.push(`${u.userId}:${anim}`),
      now: () => 1000,
    });
    const out: ServerMessage[] = [];
    const conn: Conn = { send: (m) => out.push(m), session: null };

    h.handle(conn, { type: 'playAnim', anim: 'dance' });
    expect(played).toEqual([]);
    expect(out.at(-1)).toMatchObject({ type: 'error', code: 'auth' });

    h.handle(conn, {
      type: 'auth',
      token: createSessionToken({ uid: '42', login: 'u42', name: 'U42' }, secret, 1000, 60_000),
    });
    h.handle(conn, { type: 'playAnim', anim: 'laugh' });
    h.handle(conn, { type: 'playAnim', anim: 'idle' });
    expect(played).toEqual(['42:laugh', '42:idle']);
  });
});

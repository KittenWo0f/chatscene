import type { AnimName } from './protocol.js';

interface EmoteRule {
  anim: AnimName;
  exactCaseSensitive?: readonly string[];
  substrings?: readonly string[];
  tokens?: readonly string[];
}

const EMOTE_RULES: readonly EmoteRule[] = [
  {
    anim: 'sad',
    exactCaseSensitive: [':(', ':-(', ":'(", ":'-(", 'T_T', ';_;', ';-;', 'Q_Q', 'q_q', '</3'],
    substrings: [
      'sad',
      'cry',
      'sob',
      'frown',
      'tears',
      'tear',
      'biblethump',
      'feelsbad',
      'pepehands',
      'despair',
      'depress',
      'grief',
      'sorrow',
      'sorry',
      'mourn',
      'gloomy',
      'unhappy',
      'heartbreak',
      'broken',
    ],
    tokens: ['rip', 'pain', 'oof'],
  },
  {
    anim: 'dance',
    substrings: [
      'dance',
      'danc',
      'pls',
      'vibe',
      'boogie',
      'disco',
      'rave',
      'twerk',
      'groove',
      'jiggle',
      'shuffle',
      'headbang',
      'salsa',
      'waltz',
      'catjam',
      'peepojam',
    ],
    tokens: ['jam', 'party', 'nodders', 'bop', 'hop'],
  },
  {
    anim: 'wave',
    exactCaseSensitive: ['o/', '\\o/', '\\o'],
    substrings: [
      'wave',
      'greet',
      'hello',
      'howdy',
      'welcome',
      'farewell',
      'goodbye',
      'heyguys',
      'vohiyo',
      'peepohey',
      'peepobye',
      'peepoleave',
    ],
    tokens: ['hi', 'hey', 'bye', 'cya', 'hewwo', 'henlo', 'salute'],
  },
  {
    anim: 'laugh',
    exactCaseSensitive: [':D', ':-D', 'xD', 'XD'],
    substrings: [
      'laugh',
      'kekw',
      'omegalul',
      'lulw',
      'pepelaugh',
      'rofl',
      'lmao',
      'haha',
      'hehe',
      'giggle',
      'chuckle',
      '4head',
      'xddd',
      'xdd',
      'dxd',
      'xdx',
    ],
    tokens: ['lul', 'kek', 'lol', 'xd', 'icant'],
  },
  {
    anim: 'angry',
    exactCaseSensitive: ['>:(', '>:-('],
    substrings: [
      'angry',
      'rage',
      'mald',
      'madge',
      'dansgame',
      'swiftrage',
      'pjsalt',
      'furious',
      'bonk',
      'slap',
      'punch',
      'scream',
      'grr',
    ],
    tokens: ['mad', 'salt', 'salty', 'hate'],
  },
  {
    anim: 'sleep',
    substrings: [
      'sleep',
      'zzz',
      'yawn',
      'tired',
      'bedge',
      'snooze',
      'snore',
      'residentsleeper',
      'drowsy',
      'cozy',
      'comfy',
    ],
    tokens: ['nap', 'bed', 'eepy', 'gn'],
  },
  {
    anim: 'love',
    exactCaseSensitive: ['<3'],
    substrings: [
      'love',
      'heart',
      'kiss',
      'hug',
      'uwu',
      'ayaya',
      'blush',
      'cute',
      'peepohappy',
      'widepeepohappy',
      'adorable',
      'cuddle',
      'smooch',
    ],
    tokens: ['owo', 'shy', 'boop'],
  },
  {
    anim: 'panic',
    exactCaseSensitive: ['D:'],
    substrings: [
      'monka',
      'panic',
      'notlikethis',
      'wutface',
      'scared',
      'fear',
      'shock',
      'terrified',
      'uhoh',
      'ohno',
      'nervous',
      'anxious',
    ],
    tokens: ['wut', 'omg', 'wtf'],
  },
  {
    anim: 'cheer',
    substrings: [
      'pog',
      'hype',
      'clap',
      'cheer',
      'hypers',
      'letsgo',
      'flex',
      'victory',
      'champ',
      'celebrate',
      'bravo',
      'kreygasm',
      'feelsgood',
      'happy',
      'congrats',
      'ggwp',
    ],
    tokens: ['gg', 'ez', 'win', 'wooo', 'woo', 'yay', 'yey', 'chad', 'gigachad'],
  },
];

const EMOJI_RULES: readonly { anim: AnimName; chars: readonly string[] }[] = [
  { anim: 'sad', chars: ['😢', '😭', '😔', '😞', '😟', '☹', '🙁', '😣', '😖', '😫', '😩', '🥺', '😿', '💔'] },
  { anim: 'dance', chars: ['💃', '🕺', '🪩', '🎶', '🎵'] },
  { anim: 'wave', chars: ['👋', '🫡'] },
  { anim: 'laugh', chars: ['😂', '🤣', '😆', '😹', '🤭'] },
  { anim: 'angry', chars: ['😡', '🤬', '😠', '💢', '😤', '👿'] },
  { anim: 'sleep', chars: ['😴', '💤', '🥱', '😪'] },
  { anim: 'love', chars: ['❤️', '❤', '💖', '💗', '💓', '💞', '💕', '💘', '💝', '😍', '🥰', '😘', '😚', '🤗', '🫶', '🥹'] },
  { anim: 'panic', chars: ['😱', '😨', '😰', '😳', '🤯', '😬', '🙀'] },
  { anim: 'cheer', chars: ['🎉', '🎊', '🙌', '👏', '🔥', '🤩', '🏆', '🥳', '💪'] },
];

const TEXT_SMILEY_MAP: ReadonlyMap<string, AnimName> = (() => {
  const map = new Map<string, AnimName>();
  for (const rule of EMOTE_RULES) {
    for (const s of rule.exactCaseSensitive ?? []) map.set(s, rule.anim);
  }
  return map;
})();

const TEXT_SMILEY_LOWER_MAP: ReadonlyMap<string, AnimName> = new Map([
  ['xdd', 'laugh'],
  ['xddd', 'laugh'],
  ['dxd', 'laugh'],
  ['xdx', 'laugh'],
]);

/** Разбивает имя эмоута на слова в нижнем регистре по границам CamelCase, цифр и разделителей. */
function splitEmoteTokens(name: string): string[] {
  return name
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/([a-zA-Z])(\d)|(\d)([a-zA-Z])/g, '$1$3 $2$4')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/** Определяет анимацию персонажа по названию конкретного эмоута (без учёта регистра). */
export function matchEmoteNameToAnim(name: string): AnimName | null {
  const trimmed = name.trim();
  if (!trimmed) return null;

  const exact = TEXT_SMILEY_MAP.get(trimmed) ?? TEXT_SMILEY_LOWER_MAP.get(trimmed.toLowerCase());
  if (exact) return exact;

  const lower = trimmed.toLowerCase();
  const tokens = splitEmoteTokens(trimmed);

  for (const rule of EMOTE_RULES) {
    if (rule.substrings?.some((sub) => lower.includes(sub))) return rule.anim;
    if (rule.tokens?.some((tok) => tokens.includes(tok))) return rule.anim;
  }

  return null;
}

/** Ищет классические текстовые смайлики и Unicode-эмодзи в сообщении (слева направо). */
function detectEmojiOrSmileyInText(text: string): AnimName | null {
  const matches: { index: number; anim: AnimName }[] = [];

  for (const rule of EMOJI_RULES) {
    for (const ch of rule.chars) {
      const idx = text.indexOf(ch);
      if (idx !== -1) matches.push({ index: idx, anim: rule.anim });
    }
  }

  let cursor = 0;
  for (const part of text.split(/(\s+)/)) {
    const cleanLower = part.toLowerCase().replace(/^[.,!?;:()[\]{}"'«»~]+|[.,!?;:()[\]{}"'«»~]+$/g, '');
    const direct = TEXT_SMILEY_MAP.get(part) ?? TEXT_SMILEY_LOWER_MAP.get(part.toLowerCase()) ?? TEXT_SMILEY_LOWER_MAP.get(cleanLower);
    if (direct) matches.push({ index: cursor, anim: direct });
    cursor += part.length;
  }

  if (matches.length === 0) return null;
  matches.sort((a, b) => a.index - b.index);
  return matches[0]!.anim;
}

/**
 * Подбирает анимацию персонажа по отправленным эмоутам (Twitch IRC, 7TV, BTTV)
 * и стандартным эмодзи/смайликам в сообщении.
 */
export function detectEmoteAnimation(text: string, emoteTokens: readonly string[]): AnimName | null {
  for (const token of emoteTokens) {
    const matched = matchEmoteNameToAnim(token);
    if (matched) return matched;
  }
  return detectEmojiOrSmileyInText(text);
}

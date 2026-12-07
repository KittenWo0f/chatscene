import { badgeKey, isAllowedBadgeUrl, type BadgeCatalogEntry, type ChatBadge, type ChatRole } from '@chatscene/shared';

const DEFAULT_BADGE_TITLES: Readonly<Record<string, string>> = {
  broadcaster: 'Стример',
  moderator: 'Модератор',
  lead_moderator: 'Старший модератор',
  vip: 'VIP',
  subscriber: 'Подписчик',
  founder: 'Основатель',
  premium: 'Prime Gaming',
  partner: 'Партнёр Twitch',
  turbo: 'Twitch Turbo',
  bits: 'Bits',
  'sub-gifter': 'Подарил подписки',
  'sub-gift-leader': 'Лидер по подаркам',
  'artist-badge': 'Художник канала',
  staff: 'Сотрудник Twitch',
  admin: 'Администратор Twitch',
  global_mod: 'Глобальный модератор',
};

const SVG_NS = 'http://www.w3.org/2000/svg';

function svgEl<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string>): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
}

/**
 * Собирает итоговый упорядоченный список беджей пользователя.
 * Если Twitch IRC беджи уже включают роль, дубли не добавляются;
 * если беджей нет (например, пользователь вошёл с сайта без сообщения в IRC), добавляет бедж роли.
 */
export function resolveDisplayBadges(badges?: readonly ChatBadge[], role?: ChatRole): ChatBadge[] {
  const out: ChatBadge[] = [];
  const seen = new Set<string>();

  for (const b of badges ?? []) {
    const key = badgeKey(b.id, b.version);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ id: b.id, version: b.version });
  }

  if (role === 'broadcaster' && !out.some((b) => b.id === 'broadcaster')) {
    out.unshift({ id: 'broadcaster', version: '1' });
  } else if (role === 'mod' && !out.some((b) => b.id === 'moderator' || b.id === 'lead_moderator')) {
    out.unshift({ id: 'moderator', version: '1' });
  } else if (role === 'vip' && !out.some((b) => b.id === 'vip')) {
    out.unshift({ id: 'vip', version: '1' });
  }

  return out;
}

export function resolveBadgeMeta(
  badge: ChatBadge,
  catalog: ReadonlyMap<string, BadgeCatalogEntry>,
): { url: string | null; title: string } {
  const entry = catalog.get(badgeKey(badge.id, badge.version));
  const url = entry && isAllowedBadgeUrl(entry.url) ? entry.url : null;
  let title = entry?.title?.trim() || DEFAULT_BADGE_TITLES[badge.id] || badge.id;
  if (title === 'Broadcaster') title = 'Стример';
  else if (title === 'Moderator') title = 'Модератор';
  return { url, title };
}

function buildFallbackSvg(id: string, title: string, extraClass?: string): SVGSVGElement | null {
  const mk = (bg: string, children: SVGElement[]): SVGSVGElement => {
    const svg = svgEl('svg', {
      viewBox: '0 0 18 18',
      width: '18',
      height: '18',
      role: 'img',
      'aria-label': title,
    });
    svg.setAttribute('class', ['cs-chat-badge', 'cs-chat-badge-svg', extraClass].filter(Boolean).join(' '));
    const titleNode = document.createElementNS(SVG_NS, 'title');
    titleNode.textContent = title;
    svg.appendChild(titleNode);
    svg.appendChild(svgEl('rect', { x: '0', y: '0', width: '18', height: '18', rx: '4', fill: bg }));
    for (const c of children) svg.appendChild(c);
    return svg;
  };

  switch (id) {
    case 'broadcaster':
      return mk('#e91916', [
        svgEl('rect', { x: '3.2', y: '5.2', width: '8', height: '7.6', rx: '1.4', fill: '#fff' }),
        svgEl('path', { d: 'M11.6 7.4L14.8 5.4v7.2l-3.2-2z', fill: '#fff' }),
      ]);
    case 'moderator':
    case 'lead_moderator':
      return mk('#00ad03', [
        svgEl('path', {
          d: 'M13.8 3.6l.6.6-5.2 6.1 1.3 1.3-.9.9-1.4-1.4-2.5 2.5-1.1-1.1 2.5-2.5-1.4-1.4.9-.9 1.3 1.3z',
          fill: '#fff',
        }),
      ]);
    case 'vip':
      return mk('#e005b9', [
        svgEl('path', {
          d: 'M5.5 4.2h7l2.5 3.6-6 6.7-6-6.7z',
          fill: '#fff',
        }),
      ]);
    case 'subscriber':
      return mk('#9146ff', [
        svgEl('path', {
          d: 'M9 3.4l1.65 3.45 3.8.52-2.77 2.66.68 3.77L9 11.98 5.64 13.8l.68-3.77L3.55 7.37l3.8-.52z',
          fill: '#fff',
        }),
      ]);
    case 'founder':
      return mk('#7c3aed', [
        svgEl('path', {
          d: 'M3.5 12.6L4.6 5.6l3 2.8L9 4.5l1.4 3.9 3-2.8 1.1 7z',
          fill: '#fde047',
        }),
      ]);
    case 'premium':
      return mk('#0099fe', [
        svgEl('path', {
          d: 'M3.4 12.6l1.1-6.2 3 2.5L9 5.2l1.5 3.7 3-2.5 1.1 6.2z',
          fill: '#fff',
        }),
      ]);
    case 'partner':
      return mk('#9146ff', [
        svgEl('path', {
          d: 'M4.5 9.2l3 3 6-6.2',
          fill: 'none',
          stroke: '#fff',
          'stroke-width': '2.2',
          'stroke-linecap': 'round',
          'stroke-linejoin': 'round',
        }),
      ]);
    case 'turbo':
      return mk('#593695', [
        svgEl('path', {
          d: 'M10.2 3.2L5.2 9.8h3.5l-.9 5 5-6.6H9.3z',
          fill: '#fff',
        }),
      ]);
    case 'bits':
      return mk('#6d28d9', [
        svgEl('path', { d: 'M9 3.2l4.5 5.8L9 14.8 4.5 9z', fill: '#f59e0b' }),
        svgEl('path', { d: 'M9 3.2l4.5 5.8H9z', fill: '#fde68a', opacity: '0.65' }),
      ]);
    case 'sub-gifter':
    case 'sub-gift-leader':
      return mk('#0284c7', [
        svgEl('rect', { x: '4', y: '7', width: '10', height: '7', rx: '1.2', fill: '#fff' }),
        svgEl('rect', { x: '8.1', y: '7', width: '1.8', height: '7', fill: '#0284c7' }),
        svgEl('path', { d: 'M6 5.5c0-1 .8-1.7 1.7-1.7 1 0 1.3 1.2 1.3 2.7H6.8c-.5 0-.8-.4-.8-1zm6 0c0-1-.8-1.7-1.7-1.7-1 0-1.3 1.2-1.3 2.7h2.2c.5 0 .8-.4.8-1z', fill: '#fff' }),
      ]);
    case 'artist-badge':
      return mk('#db2777', [
        svgEl('circle', { cx: '9', cy: '9', r: '4.6', fill: '#fff' }),
        svgEl('circle', { cx: '7.4', cy: '7.8', r: '0.9', fill: '#db2777' }),
        svgEl('circle', { cx: '10.6', cy: '7.8', r: '0.9', fill: '#2563eb' }),
        svgEl('circle', { cx: '9', cy: '10.8', r: '0.9', fill: '#16a34a' }),
      ]);
    case 'staff':
    case 'admin':
    case 'global_mod':
      return mk('#1f2937', [
        svgEl('path', { d: 'M9 3.2l5 2v4c0 3.2-2.1 5.4-5 6.4-2.9-1-5-3.2-5-6.4v-4z', fill: '#38bdf8' }),
      ]);
    default:
      return null;
  }
}

function buildFallbackNode(badge: ChatBadge, title: string, extraClass?: string): HTMLElement | SVGSVGElement {
  const svg = buildFallbackSvg(badge.id, title, extraClass);
  if (svg) return svg;
  const span = document.createElement('span');
  span.className = ['cs-chat-badge', 'cs-chat-badge-fallback', extraClass].filter(Boolean).join(' ');
  span.title = title;
  span.setAttribute('aria-label', title);
  span.textContent = badge.id.replace(/[_-]+/g, '').slice(0, 2).toUpperCase() || '★';
  return span;
}

export function createBadgeElement(
  badge: ChatBadge,
  catalog: ReadonlyMap<string, BadgeCatalogEntry>,
  extraClass?: string,
): HTMLElement | SVGSVGElement {
  const meta = resolveBadgeMeta(badge, catalog);
  if (meta.url) {
    const img = document.createElement('img');
    img.className = ['cs-chat-badge', 'cs-chat-badge-img', extraClass].filter(Boolean).join(' ');
    img.src = meta.url;
    img.alt = meta.title;
    img.title = meta.title;
    img.loading = 'lazy';
    img.decoding = 'async';
    img.referrerPolicy = 'no-referrer';
    img.onerror = () => {
      const fb = buildFallbackNode(badge, meta.title, extraClass);
      img.replaceWith(fb);
    };
    return img;
  }
  return buildFallbackNode(badge, meta.title, extraClass);
}

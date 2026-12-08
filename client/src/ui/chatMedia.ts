import type { TelegramPostInfo, TweetLinkInfo, YouTubeLinkInfo } from '../linkPreview.js';
import { playSvgIcon, telegramSvgIcon, xSvgIcon } from './icons.js';

interface TweetPreviewMeta {
  id: string;
  authorName: string;
  authorHandle: string;
  authorAvatar?: string;
  text: string;
  createdAt?: string;
  images: string[];
  hasVideo?: boolean;
  replies?: number;
  retweets?: number;
  likes?: number;
  quote?: {
    authorName: string;
    authorHandle: string;
    text: string;
  };
}

interface TelegramPreviewMeta {
  channel: string;
  postId: string;
  authorName: string;
  authorAvatar?: string;
  text: string;
  createdAt?: string;
  views?: string;
  images: string[];
  hasVideo?: boolean;
}

export interface ChatMediaContext {
  httpBase: string;
  onImageClick: (url: string) => void;
  onMediaLayout: () => void;
}

export function formatChatTime(ts: number): string {
  try {
    return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

function formatCompactCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
  return String(n);
}

function formatPostDate(raw?: string): string {
  if (!raw) return '';
  const ts = Date.parse(raw);
  if (!Number.isFinite(ts)) return raw;
  try {
    const d = new Date(ts);
    const sameYear = d.getFullYear() === new Date().getFullYear();
    return d.toLocaleDateString('ru-RU', {
      day: 'numeric',
      month: 'short',
      ...(sameYear ? {} : { year: 'numeric' }),
    });
  } catch {
    return '';
  }
}

export class ChatMediaClient {
  private readonly ytMetaCache = new Map<string, Promise<{ title: string; author: string } | null>>();
  private readonly imgProbeCache = new Map<string, Promise<{ isImage: boolean; url?: string }>>();
  private readonly tweetMetaCache = new Map<string, Promise<TweetPreviewMeta | null>>();
  private readonly tgMetaCache = new Map<string, Promise<TelegramPreviewMeta | null>>();

  constructor(private readonly ctx: ChatMediaContext) {}

  private fetchYouTubeMeta(id: string): Promise<{ title: string; author: string } | null> {
    let p = this.ytMetaCache.get(id);
    if (!p) {
      p = (async () => {
        try {
          const res = await fetch(`${this.ctx.httpBase}/yt-meta?v=${encodeURIComponent(id)}`);
          if (!res.ok) return null;
          const data = (await res.json()) as { title?: unknown; author?: unknown };
          const title = typeof data.title === 'string' ? data.title.trim() : '';
          const author = typeof data.author === 'string' ? data.author.trim() : '';
          return title ? { title, author } : null;
        } catch {
          return null;
        }
      })();
      this.ytMetaCache.set(id, p);
    }
    return p;
  }

  probeImageUrl(url: string): Promise<{ isImage: boolean; url?: string }> {
    let p = this.imgProbeCache.get(url);
    if (!p) {
      p = (async () => {
        try {
          const res = await fetch(`${this.ctx.httpBase}/img-check?u=${encodeURIComponent(url)}`);
          if (!res.ok) return { isImage: false };
          const data = (await res.json()) as { isImage?: unknown; url?: unknown };
          if (data.isImage !== true) return { isImage: false };
          const finalUrl = typeof data.url === 'string' && /^https?:\/\//i.test(data.url) ? data.url : url;
          return { isImage: true, url: finalUrl };
        } catch {
          return { isImage: false };
        }
      })();
      this.imgProbeCache.set(url, p);
    }
    return p;
  }

  private fetchTweetMeta(tweet: TweetLinkInfo): Promise<TweetPreviewMeta | null> {
    let p = this.tweetMetaCache.get(tweet.id);
    if (!p) {
      p = (async () => {
        try {
          const res = await fetch(
            `${this.ctx.httpBase}/tweet-meta?u=${encodeURIComponent(tweet.user)}&id=${encodeURIComponent(tweet.id)}`,
          );
          if (!res.ok) return null;
          const data = (await res.json()) as Partial<TweetPreviewMeta>;
          const text = typeof data.text === 'string' ? data.text.trim() : '';
          const images = Array.isArray(data.images)
            ? data.images.filter((u): u is string => typeof u === 'string' && /^https:\/\//i.test(u)).slice(0, 4)
            : [];
          if (!text && images.length === 0) return null;
          return {
            id: tweet.id,
            authorName: typeof data.authorName === 'string' && data.authorName.trim() ? data.authorName.trim() : `@${tweet.user}`,
            authorHandle: typeof data.authorHandle === 'string' ? data.authorHandle.trim() : tweet.user !== 'i' ? tweet.user : '',
            ...(typeof data.authorAvatar === 'string' && /^https:\/\//i.test(data.authorAvatar)
              ? { authorAvatar: data.authorAvatar }
              : {}),
            text,
            ...(typeof data.createdAt === 'string' ? { createdAt: data.createdAt } : {}),
            images,
            ...(data.hasVideo ? { hasVideo: true } : {}),
            ...(typeof data.replies === 'number' ? { replies: data.replies } : {}),
            ...(typeof data.retweets === 'number' ? { retweets: data.retweets } : {}),
            ...(typeof data.likes === 'number' ? { likes: data.likes } : {}),
            ...(data.quote && typeof data.quote.text === 'string' && data.quote.text.trim()
              ? {
                  quote: {
                    authorName: typeof data.quote.authorName === 'string' ? data.quote.authorName : '',
                    authorHandle: typeof data.quote.authorHandle === 'string' ? data.quote.authorHandle : '',
                    text: data.quote.text.trim(),
                  },
                }
              : {}),
          };
        } catch {
          return null;
        }
      })();
      this.tweetMetaCache.set(tweet.id, p);
    }
    return p;
  }

  private fetchTelegramMeta(post: TelegramPostInfo): Promise<TelegramPreviewMeta | null> {
    const key = `${post.channel.toLowerCase()}/${post.postId}`;
    let p = this.tgMetaCache.get(key);
    if (!p) {
      p = (async () => {
        try {
          const res = await fetch(
            `${this.ctx.httpBase}/tg-meta?c=${encodeURIComponent(post.channel)}&p=${encodeURIComponent(post.postId)}`,
          );
          if (!res.ok) return null;
          const data = (await res.json()) as Partial<TelegramPreviewMeta>;
          const text = typeof data.text === 'string' ? data.text.trim() : '';
          const images = Array.isArray(data.images)
            ? data.images.filter((u): u is string => typeof u === 'string' && /^https:\/\//i.test(u)).slice(0, 4)
            : [];
          if (!text && images.length === 0 && !data.hasVideo) return null;
          return {
            channel: post.channel,
            postId: post.postId,
            authorName: typeof data.authorName === 'string' && data.authorName.trim() ? data.authorName.trim() : post.channel,
            ...(typeof data.authorAvatar === 'string' && /^https:\/\//i.test(data.authorAvatar)
              ? { authorAvatar: data.authorAvatar }
              : {}),
            text,
            ...(typeof data.createdAt === 'string' ? { createdAt: data.createdAt } : {}),
            ...(typeof data.views === 'string' && data.views.trim() ? { views: data.views.trim() } : {}),
            images,
            ...(data.hasVideo ? { hasVideo: true } : {}),
          };
        } catch {
          return null;
        }
      })();
      this.tgMetaCache.set(key, p);
    }
    return p;
  }

  buildImagePreview(url: string, container: HTMLElement): HTMLElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'cs-img-preview';
    btn.title = 'Увеличить изображение';
    btn.setAttribute('aria-label', 'Открыть изображение');

    const img = document.createElement('img');
    img.src = url;
    img.alt = 'Изображение из чата';
    img.loading = 'lazy';
    img.decoding = 'async';
    img.referrerPolicy = 'no-referrer';
    img.onload = () => this.ctx.onMediaLayout();
    img.onerror = () => {
      btn.remove();
      if (container.childElementCount === 0) container.remove();
    };

    btn.appendChild(img);
    btn.onclick = () => this.ctx.onImageClick(url);
    return btn;
  }

  buildYouTubePreview(video: YouTubeLinkInfo): HTMLElement {
    const card = document.createElement('div');
    card.className = 'cs-yt-card';

    const mediaSlot = document.createElement('div');
    const meta = document.createElement('div');
    meta.className = 'cs-yt-meta';

    const titleEl = document.createElement('div');
    titleEl.className = 'cs-yt-title';
    titleEl.textContent = 'YouTube видео';

    const authorEl = document.createElement('div');
    authorEl.className = 'cs-yt-author';
    authorEl.style.display = 'none';

    const actions = document.createElement('div');
    actions.className = 'cs-yt-actions';

    const extLink = document.createElement('a');
    extLink.className = 'cs-yt-ext';
    extLink.href = video.watchUrl;
    extLink.target = '_blank';
    extLink.rel = 'noopener noreferrer';
    extLink.textContent = 'Открыть на YouTube';

    const collapseBtn = document.createElement('button');
    collapseBtn.type = 'button';
    collapseBtn.className = 'cs-yt-collapse';
    collapseBtn.textContent = 'Свернуть';
    collapseBtn.style.display = 'none';

    actions.append(extLink, collapseBtn);
    meta.append(titleEl, authorEl, actions);

    const showThumbnail = (): void => {
      const thumbWrap = document.createElement('div');
      thumbWrap.className = 'cs-yt-thumb-wrap';
      thumbWrap.onclick = () => showPlayer();

      const thumb = document.createElement('img');
      thumb.className = 'cs-yt-thumb';
      thumb.src = `https://i.ytimg.com/vi/${video.id}/hqdefault.jpg`;
      thumb.alt = titleEl.textContent || 'YouTube превью';
      thumb.loading = 'lazy';
      thumb.decoding = 'async';
      thumb.referrerPolicy = 'no-referrer';
      thumb.onload = () => this.ctx.onMediaLayout();

      const badge = document.createElement('span');
      badge.className = 'cs-yt-badge';
      badge.textContent = 'YouTube';

      const playBtn = document.createElement('button');
      playBtn.type = 'button';
      playBtn.className = 'cs-yt-play';
      playBtn.setAttribute('aria-label', 'Воспроизвести видео');
      playBtn.appendChild(playSvgIcon());

      thumbWrap.append(thumb, badge, playBtn);
      collapseBtn.style.display = 'none';
      mediaSlot.replaceChildren(thumbWrap);
    };

    const showPlayer = (): void => {
      const wrap = document.createElement('div');
      wrap.className = 'cs-yt-player';
      const frame = document.createElement('iframe');
      frame.className = 'cs-yt-frame';
      const startParam = video.startSec ? `&start=${video.startSec}` : '';
      frame.src = `https://www.youtube-nocookie.com/embed/${video.id}?autoplay=1&rel=0${startParam}`;
      frame.allow = 'accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture';
      frame.allowFullscreen = true;
      frame.referrerPolicy = 'strict-origin-when-cross-origin';
      frame.title = titleEl.textContent || 'YouTube видео';
      wrap.appendChild(frame);
      collapseBtn.style.display = 'inline-block';
      mediaSlot.replaceChildren(wrap);
      this.ctx.onMediaLayout();
    };

    collapseBtn.onclick = () => showThumbnail();
    showThumbnail();

    void this.fetchYouTubeMeta(video.id).then((info) => {
      if (!info || !card.isConnected) return;
      titleEl.textContent = info.title;
      const thumbImg = card.querySelector('.cs-yt-thumb') as HTMLImageElement | null;
      if (thumbImg) thumbImg.alt = info.title;
      if (info.author) {
        authorEl.textContent = info.author;
        authorEl.style.display = 'block';
      }
    });

    card.append(mediaSlot, meta);
    return card;
  }

  private buildSocialCard(opts: {
    platform: 'x' | 'tg';
    url: string;
    initialTitle: string;
    initialSub: string;
    linkLabel: string;
  }) {
    const card = document.createElement('div');
    card.className = `cs-social-card ${opts.platform === 'x' ? 'is-x' : 'is-tg'}`;

    const head = document.createElement('div');
    head.className = 'cs-social-head';

    const avatarSlot = document.createElement('div');
    avatarSlot.className = 'cs-social-avatar-fallback';
    avatarSlot.appendChild(opts.platform === 'x' ? xSvgIcon() : telegramSvgIcon());

    const authorCol = document.createElement('div');
    authorCol.className = 'cs-social-author-col';

    const authorNameEl = document.createElement('div');
    authorNameEl.className = 'cs-social-author-name';
    authorNameEl.textContent = opts.initialTitle;

    const authorSubEl = document.createElement('div');
    authorSubEl.className = 'cs-social-author-sub';
    authorSubEl.textContent = opts.initialSub;
    authorSubEl.style.display = opts.initialSub ? 'block' : 'none';

    authorCol.append(authorNameEl, authorSubEl);

    const badgeEl = document.createElement('span');
    badgeEl.className = 'cs-social-platform';
    badgeEl.appendChild(opts.platform === 'x' ? xSvgIcon() : telegramSvgIcon());

    head.append(avatarSlot, authorCol, badgeEl);

    const textEl = document.createElement('div');
    textEl.className = 'cs-social-text is-loading';
    textEl.textContent = 'Загрузка предпросмотра...';

    const extraSlot = document.createElement('div');
    extraSlot.className = 'cs-social-extra';
    extraSlot.style.display = 'none';

    const foot = document.createElement('div');
    foot.className = 'cs-social-foot';

    const metaEl = document.createElement('span');
    metaEl.className = 'cs-social-meta';
    metaEl.style.display = 'none';

    const extLink = document.createElement('a');
    extLink.className = 'cs-social-ext';
    extLink.href = opts.url;
    extLink.target = '_blank';
    extLink.rel = 'noopener noreferrer';
    extLink.textContent = opts.linkLabel;

    foot.append(metaEl, extLink);
    card.append(head, textEl, extraSlot, foot);

    const apply = (data: {
      authorName: string;
      authorSub: string;
      authorAvatar?: string;
      text: string;
      images: string[];
      hasVideo?: boolean;
      dateText?: string;
      statsText?: string;
      quote?: { authorName: string; authorHandle: string; text: string };
    }): void => {
      if (!card.isConnected) return;

      authorNameEl.textContent = data.authorName || opts.initialTitle;
      if (data.authorSub) {
        authorSubEl.textContent = data.authorSub;
        authorSubEl.style.display = 'block';
      } else {
        authorSubEl.style.display = 'none';
      }

      if (data.authorAvatar) {
        const av = document.createElement('img');
        av.className = 'cs-social-avatar';
        av.src = data.authorAvatar;
        av.alt = data.authorName || opts.initialTitle;
        av.loading = 'lazy';
        av.decoding = 'async';
        av.referrerPolicy = 'no-referrer';
        av.onerror = () => {
          const fallback = document.createElement('div');
          fallback.className = 'cs-social-avatar-fallback';
          fallback.appendChild(opts.platform === 'x' ? xSvgIcon() : telegramSvgIcon());
          av.replaceWith(fallback);
        };
        avatarSlot.replaceWith(av);
      }

      textEl.classList.remove('is-loading', 'is-muted');
      const extraNodes: HTMLElement[] = [];

      if (data.text) {
        textEl.textContent = data.text;
        textEl.style.display = 'block';
        if (data.text.length > 260 || data.text.split('\n').length > 6) {
          textEl.classList.add('is-clamped');
          const expandBtn = document.createElement('button');
          expandBtn.type = 'button';
          expandBtn.className = 'cs-social-more';
          expandBtn.textContent = 'Показать полностью';
          expandBtn.onclick = () => {
            const clamped = textEl.classList.toggle('is-clamped');
            expandBtn.textContent = clamped ? 'Показать полностью' : 'Свернуть';
            this.ctx.onMediaLayout();
          };
          extraNodes.push(expandBtn);
        }
      } else {
        textEl.style.display = 'none';
      }

      if (data.quote) {
        const qBox = document.createElement('div');
        qBox.className = 'cs-social-quote';
        const qHead = document.createElement('div');
        qHead.className = 'cs-social-quote-author';
        const qAuthor = data.quote.authorHandle
          ? `${data.quote.authorName || ''} @${data.quote.authorHandle}`.trim()
          : data.quote.authorName;
        qHead.textContent = qAuthor || 'Цитата';
        const qText = document.createElement('div');
        qText.className = 'cs-social-quote-text';
        qText.textContent = data.quote.text;
        qBox.append(qHead, qText);
        extraNodes.push(qBox);
      }

      if (data.images.length > 0) {
        const grid = document.createElement('div');
        grid.className = 'cs-social-media';
        grid.dataset.count = String(Math.min(data.images.length, 4));
        for (let i = 0; i < data.images.length; i++) {
          const imgUrl = data.images[i]!;
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'cs-social-media-btn';
          btn.title = 'Увеличить изображение';
          btn.setAttribute('aria-label', 'Открыть изображение');
          btn.onclick = () => this.ctx.onImageClick(imgUrl);

          const img = document.createElement('img');
          img.src = imgUrl;
          img.alt = 'Медиа из поста';
          img.loading = 'lazy';
          img.decoding = 'async';
          img.referrerPolicy = 'no-referrer';
          img.onload = () => this.ctx.onMediaLayout();
          img.onerror = () => {
            btn.remove();
            if (grid.childElementCount === 0) grid.remove();
            else grid.dataset.count = String(grid.childElementCount);
          };

          btn.appendChild(img);
          if (data.hasVideo && i === 0) {
            const vBadge = document.createElement('span');
            vBadge.className = 'cs-social-video-pill';
            vBadge.textContent = '▶ Видео';
            btn.appendChild(vBadge);
          }
          grid.appendChild(btn);
        }
        extraNodes.push(grid);
      } else if (data.hasVideo) {
        const vNote = document.createElement('div');
        vNote.className = 'cs-social-video-note';
        vNote.textContent = '▶ Видео в посте';
        extraNodes.push(vNote);
      }

      if (extraNodes.length > 0) {
        extraSlot.replaceChildren(...extraNodes);
        extraSlot.style.display = 'flex';
      } else {
        extraSlot.style.display = 'none';
      }

      const metaParts = [data.dateText, data.statsText].filter((s): s is string => Boolean(s));
      if (metaParts.length > 0) {
        metaEl.textContent = metaParts.join(' · ');
        metaEl.style.display = 'inline';
      } else {
        metaEl.style.display = 'none';
      }

      this.ctx.onMediaLayout();
    };

    const markUnavailable = (): void => {
      if (!card.isConnected) return;
      textEl.classList.remove('is-loading');
      textEl.classList.add('is-muted');
      textEl.textContent = 'Не удалось загрузить содержимое поста';
      extraSlot.style.display = 'none';
    };

    return { card, apply, markUnavailable };
  }

  buildTweetPreview(tweet: TweetLinkInfo): HTMLElement {
    const handle = tweet.user !== 'i' ? `@${tweet.user}` : '';
    const view = this.buildSocialCard({
      platform: 'x',
      url: tweet.url,
      initialTitle: handle || 'Пост на X',
      initialSub: handle ? 'X / Twitter' : '',
      linkLabel: 'Открыть на X',
    });

    void this.fetchTweetMeta(tweet).then((meta) => {
      if (!meta) {
        view.markUnavailable();
        return;
      }
      const statParts: string[] = [];
      if (typeof meta.likes === 'number' && meta.likes > 0) statParts.push(`♥ ${formatCompactCount(meta.likes)}`);
      if (typeof meta.retweets === 'number' && meta.retweets > 0) statParts.push(`↻ ${formatCompactCount(meta.retweets)}`);
      view.apply({
        authorName: meta.authorName,
        authorSub: meta.authorHandle ? `@${meta.authorHandle}` : '',
        authorAvatar: meta.authorAvatar,
        text: meta.text,
        images: meta.images,
        hasVideo: meta.hasVideo,
        dateText: formatPostDate(meta.createdAt),
        statsText: statParts.join('  '),
        quote: meta.quote,
      });
    });

    return view.card;
  }

  buildTelegramPreview(post: TelegramPostInfo): HTMLElement {
    const view = this.buildSocialCard({
      platform: 'tg',
      url: post.url,
      initialTitle: post.channel,
      initialSub: `t.me/${post.channel}/${post.postId}`,
      linkLabel: 'Открыть в Telegram',
    });

    void this.fetchTelegramMeta(post).then((meta) => {
      if (!meta) {
        view.markUnavailable();
        return;
      }
      view.apply({
        authorName: meta.authorName,
        authorSub: `@${meta.channel}`,
        authorAvatar: meta.authorAvatar,
        text: meta.text,
        images: meta.images,
        hasVideo: meta.hasVideo,
        dateText: formatPostDate(meta.createdAt),
        statsText: meta.views ? `👁 ${meta.views}` : '',
      });
    });

    return view.card;
  }
}

import { bttvEmoteUrl, sevenTvEmoteUrl } from '@chatscene/shared';

export interface ThirdPartyOptions {
  seventv: boolean;
  bttv: boolean;
  fetchFn?: typeof fetch;
  onUpdate?: () => void;
}

const NAME_RE = /^\S{1,40}$/;

/**
 * Сторонние эмоуты канала (7TV, BTTV): имя → URL. Данные обновляются периодически;
 * сбой любого источника логируется и не ломает остальные. Эмоуты канала перекрывают глобальные.
 */
export class ThirdPartyEmotes {
  private map: ReadonlyMap<string, string> = new Map();
  private channelId: string | null = null;
  private inflight: Promise<void> | null = null;
  private inflightChannelId: string | null | undefined = undefined;
  private readonly fetchFn: typeof fetch;

  constructor(private readonly o: ThirdPartyOptions) {
    this.fetchFn = o.fetchFn ?? fetch;
  }

  get words(): ReadonlyMap<string, string> {
    return this.map;
  }

  get enabled(): boolean {
    return this.o.seventv || this.o.bttv;
  }

  /** Запоминает id канала (берётся из IRC-тегов) и обновляет эмоуты, если он изменился. */
  async setChannelId(id: string): Promise<void> {
    if (this.channelId === id) {
      if (this.inflight && this.inflightChannelId === id) await this.inflight;
      return;
    }
    this.channelId = id;
    await this.refresh();
  }

  private async json(url: string, allowNotFound = false): Promise<unknown> {
    const res = await this.fetchFn(url, { signal: AbortSignal.timeout(10_000) });
    if (allowNotFound && res.status === 404) return null;
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }

  async refresh(): Promise<void> {
    if (!this.enabled) return;
    if (this.inflight && this.inflightChannelId === this.channelId) {
      return this.inflight;
    }
    const chId = this.channelId;
    this.inflightChannelId = chId;
    const p = this.doRefresh(chId).finally(() => {
      if (this.inflight === p) this.inflight = null;
    });
    this.inflight = p;
    return p;
  }

  private async doRefresh(chId: string | null): Promise<void> {
    const next = new Map<string, string>();
    const add = (name: unknown, url: string | null): void => {
      if (typeof name === 'string' && NAME_RE.test(name) && url) next.set(name, url);
    };
    const run = async (label: string, fn: () => Promise<void>): Promise<void> => {
      try {
        await fn();
      } catch (err) {
        console.warn(`[emotes] ${label}:`, err instanceof Error ? err.message : err);
      }
    };
    type Item = { id?: unknown; name?: unknown; code?: unknown };

    if (this.o.bttv) {
      await run('BTTV global', async () => {
        const list = (await this.json('https://api.betterttv.net/3/cached/emotes/global')) as Item[] | null;
        for (const e of list ?? []) add(e.code, typeof e.id === 'string' ? bttvEmoteUrl(e.id) : null);
      });
      if (chId) {
        await run('BTTV канал', async () => {
          const j = (await this.json(`https://api.betterttv.net/3/cached/users/twitch/${encodeURIComponent(chId)}`, true)) as {
            channelEmotes?: Item[];
            sharedEmotes?: Item[];
          } | null;
          if (!j) return;
          for (const e of [...(j.sharedEmotes ?? []), ...(j.channelEmotes ?? [])]) add(e.code, typeof e.id === 'string' ? bttvEmoteUrl(e.id) : null);
        });
      }
    }
    if (this.o.seventv) {
      await run('7TV global', async () => {
        const j = (await this.json('https://7tv.io/v3/emote-sets/global')) as { emotes?: Item[] } | null;
        for (const e of j?.emotes ?? []) add(e.name, typeof e.id === 'string' ? sevenTvEmoteUrl(e.id) : null);
      });
      if (chId) {
        await run('7TV канал', async () => {
          const j = (await this.json(`https://7tv.io/v3/users/twitch/${encodeURIComponent(chId)}`, true)) as {
            emote_set?: { emotes?: Item[] };
          } | null;
          if (!j) return;
          for (const e of j.emote_set?.emotes ?? []) add(e.name, typeof e.id === 'string' ? sevenTvEmoteUrl(e.id) : null);
        });
      }
    }
    if (this.channelId !== chId && chId === null) return;
    this.map = next;
    console.log(`[emotes] сторонних эмоутов: ${next.size}`);
    this.o.onUpdate?.();
  }
}

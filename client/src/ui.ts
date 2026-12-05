import type { AdminAction, AdminStateMessage, AdminTarget, MeMessage, SkinManifest } from '@chatscene/shared';

export interface UiHandlers {
  onLogin: () => void;
  onLogout: () => void;
  onPickSkin: (skin: string) => void;
  onAdmin: (target: AdminTarget, action: AdminAction) => void;
}

function skinUrl(id: string, file: string): string {
  return `${import.meta.env.BASE_URL}skins/${encodeURIComponent(id)}/${file}`;
}

/** Рисует первый кадр стояния в canvas для превью скина. */
async function preview(id: string): Promise<HTMLCanvasElement | null> {
  try {
    const m = (await (await fetch(skinUrl(id, 'manifest.json'))).json()) as SkinManifest;
    const img = new Image();
    img.src = skinUrl(id, m.sheet);
    await img.decode();
    const c = document.createElement('canvas');
    c.width = m.frameWidth;
    c.height = m.frameHeight;
    c.style.cssText = `width:${m.frameWidth * 2}px;height:${m.frameHeight * 2}px;image-rendering:pixelated`;
    const ctx = c.getContext('2d')!;
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(img, m.anims.idle.row === 0 ? 0 : 0, m.anims.idle.row * m.frameHeight, m.frameWidth, m.frameHeight, 0, 0, m.frameWidth, m.frameHeight);
    return c;
  } catch {
    return null;
  }
}

/** Панель входа и выбора скина. Весь текст — через textContent. */
export class Panel {
  private readonly root = document.createElement('div');
  private open = false;
  private me: MeMessage | null = null;
  private note = '';
  private adminState: AdminStateMessage | null = null;
  private adminOpen = false;
  private targetText = '';
  private targetId: string | null = null;
  private adminSkin = '';

  constructor(private readonly h: UiHandlers) {
    this.root.style.cssText =
      'position:fixed;right:12px;top:12px;font:13px/1.3 system-ui,sans-serif;color:#fff;max-width:300px;display:flex;flex-direction:column;align-items:flex-end;gap:6px';
    document.body.appendChild(this.root);
    this.render();
  }

  setMe(me: MeMessage | null): void {
    this.me = me;
    this.render();
  }

  setAdminState(st: AdminStateMessage | null): void {
    this.adminState = st;
    this.render();
  }

  /** Выбор цели кликом по персонажу на сцене. */
  pickTarget(id: string, name: string): void {
    this.targetId = id;
    this.targetText = name;
    this.adminOpen = true;
    this.render();
  }

  setNote(text: string): void {
    this.note = text;
    this.render();
  }

  private button(label: string, onClick: () => void): HTMLButtonElement {
    const b = document.createElement('button');
    b.textContent = label;
    b.style.cssText = 'cursor:pointer;border:0;border-radius:6px;padding:6px 10px;background:#9146ff;color:#fff;font:inherit';
    b.onclick = onClick;
    return b;
  }

  private render(): void {
    this.root.replaceChildren();
    if (this.note) {
      const n = document.createElement('div');
      n.textContent = this.note;
      n.style.cssText = 'background:rgba(0,0,0,.6);padding:6px 10px;border-radius:6px';
      this.root.appendChild(n);
    }
    if (!this.me) {
      this.root.appendChild(this.button('Войти через Twitch', this.h.onLogin));
      return;
    }
    const me = this.me;
    const bar = document.createElement('div');
    bar.style.cssText = 'display:flex;gap:6px;align-items:center;background:rgba(0,0,0,.6);padding:4px 6px;border-radius:6px';
    const name = document.createElement('span');
    name.textContent = me.name;
    bar.append(name, this.button('Скин', () => ((this.open = !this.open), this.render())), this.button('Выйти', this.h.onLogout));
    this.root.appendChild(bar);
    if (this.open) this.renderSkins(me);
    if (me.admin) this.renderAdmin();
  }

  private renderSkins(me: MeMessage): void {
    const grid = document.createElement('div');
    grid.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px;justify-content:flex-end;background:rgba(0,0,0,.75);padding:8px;border-radius:6px';
    for (const id of me.skins) {
      const cell = document.createElement('button');
      cell.title = id;
      cell.style.cssText = `cursor:pointer;border:2px solid ${me.skin === id ? '#9146ff' : 'transparent'};border-radius:6px;background:#2a2d34;padding:2px`;
      cell.onclick = () => this.h.onPickSkin(id);
      void preview(id).then((c) => c && cell.appendChild(c));
      grid.appendChild(cell);
    }
    this.root.appendChild(grid);
  }

  private currentTarget(): AdminTarget | null {
    const text = this.targetText.trim().replace(/^@/, '').toLowerCase();
    if (this.targetId !== null) return { userId: this.targetId };
    return /^\w{1,25}$/.test(text) ? { login: text } : null;
  }

  private renderAdmin(): void {
    const toggle = this.button(this.adminOpen ? 'Админ ▲' : 'Админ ▼', () => ((this.adminOpen = !this.adminOpen), this.render()));
    toggle.style.background = '#c0392b';
    this.root.appendChild(toggle);
    const st = this.adminState;
    if (!this.adminOpen || !st) return;

    const box = document.createElement('div');
    box.style.cssText = 'display:flex;flex-direction:column;gap:6px;background:rgba(0,0,0,.8);padding:8px;border-radius:6px;width:280px';
    const input = document.createElement('input');
    input.placeholder = 'логин или клик по персонажу';
    input.value = this.targetText;
    input.style.cssText = 'padding:5px;border-radius:4px;border:0;font:inherit';
    input.oninput = () => {
      this.targetText = input.value;
      this.targetId = null; // ручной ввод заменяет выбор кликом
    };
    const sel = document.createElement('select');
    sel.style.cssText = 'padding:5px;border-radius:4px;font:inherit';
    for (const id of st.skins) {
      const o = document.createElement('option');
      o.value = id;
      o.textContent = st.privateSkins.includes(id) ? `${id} (закрытый)` : id;
      sel.appendChild(o);
    }
    if (this.adminSkin && st.skins.includes(this.adminSkin)) sel.value = this.adminSkin;
    sel.onchange = () => (this.adminSkin = sel.value);
    box.append(input, sel);

    const row = (...items: [string, () => AdminAction][]): void => {
      const r = document.createElement('div');
      r.style.cssText = 'display:flex;flex-wrap:wrap;gap:4px';
      for (const [label, make] of items) {
        r.appendChild(
          this.button(label, () => {
            const t = this.currentTarget();
            if (!t) return this.setNote('Укажите логин или кликните по персонажу');
            this.adminSkin = sel.value;
            this.h.onAdmin(t, make());
          }),
        );
      }
      box.appendChild(r);
    };
    if (st.locations.length > 1) {
      const locRow = document.createElement('div');
      locRow.style.cssText = 'display:flex;gap:4px;flex-wrap:wrap;align-items:center';
      const lbl = document.createElement('span');
      lbl.textContent = 'Локация:';
      locRow.appendChild(lbl);
      for (const id of st.locations) {
        const b = this.button(id, () => this.h.onAdmin({ login: 'x' }, { kind: 'setLocation', location: id }));
        b.style.background = id === st.location ? '#2e7d32' : '#555';
        locRow.appendChild(b);
      }
      box.appendChild(locRow);
    }
    row(['Назначить скин', () => ({ kind: 'setSkin', skin: sel.value })], ['Сбросить скин', () => ({ kind: 'resetSkin' })]);
    row(['Бот', () => ({ kind: 'setBot', bot: true })], ['Не бот', () => ({ kind: 'setBot', bot: false })], ['Снять пометку', () => ({ kind: 'setBot', bot: null })]);
    row(['Скрыть', () => ({ kind: 'hide', hidden: true })], ['Показать', () => ({ kind: 'hide', hidden: false })], ['Убрать со сцены', () => ({ kind: 'kick' })]);
    row(['Выдать доступ', () => ({ kind: 'grant', skin: sel.value, grant: true })], ['Отозвать доступ', () => ({ kind: 'grant', skin: sel.value, grant: false })]);

    const list = (title: string, items: string[]): void => {
      if (items.length === 0) return;
      const d = document.createElement('div');
      d.textContent = `${title}: ${items.join(', ')}`;
      d.style.cssText = 'font-size:12px;opacity:.85';
      box.appendChild(d);
    };
    list('Скрыты', st.hidden.map((u) => u.login || u.id));
    list('Пометки ботов', st.bots.map((b) => `${b.login || b.id}${b.bot ? '' : ' (не бот)'}`));
    this.root.appendChild(box);
  }
}

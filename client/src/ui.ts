import type { AdminAction, AdminStateMessage, AdminTarget, MeMessage, SkinManifest } from '@chatscene/shared';

export interface UiHandlers {
  onLogin: (withChat: boolean) => void;
  onLogout: () => void;
  onPickSkin: (skin: string) => void;
  onAdmin: (target: AdminTarget, action: AdminAction) => void;
  onSendChat: (text: string) => void;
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
  private readonly chatRoot = document.createElement('form');
  private readonly chatInput = document.createElement('input');
  private open = false;
  private wantChat = false;
  private me: MeMessage | null = null;
  private note = '';
  private adminState: AdminStateMessage | null = null;
  private adminOpen = false;
  private targetText = '';
  private targetId: string | null = null;
  private adminSkin = '';

  constructor(private readonly h: UiHandlers) {
    this.root.style.cssText =
      'position:fixed;right:12px;top:12px;z-index:10;font:13px/1.3 system-ui,sans-serif;color:#fff;max-width:min(300px,calc(100vw - 24px));max-height:calc(100dvh - 82px);overflow-y:auto;display:flex;flex-direction:column;align-items:flex-end;gap:6px';
    this.root.addEventListener('pointerdown', (e) => e.stopPropagation());
    this.root.addEventListener('pointerup', (e) => e.stopPropagation());
    document.body.appendChild(this.root);

    this.chatRoot.style.cssText =
      'position:fixed;left:50%;bottom:14px;transform:translateX(-50%);z-index:10;display:none;gap:6px;align-items:center;background:rgba(15,17,22,.82);padding:6px 8px;border-radius:8px;border:1px solid rgba(255,255,255,.14);font:13px/1.3 system-ui,sans-serif;color:#fff;width:min(460px,calc(100vw - 24px));box-sizing:border-box';
    this.chatRoot.addEventListener('pointerdown', (e) => e.stopPropagation());
    this.chatRoot.addEventListener('pointerup', (e) => e.stopPropagation());

    this.chatInput.type = 'text';
    this.chatInput.maxLength = 500;
    this.chatInput.placeholder = 'Написать в чат Twitch…';
    this.chatInput.autocomplete = 'off';
    this.chatInput.style.cssText =
      'flex:1;min-width:0;padding:6px 10px;border-radius:6px;border:1px solid rgba(255,255,255,.16);background:rgba(255,255,255,.08);color:#fff;font:inherit;outline:none';
    const sendBtn = this.button('Отправить', () => undefined);
    sendBtn.type = 'submit';
    this.chatRoot.append(this.chatInput, sendBtn);
    this.chatRoot.onsubmit = (e) => {
      e.preventDefault();
      const text = this.chatInput.value.trim();
      if (!text) return;
      this.h.onSendChat(text);
      this.chatInput.value = '';
    };
    document.body.appendChild(this.chatRoot);

    this.render();
  }

  setMe(me: MeMessage | null): void {
    this.me = me;
    if (!me) this.chatInput.value = '';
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

  private renderChatBar(): void {
    this.chatRoot.style.display = this.me?.canChat ? 'flex' : 'none';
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
      const wrap = document.createElement('div');
      wrap.style.cssText = 'display:flex;flex-direction:column;align-items:flex-end;gap:6px;background:rgba(0,0,0,.65);padding:8px;border-radius:8px';
      const lbl = document.createElement('label');
      lbl.style.cssText = 'display:flex;align-items:center;gap:6px;cursor:pointer;font-size:12px;color:#e4e6eb;user-select:none';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = this.wantChat;
      cb.onchange = () => (this.wantChat = cb.checked);
      const txt = document.createElement('span');
      txt.textContent = 'Разрешить писать в чат';
      lbl.append(cb, txt);
      wrap.append(this.button('Войти через Twitch', () => this.h.onLogin(this.wantChat)), lbl);
      this.root.appendChild(wrap);
      this.renderChatBar();
      return;
    }
    const me = this.me;
    const bar = document.createElement('div');
    bar.style.cssText = 'display:flex;gap:6px;align-items:center;flex-wrap:wrap;justify-content:flex-end;background:rgba(0,0,0,.6);padding:4px 6px;border-radius:6px';
    const name = document.createElement('span');
    name.textContent = me.name;
    bar.append(name);
    if (!me.canChat) {
      const chatBtn = this.button('Включить чат', () => this.h.onLogin(true));
      chatBtn.style.background = '#3b404c';
      bar.append(chatBtn);
    }
    bar.append(this.button('Скин', () => ((this.open = !this.open), this.render())), this.button('Выйти', this.h.onLogout));
    this.root.appendChild(bar);
    if (this.open) this.renderSkins(me);
    if (me.admin) this.renderAdmin();
    this.renderChatBar();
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

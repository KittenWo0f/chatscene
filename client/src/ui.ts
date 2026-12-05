import type { AdminAction, AdminStateMessage, AdminTarget, MeMessage, SkinManifest } from '@chatscene/shared';
import type { BlacklistEntry } from './blacklist.js';

export interface UiHandlers {
  onLogin: (withChat: boolean) => void;
  onLogout: () => void;
  onPickSkin: (skin: string) => void;
  onAdmin: (target: AdminTarget, action: AdminAction) => void;
  onSendChat: (text: string) => void;
  onAddBlacklist: (target: { id?: string; name: string }) => void;
  onRemoveBlacklist: (key: string) => void;
  onClearBlacklist: () => void;
}

type ModalKind = 'login' | 'skins' | 'blacklist' | 'admin' | 'character' | null;

interface SkinThumb {
  name: string;
  width: number;
  height: number;
  src: HTMLCanvasElement;
}

const skinThumbCache = new Map<string, Promise<SkinThumb | null>>();

function skinUrl(id: string, file: string): string {
  return `${import.meta.env.BASE_URL}skins/${encodeURIComponent(id)}/${file}`;
}

/** Рисует первый кадр стояния в canvas с кешированием между открытиями окна. */
function loadSkinThumb(id: string): Promise<SkinThumb | null> {
  let p = skinThumbCache.get(id);
  if (!p) {
    p = (async () => {
      try {
        const m = (await (await fetch(skinUrl(id, 'manifest.json'))).json()) as SkinManifest;
        const img = new Image();
        img.src = skinUrl(id, m.sheet);
        await img.decode();
        const c = document.createElement('canvas');
        c.width = m.frameWidth;
        c.height = m.frameHeight;
        const ctx = c.getContext('2d');
        if (!ctx) return null;
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(img, 0, m.anims.idle.row * m.frameHeight, m.frameWidth, m.frameHeight, 0, 0, m.frameWidth, m.frameHeight);
        return { name: m.name || id, width: m.frameWidth * 2, height: m.frameHeight * 2, src: c };
      } catch {
        return null;
      }
    })();
    skinThumbCache.set(id, p);
  }
  return p;
}

function makePreviewCanvas(thumb: SkinThumb): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = thumb.src.width;
  c.height = thumb.src.height;
  c.style.cssText = `width:${thumb.width}px;height:${thumb.height}px;image-rendering:pixelated`;
  const ctx = c.getContext('2d');
  if (ctx) {
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(thumb.src, 0, 0);
  }
  return c;
}

/** Единый HUD и модальные окна управления. Весь пользовательский текст выводится через textContent. */
export class Panel {
  private readonly hud = document.createElement('div');
  private readonly toast = document.createElement('div');
  private readonly drawerHost = document.createElement('div');
  private readonly modalHost = document.createElement('div');
  private readonly chatRoot = document.createElement('form');
  private readonly chatInput = document.createElement('input');

  private drawerOpen = false;
  private activeModal: ModalKind = null;
  private wantChat = false;
  private me: MeMessage | null = null;
  private note = '';
  private adminState: AdminStateMessage | null = null;
  private targetText = '';
  private targetId: string | null = null;
  private adminSkin = '';
  private pickedChar: { id: string; name: string } | null = null;
  private blacklist: readonly BlacklistEntry[] = [];
  private sceneUsers: readonly { id: string; name: string }[] = [];
  private blacklistInputValue = '';

  constructor(private readonly h: UiHandlers) {
    this.hud.className = 'cs-hud';
    this.stopSceneEvents(this.hud);
    document.body.appendChild(this.hud);

    this.toast.className = 'cs-toast';
    this.toast.style.display = 'none';
    document.body.appendChild(this.toast);

    this.drawerHost.style.display = 'none';
    this.stopSceneEvents(this.drawerHost);
    document.body.appendChild(this.drawerHost);

    this.modalHost.style.display = 'none';
    this.stopSceneEvents(this.modalHost);
    document.body.appendChild(this.modalHost);

    this.chatRoot.className = 'cs-chat-bar';
    this.stopSceneEvents(this.chatRoot);

    this.chatInput.type = 'text';
    this.chatInput.maxLength = 500;
    this.chatInput.placeholder = 'Написать в чат Twitch…';
    this.chatInput.autocomplete = 'off';
    this.chatInput.className = 'cs-input';
    const sendBtn = this.button('Отправить', () => undefined, 'primary');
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

    window.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      if (this.activeModal !== null) {
        e.preventDefault();
        this.closeModal();
      } else if (this.drawerOpen) {
        e.preventDefault();
        this.closeDrawer();
      }
    });

    this.render();
  }

  private stopSceneEvents(el: HTMLElement): void {
    el.addEventListener('pointerdown', (e) => e.stopPropagation());
    el.addEventListener('pointerup', (e) => e.stopPropagation());
    el.addEventListener('click', (e) => e.stopPropagation());
  }

  setMe(me: MeMessage | null): void {
    this.me = me;
    if (!me) {
      this.chatInput.value = '';
      if (this.activeModal === 'skins' || this.activeModal === 'admin') {
        this.activeModal = null;
      }
    } else if (this.activeModal === 'login') {
      this.activeModal = null;
    }
    this.render();
  }

  setAdminState(st: AdminStateMessage | null): void {
    this.adminState = st;
    if (!st && this.activeModal === 'admin') this.activeModal = null;
    this.render();
  }

  setBlacklist(entries: readonly BlacklistEntry[]): void {
    this.blacklist = entries;
    this.render();
  }

  setSceneUsers(users: readonly { id: string; name: string }[]): void {
    this.sceneUsers = users;
    // Перерисовываем только если открыт список ЧС, чтобы не сбивать фокус в других окнах.
    if (this.activeModal === 'blacklist') {
      this.syncSceneUsersDatalist();
    }
  }

  /** Открывает окно действий при клике по персонажу на сцене. */
  pickCharacter(id: string, name: string): void {
    this.pickedChar = { id, name };
    this.drawerOpen = false;
    this.activeModal = 'character';
    this.render();
  }

  /** Открывает админ-окно с заранее выбранной целью. */
  pickTarget(id: string, name: string): void {
    this.targetId = id;
    this.targetText = name;
    this.drawerOpen = false;
    this.activeModal = 'admin';
    this.render();
  }

  setNote(text: string): void {
    this.note = text;
    if (text) {
      this.toast.textContent = text;
      this.toast.style.display = 'block';
    } else {
      this.toast.style.display = 'none';
    }
  }

  private closeDrawer(): void {
    this.drawerOpen = false;
    this.renderDrawer();
  }

  private toggleDrawer(): void {
    this.drawerOpen = !this.drawerOpen;
    if (this.drawerOpen) this.activeModal = null;
    this.renderDrawer();
    this.renderModal();
  }

  private closeModal(): void {
    this.activeModal = null;
    this.renderModal();
  }

  private openModal(kind: Exclude<ModalKind, null>): void {
    this.drawerOpen = false;
    this.activeModal = this.activeModal === kind ? null : kind;
    this.renderDrawer();
    this.renderModal();
  }

  private button(
    label: string,
    onClick: () => void,
    variant: 'default' | 'primary' | 'danger' | 'success' | 'ghost' = 'default',
    small = false,
  ): HTMLButtonElement {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    const classes = ['cs-btn'];
    if (variant !== 'default') classes.push(`cs-btn-${variant}`);
    if (small) classes.push('cs-btn-sm');
    b.className = classes.join(' ');
    b.onclick = onClick;
    return b;
  }

  private menuIcon(): SVGSVGElement {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('width', '15');
    svg.setAttribute('height', '15');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('aria-hidden', 'true');
    for (const y of [3.5, 8, 12.5]) {
      const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
      line.setAttribute('x1', '2');
      line.setAttribute('y1', String(y));
      line.setAttribute('x2', '14');
      line.setAttribute('y2', String(y));
      line.setAttribute('stroke', 'currentColor');
      line.setAttribute('stroke-width', '1.7');
      line.setAttribute('stroke-linecap', 'round');
      svg.appendChild(line);
    }
    return svg;
  }

  private renderChatBar(): void {
    this.chatRoot.style.display = this.me?.canChat ? 'flex' : 'none';
  }

  private render(): void {
    this.renderHud();
    this.renderDrawer();
    this.renderModal();
    this.renderChatBar();
  }

  private renderHud(): void {
    this.hud.replaceChildren();

    const userEl = document.createElement('span');
    if (this.me) {
      userEl.className = 'cs-hud-user';
      userEl.textContent = this.me.name;
      userEl.title = `Вы вошли как ${this.me.name}`;
    } else {
      userEl.className = 'cs-hud-user is-guest';
      userEl.textContent = 'Гость';
      userEl.title = 'Вход не выполнен';
    }

    const div = document.createElement('span');
    div.className = 'cs-hud-divider';
    div.setAttribute('aria-hidden', 'true');

    const menuBtn = document.createElement('button');
    menuBtn.type = 'button';
    menuBtn.className = 'cs-btn';
    menuBtn.setAttribute('aria-expanded', String(this.drawerOpen));
    menuBtn.setAttribute('aria-label', 'Открыть меню');
    const lbl = document.createElement('span');
    lbl.textContent = 'Меню';
    menuBtn.append(this.menuIcon(), lbl);
    menuBtn.onclick = () => this.toggleDrawer();

    this.hud.append(userEl, div, menuBtn);
  }

  private menuItem(
    label: string,
    onClick: () => void,
    options?: { meta?: string; variant?: 'default' | 'primary' | 'danger' | 'ghost' },
  ): HTMLButtonElement {
    const b = document.createElement('button');
    b.type = 'button';
    const classes = ['cs-btn', 'cs-menu-item'];
    if (options?.variant && options.variant !== 'default') classes.push(`cs-btn-${options.variant}`);
    b.className = classes.join(' ');
    const text = document.createElement('span');
    text.textContent = label;
    b.appendChild(text);
    if (options?.meta) {
      const m = document.createElement('span');
      m.className = 'cs-menu-item-meta';
      m.textContent = options.meta;
      b.appendChild(m);
    }
    b.onclick = onClick;
    return b;
  }

  private renderDrawer(): void {
    this.drawerHost.replaceChildren();
    if (!this.drawerOpen) {
      this.drawerHost.style.display = 'none';
      return;
    }

    const backdrop = document.createElement('div');
    backdrop.className = 'cs-drawer-backdrop';
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) this.closeDrawer();
    });

    const drawer = document.createElement('aside');
    drawer.className = 'cs-drawer';
    drawer.setAttribute('aria-label', 'Меню');

    const header = document.createElement('div');
    header.className = 'cs-modal-header';
    const title = document.createElement('h2');
    title.className = 'cs-modal-title';
    title.textContent = 'Меню';
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'cs-icon-btn';
    closeBtn.setAttribute('aria-label', 'Закрыть меню');
    closeBtn.textContent = '×';
    closeBtn.onclick = () => this.closeDrawer();
    header.append(title, closeBtn);

    const body = document.createElement('div');
    body.className = 'cs-drawer-body';

    // Секция аккаунта
    const accountSec = document.createElement('div');
    accountSec.className = 'cs-section';
    const accLabel = document.createElement('div');
    accLabel.className = 'cs-label';
    accLabel.textContent = this.me ? 'Вы вошли как' : 'Аккаунт';
    accountSec.appendChild(accLabel);

    if (this.me) {
      const nameEl = document.createElement('div');
      nameEl.className = 'cs-account-name';
      nameEl.textContent = this.me.name;
      accountSec.appendChild(nameEl);
      if (this.me.login.toLowerCase() !== this.me.name.toLowerCase()) {
        const loginEl = document.createElement('div');
        loginEl.className = 'cs-account-login';
        loginEl.textContent = `@${this.me.login}`;
        accountSec.appendChild(loginEl);
      }
    } else {
      const guestEl = document.createElement('div');
      guestEl.className = 'cs-hint';
      guestEl.textContent = 'Гость — вход через Twitch не выполнен';
      accountSec.append(
        guestEl,
        this.menuItem('Войти через Twitch', () => this.openModal('login'), { variant: 'primary' }),
      );
    }
    body.appendChild(accountSec);

    // Секция разделов
    const navSec = document.createElement('div');
    navSec.className = 'cs-section';
    const navLabel = document.createElement('div');
    navLabel.className = 'cs-label';
    navLabel.textContent = 'Управление';
    const list = document.createElement('div');
    list.className = 'cs-menu-list';

    if (this.me) {
      list.appendChild(this.menuItem('Выбор скина', () => this.openModal('skins')));
    }
    list.appendChild(
      this.menuItem('Чёрный список', () => this.openModal('blacklist'), {
        meta: this.blacklist.length > 0 ? String(this.blacklist.length) : undefined,
      }),
    );
    if (this.me && !this.me.canChat) {
      list.appendChild(
        this.menuItem('Включить чат Twitch', () => {
          this.closeDrawer();
          this.h.onLogin(true);
        }),
      );
    }
    if (this.me?.admin && this.adminState) {
      list.appendChild(this.menuItem('Администрирование', () => this.openModal('admin')));
    }

    navSec.append(navLabel, list);
    body.appendChild(navSec);

    drawer.append(header, body);

    if (this.me) {
      const footer = document.createElement('div');
      footer.className = 'cs-drawer-footer';
      const logoutBtn = this.button(
        'Выйти из аккаунта',
        () => {
          this.closeDrawer();
          this.h.onLogout();
        },
        'danger',
      );
      logoutBtn.style.width = '100%';
      footer.appendChild(logoutBtn);
      drawer.appendChild(footer);
    }

    backdrop.appendChild(drawer);
    this.drawerHost.appendChild(backdrop);
    this.drawerHost.style.display = 'block';
  }

  private renderModal(): void {
    this.modalHost.replaceChildren();
    if (!this.activeModal) {
      this.modalHost.style.display = 'none';
      return;
    }

    const backdrop = document.createElement('div');
    backdrop.className = 'cs-modal-backdrop';
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) this.closeModal();
    });

    const modal = document.createElement('div');
    modal.className = this.activeModal === 'admin' || this.activeModal === 'skins' ? 'cs-modal cs-modal-wide' : 'cs-modal';
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');

    if (this.activeModal === 'login') this.buildLoginModal(modal);
    else if (this.activeModal === 'skins') this.buildSkinsModal(modal);
    else if (this.activeModal === 'blacklist') this.buildBlacklistModal(modal);
    else if (this.activeModal === 'character') this.buildCharacterModal(modal);
    else if (this.activeModal === 'admin') this.buildAdminModal(modal);

    backdrop.appendChild(modal);
    this.modalHost.appendChild(backdrop);
    this.modalHost.style.display = 'block';
  }

  private buildHeader(title: string, meta?: string): HTMLElement {
    const header = document.createElement('div');
    header.className = 'cs-modal-header';

    const titleWrap = document.createElement('div');
    titleWrap.className = 'cs-modal-title-wrap';
    const h = document.createElement('h2');
    h.className = 'cs-modal-title';
    h.textContent = title;
    titleWrap.appendChild(h);

    if (meta) {
      const m = document.createElement('span');
      m.className = 'cs-modal-meta';
      m.textContent = meta;
      titleWrap.appendChild(m);
    }

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'cs-icon-btn';
    closeBtn.setAttribute('aria-label', 'Закрыть окно');
    closeBtn.textContent = '×';
    closeBtn.onclick = () => this.closeModal();

    header.append(titleWrap, closeBtn);
    return header;
  }

  private buildLoginModal(modal: HTMLElement): void {
    modal.appendChild(this.buildHeader('Вход через Twitch'));

    const body = document.createElement('div');
    body.className = 'cs-modal-body';

    const desc = document.createElement('p');
    desc.className = 'cs-hint';
    desc.textContent = 'Авторизуйтесь, чтобы выбирать скин, передвигать персонажа кликом и писать в чат прямо со сцены.';

    const lbl = document.createElement('label');
    lbl.className = 'cs-checkbox-row';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = this.wantChat;
    cb.onchange = () => {
      this.wantChat = cb.checked;
    };
    const txt = document.createElement('span');
    txt.textContent = 'Разрешить отправку сообщений в чат Twitch с сайта';
    lbl.append(cb, txt);

    body.append(desc, lbl);

    const footer = document.createElement('div');
    footer.className = 'cs-modal-footer';
    footer.append(
      this.button('Отмена', () => this.closeModal(), 'ghost'),
      this.button('Войти через Twitch', () => this.h.onLogin(this.wantChat), 'primary'),
    );

    modal.append(body, footer);
  }

  private buildSkinsModal(modal: HTMLElement): void {
    const me = this.me;
    if (!me) {
      this.closeModal();
      return;
    }

    modal.appendChild(this.buildHeader('Выбор скина', `${me.skins.length} доступно`));

    const body = document.createElement('div');
    body.className = 'cs-modal-body';

    const grid = document.createElement('div');
    grid.className = 'cs-skin-grid';
    for (const id of me.skins) {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = me.skin === id ? 'cs-skin-card is-active' : 'cs-skin-card';
      card.title = id;

      const label = document.createElement('span');
      label.className = 'cs-skin-name';
      label.textContent = id;

      card.onclick = () => this.h.onPickSkin(id);
      void loadSkinThumb(id).then((thumb) => {
        if (thumb && card.isConnected) {
          card.title = thumb.name;
          card.prepend(makePreviewCanvas(thumb));
        }
      });
      card.appendChild(label);
      grid.appendChild(card);
    }

    body.appendChild(grid);

    const footer = document.createElement('div');
    footer.className = 'cs-modal-footer';
    footer.append(this.button('Готово', () => this.closeModal(), 'primary'));
    modal.append(body, footer);
  }

  private isEntryOnScene(entry: BlacklistEntry): boolean {
    const norm = entry.name.trim().toLowerCase();
    return this.sceneUsers.some((u) => (entry.id && u.id === entry.id) || u.name.trim().toLowerCase() === norm);
  }

  private syncSceneUsersDatalist(): void {
    const dl = document.getElementById('cs-scene-users');
    if (!dl) return;
    dl.replaceChildren();
    const blockedNames = new Set(this.blacklist.map((b) => b.name.trim().toLowerCase()));
    const blockedIds = new Set(this.blacklist.map((b) => b.id).filter((id): id is string => Boolean(id)));
    for (const u of this.sceneUsers) {
      if (this.me && u.id === this.me.userId) continue;
      if (blockedIds.has(u.id) || blockedNames.has(u.name.trim().toLowerCase())) continue;
      const opt = document.createElement('option');
      opt.value = u.name;
      dl.appendChild(opt);
    }
  }

  private buildBlacklistModal(modal: HTMLElement): void {
    const countText = this.blacklist.length > 0 ? `${this.blacklist.length}` : 'пусто';
    modal.appendChild(this.buildHeader('Чёрный список', countText));

    const body = document.createElement('div');
    body.className = 'cs-modal-body';

    const addSection = document.createElement('div');
    addSection.className = 'cs-section';

    const form = document.createElement('form');
    form.className = 'cs-form-row';

    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'cs-input';
    input.placeholder = 'Ник пользователя Twitch…';
    input.maxLength = 40;
    input.value = this.blacklistInputValue;
    input.setAttribute('list', 'cs-scene-users');
    input.oninput = () => {
      this.blacklistInputValue = input.value;
    };

    const datalist = document.createElement('datalist');
    datalist.id = 'cs-scene-users';

    const addBtn = this.button('Добавить', () => undefined, 'primary');
    addBtn.type = 'submit';

    form.onsubmit = (e) => {
      e.preventDefault();
      const raw = input.value.trim().replace(/^@+/, '');
      if (!raw) return;
      this.blacklistInputValue = '';
      input.value = '';
      this.h.onAddBlacklist({ name: raw });
    };

    form.append(input, datalist, addBtn);

    const hint = document.createElement('p');
    hint.className = 'cs-hint';
    hint.textContent = 'Персонажи и сообщения этих пользователей скрыты только для вас. Также можно нажать на любого персонажа прямо на сцене.';

    addSection.append(form, hint);
    body.appendChild(addSection);

    const listSection = document.createElement('div');
    listSection.className = 'cs-section';

    if (this.blacklist.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'cs-empty';
      empty.textContent = 'В чёрном списке пока никого нет.';
      listSection.appendChild(empty);
    } else {
      const list = document.createElement('div');
      list.className = 'cs-list';
      for (const entry of this.blacklist) {
        const row = document.createElement('div');
        row.className = 'cs-list-item';

        const left = document.createElement('div');
        left.style.cssText = 'min-width:0;display:flex;align-items:baseline;gap:8px';

        const nameEl = document.createElement('span');
        nameEl.className = 'cs-list-name';
        nameEl.textContent = entry.name;
        left.appendChild(nameEl);

        if (this.isEntryOnScene(entry)) {
          const meta = document.createElement('span');
          meta.className = 'cs-list-meta';
          meta.textContent = '· сейчас в чате';
          left.appendChild(meta);
        }

        const removeBtn = this.button('Убрать', () => this.h.onRemoveBlacklist(entry.key), 'ghost', true);
        row.append(left, removeBtn);
        list.appendChild(row);
      }
      listSection.appendChild(list);
    }

    body.appendChild(listSection);

    const footer = document.createElement('div');
    footer.className = 'cs-modal-footer';
    if (this.blacklist.length > 0) {
      footer.append(this.button('Очистить список', () => this.h.onClearBlacklist(), 'danger'));
    }
    footer.append(this.button('Закрыть', () => this.closeModal(), 'primary'));

    modal.append(body, footer);
    this.syncSceneUsersDatalist();
  }

  private buildCharacterModal(modal: HTMLElement): void {
    const char = this.pickedChar;
    if (!char) {
      this.closeModal();
      return;
    }

    const blockedEntry = this.blacklist.find(
      (e) => e.id === char.id || e.name.trim().toLowerCase() === char.name.trim().toLowerCase(),
    );

    modal.appendChild(this.buildHeader(char.name, blockedEntry ? 'в чёрном списке' : 'на сцене'));

    const body = document.createElement('div');
    body.className = 'cs-modal-body';

    const blSection = document.createElement('div');
    blSection.className = 'cs-section';

    const desc = document.createElement('p');
    desc.className = 'cs-hint';
    desc.textContent = blockedEntry
      ? 'Этот пользователь скрыт у вас на сцене.'
      : 'Добавьте пользователя в чёрный список, чтобы скрыть его персонажа и сообщения у себя на сцене.';

    const row = document.createElement('div');
    row.className = 'cs-row';
    if (blockedEntry) {
      row.append(
        this.button(
          'Убрать из ЧС',
          () => {
            this.h.onRemoveBlacklist(blockedEntry.key);
            this.closeModal();
          },
          'primary',
        ),
      );
    } else {
      row.append(
        this.button(
          'Добавить в ЧС',
          () => {
            this.h.onAddBlacklist({ id: char.id, name: char.name });
            this.closeModal();
          },
          'danger',
        ),
      );
    }
    blSection.append(desc, row);
    body.appendChild(blSection);

    if (this.me?.admin && this.adminState) {
      const adminSection = document.createElement('div');
      adminSection.className = 'cs-section';

      const lbl = document.createElement('div');
      lbl.className = 'cs-label';
      lbl.textContent = 'Администрирование';

      const adminRow = document.createElement('div');
      adminRow.className = 'cs-row';
      adminRow.append(
        this.button('Открыть в админ-панели', () => {
          this.pickTarget(char.id, char.name);
        }),
      );
      adminSection.append(lbl, adminRow);
      body.appendChild(adminSection);
    }

    const footer = document.createElement('div');
    footer.className = 'cs-modal-footer';
    footer.append(this.button('Закрыть', () => this.closeModal(), 'ghost'));

    modal.append(body, footer);
  }

  private currentTarget(): AdminTarget | null {
    const text = this.targetText.trim().replace(/^@/, '').toLowerCase();
    if (this.targetId !== null) return { userId: this.targetId };
    return /^\w{1,25}$/.test(text) ? { login: text } : null;
  }

  private buildAdminModal(modal: HTMLElement): void {
    const st = this.adminState;
    if (!this.me?.admin || !st) {
      this.closeModal();
      return;
    }

    modal.appendChild(this.buildHeader('Администрирование'));

    const body = document.createElement('div');
    body.className = 'cs-modal-body';

    // Секция: выбор пользователя
    const targetSec = document.createElement('div');
    targetSec.className = 'cs-section';
    const targetLbl = document.createElement('div');
    targetLbl.className = 'cs-label';
    targetLbl.textContent = 'Пользователь';

    const input = document.createElement('input');
    input.className = 'cs-input';
    input.placeholder = 'Логин Twitch или кликните по персонажу на сцене';
    input.value = this.targetText;
    input.oninput = () => {
      this.targetText = input.value;
      this.targetId = null;
    };
    targetSec.append(targetLbl, input);

    if (this.targetId !== null) {
      const tag = document.createElement('div');
      tag.className = 'cs-target-tag';
      const info = document.createElement('span');
      info.textContent = `Выбран персонаж (ID ${this.targetId})`;
      const clearBtn = this.button(
        'Сбросить',
        () => {
          this.targetId = null;
          this.targetText = '';
          this.renderModal();
        },
        'ghost',
        true,
      );
      tag.append(info, clearBtn);
      targetSec.appendChild(tag);
    }
    body.appendChild(targetSec);

    // Секция: локация
    if (st.locations.length > 1) {
      const locSec = document.createElement('div');
      locSec.className = 'cs-section';
      const locLbl = document.createElement('div');
      locLbl.className = 'cs-label';
      locLbl.textContent = 'Локация';
      const locRow = document.createElement('div');
      locRow.className = 'cs-row';
      for (const id of st.locations) {
        locRow.appendChild(
          this.button(
            id,
            () => this.h.onAdmin({ login: 'x' }, { kind: 'setLocation', location: id }),
            id === st.location ? 'success' : 'default',
            true,
          ),
        );
      }
      locSec.append(locLbl, locRow);
      body.appendChild(locSec);
    }

    // Секция: управление скином
    const skinSec = document.createElement('div');
    skinSec.className = 'cs-section';
    const skinLbl = document.createElement('div');
    skinLbl.className = 'cs-label';
    skinLbl.textContent = 'Скин и доступ к закрытым скинам';

    const sel = document.createElement('select');
    sel.className = 'cs-select';
    for (const id of st.skins) {
      const o = document.createElement('option');
      o.value = id;
      o.textContent = st.privateSkins.includes(id) ? `${id} (закрытый)` : id;
      sel.appendChild(o);
    }
    if (this.adminSkin && st.skins.includes(this.adminSkin)) sel.value = this.adminSkin;
    sel.onchange = () => {
      this.adminSkin = sel.value;
    };

    const runAction = (make: () => AdminAction): void => {
      const t = this.currentTarget();
      if (!t) {
        this.setNote('Укажите логин или выберите персонажа на сцене');
        return;
      }
      this.adminSkin = sel.value;
      this.h.onAdmin(t, make());
    };

    const skinRow = document.createElement('div');
    skinRow.className = 'cs-row';
    skinRow.append(
      this.button('Назначить скин', () => runAction(() => ({ kind: 'setSkin', skin: sel.value })), 'primary', true),
      this.button('Сбросить скин', () => runAction(() => ({ kind: 'resetSkin' })), 'default', true),
      this.button('Выдать доступ', () => runAction(() => ({ kind: 'grant', skin: sel.value, grant: true })), 'default', true),
      this.button('Отозвать доступ', () => runAction(() => ({ kind: 'grant', skin: sel.value, grant: false })), 'ghost', true),
    );
    skinSec.append(skinLbl, sel, skinRow);
    body.appendChild(skinSec);

    // Секция: статус и видимость
    const modSec = document.createElement('div');
    modSec.className = 'cs-section';
    const modLbl = document.createElement('div');
    modLbl.className = 'cs-label';
    modLbl.textContent = 'Статус и видимость на сцене';

    const botRow = document.createElement('div');
    botRow.className = 'cs-row';
    botRow.append(
      this.button('Бот', () => runAction(() => ({ kind: 'setBot', bot: true })), 'default', true),
      this.button('Не бот', () => runAction(() => ({ kind: 'setBot', bot: false })), 'default', true),
      this.button('Снять пометку', () => runAction(() => ({ kind: 'setBot', bot: null })), 'ghost', true),
    );

    const visRow = document.createElement('div');
    visRow.className = 'cs-row';
    visRow.append(
      this.button('Скрыть', () => runAction(() => ({ kind: 'hide', hidden: true })), 'danger', true),
      this.button('Показать', () => runAction(() => ({ kind: 'hide', hidden: false })), 'default', true),
      this.button('Убрать со сцены', () => runAction(() => ({ kind: 'kick' })), 'danger', true),
    );

    modSec.append(modLbl, botRow, visRow);
    body.appendChild(modSec);

    // Секция: активные пометки
    if (st.hidden.length > 0 || st.bots.length > 0) {
      const listsSec = document.createElement('div');
      listsSec.className = 'cs-section';
      const addList = (title: string, items: { id: string; label: string; name: string }[]): void => {
        if (items.length === 0) return;
        const lbl = document.createElement('div');
        lbl.className = 'cs-label';
        lbl.textContent = title;
        const row = document.createElement('div');
        row.className = 'cs-inline-links';
        for (const item of items) {
          row.appendChild(
            this.button(
              item.label,
              () => {
                this.targetId = item.id;
                this.targetText = item.name;
                this.renderModal();
              },
              'ghost',
              true,
            ),
          );
        }
        listsSec.append(lbl, row);
      };
      addList(
        'Скрытые пользователи',
        st.hidden.map((u) => ({ id: u.id, label: u.login || u.id, name: u.login || u.id })),
      );
      addList(
        'Ручные пометки ботов',
        st.bots.map((b) => ({
          id: b.id,
          label: `${b.login || b.id}${b.bot ? '' : ' (не бот)'}`,
          name: b.login || b.id,
        })),
      );
      body.appendChild(listsSec);
    }

    const footer = document.createElement('div');
    footer.className = 'cs-modal-footer';
    footer.append(this.button('Закрыть', () => this.closeModal(), 'primary'));

    modal.append(body, footer);
  }
}

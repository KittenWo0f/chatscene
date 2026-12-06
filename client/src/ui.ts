import {
  isHexColor,
  type AdminAction,
  type AdminStateMessage,
  type AdminTarget,
  type ChatRole,
  type MeMessage,
  type SkinManifest,
} from '@chatscene/shared';
import type { BlacklistEntry } from './blacklist.js';
import { drawRoleOnPreview } from './roleBadges.js';

export interface SceneUserInfo {
  id: string;
  name: string;
  skin?: string;
  color?: string;
  role?: ChatRole;
}

export interface UiHandlers {
  onLogin: (withChat: boolean) => void;
  onLogout: () => void;
  onPickSkin: (skin: string) => void;
  onAdmin: (target: AdminTarget, action: AdminAction) => void;
  onSendChat: (text: string) => void;
  onToggleSnowballMode: (enabled: boolean) => void;
  onAddBlacklist: (target: { id?: string; name: string }) => void;
  onRemoveBlacklist: (key: string) => void;
  onClearBlacklist: () => void;
}

type ModalKind = 'login' | 'skins' | 'blacklist' | 'admin' | 'character' | null;

interface SkinThumb {
  name: string;
  frameWidth: number;
  frameHeight: number;
  anchorX: number;
  anchorY: number;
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
        return {
          name: m.name || id,
          frameWidth: m.frameWidth,
          frameHeight: m.frameHeight,
          anchorX: m.anchor.x,
          anchorY: m.anchor.y,
          width: m.frameWidth * 2,
          height: m.frameHeight * 2,
          src: c,
        };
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

function readablePreviewColor(raw?: string): string {
  if (!isHexColor(raw)) return '#f3f4f6';
  const r = parseInt(raw.slice(1, 3), 16);
  const g = parseInt(raw.slice(3, 5), 16);
  const b = parseInt(raw.slice(5, 7), 16);
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  const lum = 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  if (lum >= 0.34) return raw;
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;
  const l = (max + min) / 2;
  const s = d === 0 ? 0 : l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (d !== 0) {
    if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0);
    else if (max === gn) h = (bn - rn) / d + 2;
    else h = (rn - gn) / d + 4;
    h /= 6;
  }
  const hslToRgb = (hh: number, ss: number, ll: number): [number, number, number] => {
    if (ss === 0) {
      const v = Math.round(ll * 255);
      return [v, v, v];
    }
    const hue2rgb = (p: number, q: number, t: number): number => {
      let tt = t;
      if (tt < 0) tt += 1;
      if (tt > 1) tt -= 1;
      if (tt < 1 / 6) return p + (q - p) * 6 * tt;
      if (tt < 1 / 2) return q;
      if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
      return p;
    };
    const q = ll < 0.5 ? ll * (1 + ss) : ll + ss - ll * ss;
    const p = 2 * ll - q;
    return [
      Math.round(hue2rgb(p, q, hh + 1 / 3) * 255),
      Math.round(hue2rgb(p, q, hh) * 255),
      Math.round(hue2rgb(p, q, hh - 1 / 3) * 255),
    ];
  };
  let lo = l;
  let hi = 0.96;
  for (let i = 0; i < 12; i++) {
    const mid = (lo + hi) / 2;
    const [mr, mg, mb] = hslToRgb(h, s, mid);
    if (0.2126 * lin(mr) + 0.7152 * lin(mg) + 0.0722 * lin(mb) >= 0.34) hi = mid;
    else lo = mid;
  }
  const [fr, fg, fb] = hslToRgb(h, s, hi);
  return `#${[fr, fg, fb].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

function makeCharacterStageCanvas(thumb: SkinThumb, role?: ChatRole): HTMLCanvasElement {
  const scale = 2;
  const logicalW = 38;
  const logicalH = 48;
  const anchorX = 17;
  const anchorY = 44;

  const c = document.createElement('canvas');
  c.width = logicalW * scale;
  c.height = logicalH * scale;
  c.style.cssText = `width:${logicalW * scale}px;height:${logicalH * scale}px;image-rendering:pixelated`;
  const ctx = c.getContext('2d');
  if (!ctx) return c;

  ctx.imageSmoothingEnabled = false;
  ctx.fillStyle = 'rgba(0, 0, 0, 0.34)';
  ctx.beginPath();
  ctx.ellipse(anchorX * scale, anchorY * scale + 1, 9 * scale, 2.5 * scale, 0, 0, Math.PI * 2);
  ctx.fill();

  const sx = Math.round((anchorX - thumb.anchorX) * scale);
  const sy = Math.round((anchorY - thumb.anchorY) * scale);
  ctx.drawImage(thumb.src, sx, sy, thumb.frameWidth * scale, thumb.frameHeight * scale);

  if (role) {
    drawRoleOnPreview(ctx, role, scale, anchorX, anchorY);
  }
  return c;
}

const ROLE_LABELS: Record<ChatRole, string> = {
  broadcaster: 'Стример',
  mod: 'Модератор',
  vip: 'VIP',
};

/** Единый HUD и модальные окна управления. Весь пользовательский текст выводится через textContent. */
export class Panel {
  private readonly snowWrap = document.createElement('div');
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
  private locationId = '';
  private snowballMode = false;
  private adminState: AdminStateMessage | null = null;
  private targetText = '';
  private targetId: string | null = null;
  private adminSkin = '';
  private pickedChar: SceneUserInfo | null = null;
  private blacklist: readonly BlacklistEntry[] = [];
  private sceneUsers: readonly SceneUserInfo[] = [];
  private blacklistInputValue = '';

  constructor(private readonly h: UiHandlers) {
    this.snowWrap.className = 'cs-snow-wrap';
    this.stopSceneEvents(this.snowWrap);
    document.body.appendChild(this.snowWrap);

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

    // Сдвиг строки чата над экранной клавиатурой на мобильных браузерах.
    const vv = window.visualViewport;
    if (vv) {
      const syncKeyboardOffset = (): void => {
        const kb = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
        this.chatRoot.style.bottom = kb > 24 ? `${Math.round(kb + 8)}px` : '';
      };
      vv.addEventListener('resize', syncKeyboardOffset);
      vv.addEventListener('scroll', syncKeyboardOffset);
    }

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

  setLocation(locId: string): void {
    this.locationId = locId;
    if (locId !== 'winter' && this.snowballMode) {
      this.snowballMode = false;
      this.h.onToggleSnowballMode(false);
    }
    this.renderSnowToggle();
  }

  setMe(me: MeMessage | null): void {
    this.me = me;
    if (!me) {
      this.chatInput.value = '';
      if (this.snowballMode) {
        this.snowballMode = false;
        this.h.onToggleSnowballMode(false);
      }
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

  setSceneUsers(users: readonly SceneUserInfo[]): void {
    this.sceneUsers = users;
    if (this.pickedChar) {
      const fresh = users.find((u) => u.id === this.pickedChar!.id);
      if (fresh) this.pickedChar = fresh;
    }
    // Перерисовываем только список подсказок ЧС, чтобы не сбивать фокус ввода.
    if (this.activeModal === 'blacklist') {
      this.syncSceneUsersDatalist();
    }
  }

  /** Открывает окно действий и превью при клике по персонажу на сцене. */
  pickCharacter(char: SceneUserInfo): void {
    this.pickedChar = char;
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

  private noteTimer: number | null = null;

  setNote(text: string): void {
    if (this.noteTimer !== null) {
      window.clearTimeout(this.noteTimer);
      this.noteTimer = null;
    }
    this.note = text;
    if (text) {
      this.toast.textContent = text;
      this.toast.style.display = 'block';
      this.noteTimer = window.setTimeout(() => {
        this.toast.style.display = 'none';
        this.note = '';
        this.noteTimer = null;
      }, 4500);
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

  private renderSnowToggle(): void {
    this.snowWrap.replaceChildren();
    if (this.locationId !== 'winter') {
      this.snowWrap.style.display = 'none';
      return;
    }

    const box = document.createElement('div');
    box.className = 'cs-snow-box';

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = this.snowballMode ? 'cs-btn cs-snow-btn is-active' : 'cs-btn cs-snow-btn';
    btn.setAttribute('aria-pressed', String(this.snowballMode));
    btn.textContent = this.snowballMode ? 'Выйти из снежков' : 'Бросить снежок';
    btn.onclick = () => {
      if (!this.me) {
        this.setNote('Войдите через Twitch, чтобы бросать снежки');
        this.openModal('login');
        return;
      }
      this.snowballMode = !this.snowballMode;
      this.h.onToggleSnowballMode(this.snowballMode);
      this.renderSnowToggle();
    };
    box.appendChild(btn);
    this.snowWrap.appendChild(box);

    if (this.snowballMode && this.me) {
      const isCoarse = typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
      const hint = document.createElement('div');
      hint.className = 'cs-snow-hint';
      hint.textContent = isCoarse ? 'Тап — снежок · Удержание — идти' : 'ЛКМ — снежок · ПКМ — идти';
      this.snowWrap.appendChild(hint);
    }

    this.snowWrap.style.display = 'flex';
  }

  private render(): void {
    this.renderSnowToggle();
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

    modal.appendChild(this.buildHeader('О пользователе', blockedEntry ? 'в чёрном списке' : 'на сцене'));

    const body = document.createElement('div');
    body.className = 'cs-modal-body';

    // Превью персонажа точно как на сцене: скин, цвет ника и атрибуты роли
    const preview = document.createElement('div');
    preview.className = 'cs-char-preview';

    const stage = document.createElement('div');
    stage.className = 'cs-char-stage';

    const info = document.createElement('div');
    info.className = 'cs-char-info';

    const nameEl = document.createElement('div');
    nameEl.className = 'cs-char-name';
    nameEl.textContent = char.name;
    nameEl.style.color = readablePreviewColor(char.color);

    const roleEl = document.createElement('span');
    roleEl.className = char.role ? `cs-role-tag is-${char.role}` : 'cs-role-tag';
    roleEl.textContent = char.role ? ROLE_LABELS[char.role] : 'Чатер';

    const skinMeta = document.createElement('div');
    skinMeta.className = 'cs-char-meta';
    const skinId = char.skin || 'knight';
    skinMeta.textContent = `Скин: ${skinId}`;

    info.append(nameEl, roleEl, skinMeta);
    preview.append(stage, info);
    body.appendChild(preview);

    void loadSkinThumb(skinId).then((thumb) => {
      if (!thumb || !stage.isConnected) return;
      stage.replaceChildren(makeCharacterStageCanvas(thumb, char.role));
      skinMeta.textContent = `Скин: ${thumb.name}`;
    });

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

    // Секция: визуальный выбор скина и управление общим доступом
    const skinSec = document.createElement('div');
    skinSec.className = 'cs-section';

    if (!this.adminSkin || !st.skins.includes(this.adminSkin)) {
      this.adminSkin = st.skins[0] ?? '';
    }

    const skinLbl = document.createElement('div');
    skinLbl.className = 'cs-label';
    skinLbl.textContent = `Скины и доступ (${st.skins.length})`;

    const hiddenSet = new Set(st.hiddenSkins);
    const privateSet = new Set(st.privateSkins);
    const cards = new Map<string, HTMLButtonElement>();

    const scroll = document.createElement('div');
    scroll.className = 'cs-skin-grid-scroll';
    const grid = document.createElement('div');
    grid.className = 'cs-skin-grid';

    const toggleHideBtn = this.button(
      '',
      () => {
        if (!this.adminSkin) return;
        const nextHidden = !hiddenSet.has(this.adminSkin);
        this.h.onAdmin({ login: 'x' }, { kind: 'hideSkin', skin: this.adminSkin, hidden: nextHidden });
      },
      'default',
      true,
    );

    const grantBtn = this.button('Выдать доступ', () => runAction(() => ({ kind: 'grant', skin: this.adminSkin, grant: true })), 'default', true);
    const revokeBtn = this.button('Отозвать доступ', () => runAction(() => ({ kind: 'grant', skin: this.adminSkin, grant: false })), 'ghost', true);

    const syncSelectedSkinUi = (): void => {
      for (const [id, card] of cards) {
        card.classList.toggle('is-active', id === this.adminSkin);
      }
      const isHidden = hiddenSet.has(this.adminSkin);
      const isPrivate = privateSet.has(this.adminSkin);
      const isBot = this.adminSkin === 'bot';
      toggleHideBtn.textContent = isHidden ? 'Открыть для всех' : 'Скрыть от всех';
      toggleHideBtn.className = isHidden ? 'cs-btn cs-btn-success cs-btn-sm' : 'cs-btn cs-btn-danger cs-btn-sm';
      toggleHideBtn.disabled = !this.adminSkin || isBot;
      grantBtn.disabled = !isPrivate;
      revokeBtn.disabled = !isPrivate;
    };

    for (const id of st.skins) {
      const card = document.createElement('button');
      card.type = 'button';
      const isHidden = hiddenSet.has(id);
      const isPrivate = privateSet.has(id);
      card.className = [
        'cs-skin-card',
        id === this.adminSkin ? 'is-active' : '',
        isHidden ? 'is-hidden-public' : '',
      ]
        .filter(Boolean)
        .join(' ');
      card.title = id;

      const label = document.createElement('span');
      label.className = 'cs-skin-name';
      label.textContent = id;
      card.appendChild(label);

      if (isHidden) {
        const b = document.createElement('span');
        b.className = 'cs-skin-badge is-hidden';
        b.textContent = 'скрыт';
        card.appendChild(b);
      } else if (isPrivate) {
        const b = document.createElement('span');
        b.className = 'cs-skin-badge is-private';
        b.textContent = 'закрытый';
        card.appendChild(b);
      }

      card.onclick = () => {
        this.adminSkin = id;
        syncSelectedSkinUi();
      };

      void loadSkinThumb(id).then((thumb) => {
        if (thumb && card.isConnected) {
          card.title = `${thumb.name} (${id})`;
          card.prepend(makePreviewCanvas(thumb));
        }
      });

      cards.set(id, card);
      grid.appendChild(card);
    }
    scroll.appendChild(grid);

    const runAction = (make: () => AdminAction): void => {
      const t = this.currentTarget();
      if (!t) {
        this.setNote('Укажите логин или выберите персонажа на сцене');
        return;
      }
      this.h.onAdmin(t, make());
    };

    syncSelectedSkinUi();

    const skinRow = document.createElement('div');
    skinRow.className = 'cs-row';
    skinRow.append(
      this.button('Назначить скин', () => runAction(() => ({ kind: 'setSkin', skin: this.adminSkin })), 'primary', true),
      this.button('Сбросить скин', () => runAction(() => ({ kind: 'resetSkin' })), 'default', true),
      grantBtn,
      revokeBtn,
      toggleHideBtn,
    );
    skinSec.append(skinLbl, scroll, skinRow);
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

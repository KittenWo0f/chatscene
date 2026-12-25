import type { ChatRole, ManualAnimName } from '@chatscene/shared';
import { DANCE_MENU_ITEMS } from '../danceStyles.js';
import { uiButton } from './icons.js';

const ANIM_MENU_ITEMS: ReadonlyArray<{ anim: ManualAnimName; emoji: string; label: string }> = [
  { anim: 'wave', emoji: '👋', label: 'Помахать' },
  { anim: 'dance', emoji: '💃', label: 'Танец' },
  { anim: 'sad', emoji: '😢', label: 'Грусть' },
  { anim: 'laugh', emoji: '😂', label: 'Смех' },
  { anim: 'cheer', emoji: '🎉', label: 'Радость' },
  { anim: 'angry', emoji: '😡', label: 'Злость' },
  { anim: 'sleep', emoji: '😴', label: 'Сон' },
  { anim: 'sleepLie', emoji: '🛌', label: 'Сон лёжа' },
  { anim: 'love', emoji: '❤️', label: 'Любовь' },
  { anim: 'panic', emoji: '😱', label: 'Паника' },
];

export interface ActionsMenuOptions {
  root: HTMLElement;
  isAuthenticated: () => boolean;
  onRequireAuth: () => void;
  onToggleSnowballMode: (enabled: boolean) => void;
  onToggleSwordMode: (enabled: boolean) => void;
  onToggleSled: () => void;
  onHoldBeer: (hold: boolean) => void;
  onPlayAnim: (anim: ManualAnimName | 'idle') => void;
}

export class ActionsMenuController {
  private locationId = '';
  private snowballsEnabled = false;
  private snowballMode = false;
  private selfRole: ChatRole | null = null;
  private swordMode = false;
  private actionsMenuOpen = false;
  private danceMenuOpen = false;
  private sledActive = false;
  private sledBtn: HTMLButtonElement | null = null;
  private beerHeld = false;
  private beerBusy = false;
  private selfKo = false;
  private beerBtn: HTMLButtonElement | null = null;
  private snowBtn: HTMLButtonElement | null = null;
  private swordBtn: HTMLButtonElement | null = null;
  private selfAnim: ManualAnimName | null = null;
  private actionsToggleBtn: HTMLButtonElement | null = null;
  private animStopBtn: HTMLButtonElement | null = null;
  private readonly animMenuBtns = new Map<ManualAnimName, HTMLButtonElement>();
  private snowballChargeUntil = 0;
  private snowballChargeTotalMs = 0;
  private swordChargeUntil = 0;
  private swordChargeTotalMs = 0;
  private chargeRaf: number | null = null;
  private snowChargeWrapEl: HTMLDivElement | null = null;
  private snowChargeStateEl: HTMLSpanElement | null = null;
  private snowChargeFillEl: HTMLDivElement | null = null;

  constructor(private readonly opt: ActionsMenuOptions) {
    document.addEventListener(
      'pointerdown',
      (e) => {
        if (!this.actionsMenuOpen) return;
        const target = e.target;
        if (target instanceof Node && this.opt.root.contains(target)) return;
        this.actionsMenuOpen = false;
        this.render();
      },
      true,
    );
  }

  get isOpen(): boolean {
    return this.actionsMenuOpen;
  }

  close(): void {
    if (!this.actionsMenuOpen) return;
    this.actionsMenuOpen = false;
    this.render();
  }

  setLocation(locId: string, snowballsEnabled?: boolean): void {
    this.locationId = locId;
    this.snowballsEnabled = snowballsEnabled ?? (locId === 'winter');
    if (!this.snowballsEnabled && this.snowballMode) {
      this.snowballMode = false;
      this.opt.onToggleSnowballMode(false);
    }
    this.render();
  }

  onAuthenticatedChange(authed: boolean): void {
    if (!authed) {
      this.actionsMenuOpen = false;
      this.selfAnim = null;
      this.selfRole = null;
      this.sledActive = false;
      this.beerHeld = false;
      this.beerBusy = false;
      this.selfKo = false;
      if (this.snowballMode) {
        this.snowballMode = false;
        this.opt.onToggleSnowballMode(false);
      }
      if (this.swordMode) {
        this.swordMode = false;
        this.opt.onToggleSwordMode(false);
      }
    }
  }

  setSelfRole(role: ChatRole | null): void {
    if (this.selfRole === role) return;
    this.selfRole = role;
    if (role !== 'mod' && this.swordMode) {
      this.swordMode = false;
      this.opt.onToggleSwordMode(false);
    }
    this.render();
  }

  setSelfKo(ko: boolean): void {
    if (this.selfKo === ko) return;
    this.selfKo = ko;
    this.render();
  }

  setSled(active: boolean): void {
    if (this.sledActive === active) return;
    this.sledActive = active;
    this.render();
  }

  setBeer(held: boolean, busy: boolean): void {
    if (this.beerHeld === held && this.beerBusy === busy) return;
    this.beerHeld = held;
    this.beerBusy = busy;
    this.syncUi();
  }

  setSelfAnim(anim: ManualAnimName | null): void {
    if (this.selfAnim === anim) return;
    this.selfAnim = anim;
    this.syncUi();
  }

  private scheduleChargeRaf(): void {
    if (this.chargeRaf !== null) return;
    const step = (): void => {
      this.chargeRaf = null;
      this.syncSnowChargeUi();
      const now = performance.now();
      if (now < this.snowballChargeUntil || now < this.swordChargeUntil) {
        this.chargeRaf = window.requestAnimationFrame(step);
      }
    };
    this.chargeRaf = window.requestAnimationFrame(step);
  }

  triggerSnowballCooldown(durationMs: number): void {
    this.snowballChargeTotalMs = Math.max(1, durationMs);
    this.snowballChargeUntil = performance.now() + this.snowballChargeTotalMs;
    this.syncSnowChargeUi();
    this.scheduleChargeRaf();
  }

  triggerSwordCooldown(durationMs: number): void {
    this.swordChargeTotalMs = Math.max(1, durationMs);
    this.swordChargeUntil = performance.now() + this.swordChargeTotalMs;
    this.syncSnowChargeUi();
    this.scheduleChargeRaf();
  }

  private syncSnowChargeUi(): void {
    if (!this.snowChargeWrapEl || !this.snowChargeStateEl || !this.snowChargeFillEl) return;
    const isSword = this.swordMode && this.selfRole === 'mod';
    const until = isSword ? this.swordChargeUntil : this.snowballChargeUntil;
    const totalMs = isSword ? this.swordChargeTotalMs : this.snowballChargeTotalMs;
    const remMs = Math.max(0, until - performance.now());
    const ready = remMs <= 0 || totalMs <= 0;
    const progress = ready ? 1 : Math.max(0, Math.min(1, 1 - remMs / totalMs));
    this.snowChargeWrapEl.classList.toggle('is-ready', ready);
    this.snowChargeStateEl.textContent = ready ? 'Готов' : `${(remMs / 1000).toFixed(1)} с`;
    this.snowChargeFillEl.style.transform = `scaleX(${progress.toFixed(4)})`;
  }

  private syncUi(): void {
    if (this.actionsToggleBtn) {
      const hasAnimOrOpen = this.actionsMenuOpen || this.selfAnim !== null;
      const isSword = !this.selfKo && this.swordMode && this.selfRole === 'mod';
      const isSnow = !this.selfKo && !isSword && this.snowballMode;
      this.actionsToggleBtn.classList.toggle('is-sword', isSword);
      this.actionsToggleBtn.classList.toggle('is-snow', isSnow);
      this.actionsToggleBtn.classList.toggle('is-active', !this.selfKo && !isSnow && !isSword && hasAnimOrOpen);
      this.actionsToggleBtn.classList.toggle('is-ko', this.selfKo);
      this.actionsToggleBtn.setAttribute('aria-expanded', String(this.actionsMenuOpen));
    }
    if (this.swordBtn) {
      this.swordBtn.disabled = this.selfKo;
    }
    if (this.snowBtn) {
      this.snowBtn.disabled = this.selfKo;
    }
    if (this.sledBtn) {
      this.sledBtn.disabled = this.selfKo || this.beerBusy;
      this.sledBtn.textContent = this.sledActive ? '🛷 Убрать санки' : '🛷 Вызвать санки';
      this.sledBtn.setAttribute('aria-pressed', String(this.sledActive));
    }
    if (this.beerBtn) {
      this.beerBtn.disabled = this.beerBusy || this.selfKo;
      this.beerBtn.textContent = this.beerHeld ? '🍺 Убрать пиво' : '🍺 Достать пиво';
      this.beerBtn.setAttribute('aria-pressed', String(this.beerHeld));
    }
    if (this.animStopBtn) {
      this.animStopBtn.disabled = this.selfKo;
      this.animStopBtn.style.display = this.selfAnim ? '' : 'none';
    }
    for (const [anim, btn] of this.animMenuBtns) {
      const isActive = this.selfAnim === anim;
      btn.disabled = this.selfKo;
      btn.classList.toggle('is-active', isActive);
      btn.setAttribute('aria-pressed', String(isActive));
    }
  }

  render(): void {
    if (!this.actionsMenuOpen) this.danceMenuOpen = false;
    const authed = this.opt.isAuthenticated();
    this.opt.root.replaceChildren();
    this.snowChargeWrapEl = null;
    this.snowChargeStateEl = null;
    this.snowChargeFillEl = null;
    this.actionsToggleBtn = null;
    this.animStopBtn = null;
    this.animMenuBtns.clear();
    this.sledBtn = null;
    this.beerBtn = null;
    this.snowBtn = null;
    this.swordBtn = null;

    const box = document.createElement('div');
    box.className = 'cs-snow-box';

    const actionsBtn = document.createElement('button');
    actionsBtn.type = 'button';
    actionsBtn.className = 'cs-btn cs-actions-btn';
    actionsBtn.textContent = this.selfKo ? '😴 Без сознания' : 'Действия';
    actionsBtn.onclick = () => {
      if (!this.opt.isAuthenticated()) {
        this.opt.onRequireAuth();
        return;
      }
      this.actionsMenuOpen = !this.actionsMenuOpen;
      this.render();
    };
    this.actionsToggleBtn = actionsBtn;
    box.appendChild(actionsBtn);
    this.opt.root.appendChild(box);

    if (this.actionsMenuOpen && authed) {
      const menu = document.createElement('div');
      menu.className = 'cs-actions-menu';
      menu.setAttribute('role', 'region');
      menu.setAttribute('aria-label', 'Действия персонажа');

      if (this.selfKo) {
        const koNote = document.createElement('div');
        koNote.className = 'cs-actions-ko-note';
        koNote.textContent = 'Персонаж сбит и отдыхает 10 с — действия временно недоступны.';
        menu.appendChild(koNote);
      }

      if (this.selfRole === 'mod') {
        const swordBtn = document.createElement('button');
        swordBtn.type = 'button';
        swordBtn.className = this.swordMode
          ? 'cs-btn cs-actions-sword-btn is-active'
          : 'cs-btn cs-actions-sword-btn';
        swordBtn.setAttribute('aria-pressed', String(this.swordMode));
        swordBtn.textContent = this.swordMode ? '⚔️ Убрать меч' : '⚔️ Бить мечом';
        swordBtn.onclick = () => {
          if (this.selfKo) return;
          this.swordMode = !this.swordMode;
          this.actionsMenuOpen = false;
          if (this.swordMode && this.snowballMode) {
            this.snowballMode = false;
            this.opt.onToggleSnowballMode(false);
          }
          if (this.swordMode && this.beerHeld) {
            this.opt.onHoldBeer(false);
          }
          this.opt.onToggleSwordMode(this.swordMode);
          this.render();
        };
        this.swordBtn = swordBtn;
        menu.appendChild(swordBtn);
      }

      if (this.snowballsEnabled) {
        const snowBtn = document.createElement('button');
        snowBtn.type = 'button';
        snowBtn.className = this.snowballMode
          ? 'cs-btn cs-actions-snow-btn is-active'
          : 'cs-btn cs-actions-snow-btn';
        snowBtn.setAttribute('aria-pressed', String(this.snowballMode));
        snowBtn.textContent = this.snowballMode ? '❄️ Выйти из снежков' : '❄️ Бросить снежок';
        snowBtn.onclick = () => {
          if (this.selfKo) return;
          this.snowballMode = !this.snowballMode;
          this.actionsMenuOpen = false;
          if (this.snowballMode && this.swordMode) {
            this.swordMode = false;
            this.opt.onToggleSwordMode(false);
          }
          this.opt.onToggleSnowballMode(this.snowballMode);
          this.render();
        };
        this.snowBtn = snowBtn;
        menu.appendChild(snowBtn);
      }

      if (this.selfRole === 'mod' || this.snowballsEnabled) {
        const divider = document.createElement('div');
        divider.className = 'cs-actions-divider';
        menu.appendChild(divider);
      }

      const beer = uiButton('🍺 Достать пиво', () => {
        if (this.beerBusy || this.selfKo) return;
        this.actionsMenuOpen = false;
        if (!this.beerHeld && this.snowballMode) {
          this.snowballMode = false;
          this.opt.onToggleSnowballMode(false);
        }
        if (!this.beerHeld && this.swordMode) {
          this.swordMode = false;
          this.opt.onToggleSwordMode(false);
        }
        this.opt.onHoldBeer(!this.beerHeld);
        this.render();
      }, 'ghost');
      beer.classList.add('cs-actions-snow-btn');
      this.beerBtn = beer;
      menu.append(beer);

      const sled = uiButton('🛷 Вызвать санки', () => {
        this.actionsMenuOpen = false;
        this.opt.onToggleSled();
        this.render();
      }, 'ghost');
      sled.classList.add('cs-actions-snow-btn');
      this.sledBtn = sled;
      menu.append(sled);

      const head = document.createElement('div');
      head.className = 'cs-anim-menu-head';
      const title = document.createElement('span');
      title.className = 'cs-anim-menu-title';
      title.textContent = this.danceMenuOpen ? 'Танец' : 'Анимации';
      if (this.danceMenuOpen) {
        const back = uiButton('← Назад', () => {
          this.danceMenuOpen = false;
          this.render();
        }, 'ghost', true);
        head.appendChild(back);
      }

      const stopBtn = uiButton('Сбросить', () => {
        if (this.selfKo) return;
        this.actionsMenuOpen = false;
        this.setSelfAnim(null);
        this.opt.onPlayAnim('idle');
        this.render();
      }, 'ghost', true);
      this.animStopBtn = stopBtn;
      head.append(title, stopBtn);

      const grid = document.createElement('div');
      grid.className = this.danceMenuOpen ? 'cs-anim-grid cs-anim-grid-dance' : 'cs-anim-grid';
      for (const item of this.danceMenuOpen ? DANCE_MENU_ITEMS : ANIM_MENU_ITEMS) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'cs-anim-item';
        const em = document.createElement('span');
        em.className = 'cs-anim-item-emoji';
        em.setAttribute('aria-hidden', 'true');
        em.textContent = item.emoji;
        const lbl = document.createElement('span');
        lbl.className = 'cs-anim-item-label';
        lbl.textContent = item.label;
        b.append(em, lbl);
        b.onclick = () => {
          if (this.selfKo) return;
          if (item.anim === 'dance') {
            this.danceMenuOpen = true;
            this.render();
            return;
          }
          const next = this.selfAnim === item.anim ? 'idle' : item.anim;
          this.actionsMenuOpen = false;
          this.setSelfAnim(next === 'idle' ? null : next);
          this.opt.onPlayAnim(next);
          this.render();
        };
        if (item.anim !== 'dance') this.animMenuBtns.set(item.anim, b);
        grid.appendChild(b);
      }

      menu.append(head, grid);
      this.opt.root.appendChild(menu);
    }

    this.syncUi();

    const swordActive = this.swordMode && this.selfRole === 'mod';
    const snowActive = !swordActive && this.snowballsEnabled && this.snowballMode;
    if ((swordActive || snowActive) && authed && !this.actionsMenuOpen && !this.selfKo) {
      const charge = document.createElement('div');
      charge.className = swordActive ? 'cs-snow-charge is-sword' : 'cs-snow-charge';
      const head = document.createElement('div');
      head.className = 'cs-snow-charge-head';
      const lbl = document.createElement('span');
      lbl.textContent = swordActive ? 'Меч' : 'Снежок';
      const state = document.createElement('span');
      head.append(lbl, state);
      const track = document.createElement('div');
      track.className = 'cs-snow-charge-track';
      const fill = document.createElement('div');
      fill.className = 'cs-snow-charge-fill';
      track.appendChild(fill);
      charge.append(head, track);
      this.opt.root.appendChild(charge);
      this.snowChargeWrapEl = charge;
      this.snowChargeStateEl = state;
      this.snowChargeFillEl = fill;
      this.syncSnowChargeUi();

      const isCoarse = typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
      const hint = document.createElement('div');
      hint.className = swordActive ? 'cs-snow-hint is-sword' : 'cs-snow-hint';
      hint.textContent = swordActive
        ? (isCoarse ? 'Тап — удар мечом · Удержание — идти' : 'ЛКМ — удар мечом · ПКМ или WASD — идти')
        : (isCoarse ? 'Тап — снежок · Удержание — идти' : 'ЛКМ — снежок · ПКМ или WASD — идти');
      this.opt.root.appendChild(hint);
    }

    this.opt.root.style.display = 'flex';
  }
}

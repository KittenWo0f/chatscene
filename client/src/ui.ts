import {
  badgeKey,
  ensureReadableColor,
  isAllowedEmoteUrl,
  matchesBlacklist,
  type BlacklistEntry,
  type AdminAction,
  type AdminStateMessage,
  type AdminTarget,
  type BadgeCatalogEntry,
  type ChatBadge,
  type ChatHistoryItem,
  type ChatReplyTarget,
  type ChatRole,
  type EmoteCatalogItem,
  type ManualAnimName,
  type MeMessage,
} from '@chatscene/shared';
import { createBadgeElement, resolveDisplayBadges } from './chatBadges.js';
import { collectMessagePreviews, extractLinksFromText } from './linkPreview.js';
import { isUserMentionedInMessage, splitMentionsInText } from './mentions.js';
import { attachEmoteImg, setEmoteProxyBase } from './scene/emotes.js';
import { ActionsMenuController } from './ui/actionsMenu.js';
import { ChatMediaClient, formatChatTime } from './ui/chatMedia.js';
import {
  chatIcon,
  checkIcon,
  copyIcon,
  exitFullscreenIcon,
  fullscreenIcon,
  menuIcon,
  slidersIcon,
  smileyIcon,
  uiButton,
} from './ui/icons.js';
import { renderModalContent, syncSceneUsersDatalist, type ModalKind, type SceneUserInfo } from './ui/modals.js';
import {
  BUILTIN_EMOJIS,
  CHAT_HEIGHT_STORAGE_KEY,
  CHAT_WIDTH_STORAGE_KEY,
  clampChatHeight,
  clampChatWidth,
  clampPreviewMaxPx,
  DEFAULT_PREVIEW_MAX_PX,
  isPortraitChatLayout,
  MAX_CLIENT_CHAT,
  MAX_PREVIEW_MAX_PX,
  MIN_PREVIEW_MAX_PX,
  PREVIEW_MAX_STORAGE_KEY,
  PREVIEW_PRESETS,
  readInitialChatOpen,
  readStoredNumber,
  saveChatOpen,
  writeStoredNumber,
} from './ui/storage.js';

export type { SceneUserInfo };

export interface UiHandlers {
  onLogin: (withChat: boolean) => void;
  onLogout: () => void;
  onPickSkin: (skin: string) => void;
  onAdmin: (target: AdminTarget, action: AdminAction) => void;
  onSendChat: (text: string, reply?: ChatReplyTarget) => void;
  onToggleSnowballMode: (enabled: boolean) => void;
  onToggleSwordMode: (enabled: boolean) => void;
  onToggleSled: () => void;
  onHoldBeer: (hold: boolean) => void;
  onPlayAnim: (anim: ManualAnimName | 'idle') => void;
  onAddBlacklist: (target: { id?: string; name: string }) => void;
  onRemoveBlacklist: (key: string) => void;
  onClearBlacklist: () => void;
  onSendFeedback: (text: string, name?: string) => void;
  onOpenSceneStudio?: () => void;
  onOpenSkinStudio?: () => void;
}

export interface UiOptions {
  httpBase?: string;
}

type SuggestEntry =
  | { kind: 'mention'; userId: string; name: string; color?: string; role?: ChatRole; badges?: ChatBadge[]; online: boolean }
  | { kind: 'emote'; name: string; url: string; source?: string }
  | { kind: 'emoji'; char: string; label: string };

interface ActiveSuggestQuery {
  mode: 'mention' | 'emote';
  query: string;
  start: number;
  end: number;
}

/** Единый HUD и модальные окна управления. Весь пользовательский текст выводится через textContent. */
export class Panel {
  private readonly snowWrap = document.createElement('div');
  private readonly hud = document.createElement('div');
  private readonly toast = document.createElement('div');
  private readonly drawerHost = document.createElement('div');
  private readonly modalHost = document.createElement('div');
  private readonly chatPanel = document.createElement('aside');
  private readonly chatCountEl = document.createElement('span');
  private readonly chatMessagesEl = document.createElement('div');
  private readonly chatJumpBtn = document.createElement('button');
  private readonly emotePickerEl = document.createElement('div');
  private readonly emoteSearchInput = document.createElement('input');
  private readonly emotePickerBody = document.createElement('div');
  private readonly suggestEl = document.createElement('div');
  private readonly chatFooter = document.createElement('div');
  private readonly chatReplyBanner = document.createElement('div');
  private readonly chatReplyLabel = document.createElement('div');
  private readonly chatReplyPreview = document.createElement('div');
  private readonly chatRoot = document.createElement('form');
  private readonly chatInput = document.createElement('input');
  private readonly emoteToggleBtn = document.createElement('button');
  private readonly chatSettingsBtn = document.createElement('button');
  private readonly chatSettingsEl = document.createElement('div');
  private readonly chatSettingsValEl = document.createElement('span');
  private readonly chatSettingsRange = document.createElement('input');
  private readonly previewPresetBtns = new Map<number, HTMLButtonElement>();
  private readonly chatSplitter = document.createElement('div');
  private readonly chatToggleBtn = document.createElement('button');
  private readonly chatUnreadEl = document.createElement('span');

  private readonly media: ChatMediaClient;
  private readonly actionsMenu: ActionsMenuController;

  private drawerOpen = false;
  private chatOpen = readInitialChatOpen();
  private chatSettingsOpen = false;
  private previewMaxPx = clampPreviewMaxPx(readStoredNumber(PREVIEW_MAX_STORAGE_KEY) ?? DEFAULT_PREVIEW_MAX_PX);
  private emotePickerOpen = false;
  private emoteSearchQuery = '';
  private activeModal: ModalKind = null;
  private lightboxUrl: string | null = null;
  private wantChat = false;
  private me: MeMessage | null = null;
  private noteTimer: number | null = null;
  private adminState: AdminStateMessage | null = null;
  private targetText = '';
  private targetId: string | null = null;
  private adminSkin = '';
  private pickedChar: SceneUserInfo | null = null;
  private blacklist: readonly BlacklistEntry[] = [];
  private sceneUsers: readonly SceneUserInfo[] = [];
  private blacklistInputValue = '';
  private feedbackName = '';
  private feedbackText = '';
  private adminTab: 'manage' | 'feedback' = 'manage';
  private chatMessages: ChatHistoryItem[] = [];
  private replyingTo: ChatReplyTarget | null = null;
  private serverEmotes: EmoteCatalogItem[] = [];
  private seenEmotes = new Map<string, EmoteCatalogItem>();
  private badgeCatalog = new Map<string, BadgeCatalogEntry>();
  private activeSuggest: ActiveSuggestQuery | null = null;
  private suggestItems: SuggestEntry[] = [];
  private suggestIndex = 0;
  private stickToBottom = true;
  private unreadCount = 0;
  private unreadMention = false;

  constructor(private readonly h: UiHandlers, opts: UiOptions = {}) {
    const httpBase = (opts.httpBase ?? '').replace(/\/$/, '');
    if (httpBase) setEmoteProxyBase(httpBase);
    this.media = new ChatMediaClient({
      httpBase,
      onImageClick: (url) => this.openImageModal(url),
      onMediaLayout: () => {
        if (this.stickToBottom) this.scrollChatToBottom();
      },
    });

    this.snowWrap.className = 'cs-snow-wrap';
    this.stopSceneEvents(this.snowWrap);
    document.body.appendChild(this.snowWrap);

    this.actionsMenu = new ActionsMenuController({
      root: this.snowWrap,
      isAuthenticated: () => Boolean(this.me),
      onRequireAuth: () => {
        this.setNote('Войдите через Twitch, чтобы использовать действия');
        this.openModal('login');
      },
      onToggleSnowballMode: (enabled) => this.h.onToggleSnowballMode(enabled),
      onToggleSwordMode: (enabled) => this.h.onToggleSwordMode(enabled),
      onToggleSled: () => this.h.onToggleSled(),
      onHoldBeer: (hold) => this.h.onHoldBeer(hold),
      onPlayAnim: (anim) => this.h.onPlayAnim(anim),
    });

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

    // Боковая (или нижняя на портретных экранах) панель истории и ввода чата
    this.chatPanel.className = 'cs-chat-panel';
    this.chatPanel.setAttribute('aria-label', 'Чат');
    this.stopSceneEvents(this.chatPanel);

    const chatHeader = document.createElement('div');
    chatHeader.className = 'cs-chat-header';
    const chatTitleWrap = document.createElement('div');
    chatTitleWrap.className = 'cs-chat-title-wrap';
    const chatTitle = document.createElement('h2');
    chatTitle.className = 'cs-chat-title';
    chatTitle.textContent = 'Чат';
    this.chatCountEl.className = 'cs-chat-count';
    chatTitleWrap.append(chatTitle, this.chatCountEl);

    const headerActions = document.createElement('div');
    headerActions.className = 'cs-chat-header-actions';

    this.chatSettingsBtn.type = 'button';
    this.chatSettingsBtn.className = 'cs-icon-btn cs-chat-settings-btn';
    this.chatSettingsBtn.title = 'Размер превью в чате';
    this.chatSettingsBtn.setAttribute('aria-label', 'Настройки превью в чате');
    this.chatSettingsBtn.setAttribute('aria-expanded', 'false');
    this.chatSettingsBtn.appendChild(slidersIcon());
    this.chatSettingsBtn.onclick = () => this.setChatSettingsOpen(!this.chatSettingsOpen);

    const hideChatBtn = uiButton('Скрыть', () => this.setChatOpen(false), 'ghost', true);
    hideChatBtn.setAttribute('aria-label', 'Скрыть чат');
    headerActions.append(this.chatSettingsBtn, hideChatBtn);
    chatHeader.append(chatTitleWrap, headerActions);

    const chatBody = document.createElement('div');
    chatBody.className = 'cs-chat-body';

    this.chatMessagesEl.className = 'cs-chat-messages is-empty';
    this.chatMessagesEl.setAttribute('role', 'log');
    this.chatMessagesEl.setAttribute('aria-live', 'polite');
    this.chatMessagesEl.addEventListener('pointerdown', () => {
      if (this.chatSettingsOpen) this.setChatSettingsOpen(false);
    });
    this.chatMessagesEl.addEventListener('scroll', () => {
      const dist = this.chatMessagesEl.scrollHeight - this.chatMessagesEl.scrollTop - this.chatMessagesEl.clientHeight;
      this.stickToBottom = dist <= 40;
      if (this.stickToBottom) this.chatJumpBtn.style.display = 'none';
    });

    this.chatJumpBtn.type = 'button';
    this.chatJumpBtn.className = 'cs-chat-jump';
    this.chatJumpBtn.textContent = 'Новые сообщения ↓';
    this.chatJumpBtn.style.display = 'none';
    this.chatJumpBtn.onclick = () => {
      this.stickToBottom = true;
      this.chatJumpBtn.style.display = 'none';
      this.scrollChatToBottom();
    };

    // Настройка максимального размера превью картинок и YouTube в чате
    this.chatSettingsEl.className = 'cs-chat-settings';
    this.chatSettingsEl.style.display = 'none';
    const settingsHead = document.createElement('div');
    settingsHead.className = 'cs-chat-settings-head';
    const settingsTitle = document.createElement('span');
    settingsTitle.className = 'cs-chat-settings-title';
    settingsTitle.textContent = 'Макс. ширина превью';
    this.chatSettingsValEl.className = 'cs-chat-settings-val';
    settingsHead.append(settingsTitle, this.chatSettingsValEl);

    this.chatSettingsRange.type = 'range';
    this.chatSettingsRange.className = 'cs-range';
    this.chatSettingsRange.min = String(MIN_PREVIEW_MAX_PX);
    this.chatSettingsRange.max = String(MAX_PREVIEW_MAX_PX);
    this.chatSettingsRange.step = '10';
    this.chatSettingsRange.setAttribute('aria-label', 'Максимальная ширина превью в пикселях');
    this.chatSettingsRange.oninput = () => {
      this.setPreviewMaxPx(Number(this.chatSettingsRange.value));
    };

    const presetsRow = document.createElement('div');
    presetsRow.className = 'cs-preview-presets';
    for (const px of PREVIEW_PRESETS) {
      const pBtn = document.createElement('button');
      pBtn.type = 'button';
      pBtn.className = 'cs-preview-preset';
      pBtn.textContent = `${px} px`;
      pBtn.onclick = () => this.setPreviewMaxPx(px);
      this.previewPresetBtns.set(px, pBtn);
      presetsRow.appendChild(pBtn);
    }

    const settingsNote = document.createElement('p');
    settingsNote.className = 'cs-chat-settings-note';
    settingsNote.textContent = 'Ограничивает ширину и высоту картинок и карточек YouTube в чате.';

    this.chatSettingsEl.append(settingsHead, this.chatSettingsRange, presetsRow, settingsNote);

    // Всплывающая панель выбора смайликов и эмоутов
    this.emotePickerEl.className = 'cs-emote-picker';
    this.emotePickerEl.style.display = 'none';
    const pickerHead = document.createElement('div');
    pickerHead.className = 'cs-emote-picker-head';
    this.emoteSearchInput.type = 'text';
    this.emoteSearchInput.className = 'cs-input';
    this.emoteSearchInput.placeholder = 'Поиск смайлика…';
    this.emoteSearchInput.autocomplete = 'off';
    this.emoteSearchInput.oninput = () => {
      this.emoteSearchQuery = this.emoteSearchInput.value.trim().toLowerCase();
      this.renderEmotePickerBody();
    };
    const closePickerBtn = document.createElement('button');
    closePickerBtn.type = 'button';
    closePickerBtn.className = 'cs-icon-btn';
    closePickerBtn.textContent = '×';
    closePickerBtn.setAttribute('aria-label', 'Закрыть выбор смайликов');
    closePickerBtn.onclick = () => this.setEmotePickerOpen(false);
    pickerHead.append(this.emoteSearchInput, closePickerBtn);
    this.emotePickerBody.className = 'cs-emote-picker-body';
    this.emotePickerEl.append(pickerHead, this.emotePickerBody);

    // Выпадающий список подсказок при вводе @ или :
    this.suggestEl.className = 'cs-chat-suggest';
    this.suggestEl.style.display = 'none';
    this.suggestEl.setAttribute('role', 'listbox');

    chatBody.append(this.chatMessagesEl, this.chatJumpBtn, this.chatSettingsEl, this.emotePickerEl, this.suggestEl);

    this.chatFooter.className = 'cs-chat-footer';

    this.chatReplyBanner.className = 'cs-chat-replying';
    this.chatReplyBanner.style.display = 'none';
    const replyInfo = document.createElement('div');
    replyInfo.className = 'cs-chat-replying-info';
    this.chatReplyLabel.className = 'cs-chat-replying-label';
    this.chatReplyPreview.className = 'cs-chat-replying-text';
    replyInfo.append(this.chatReplyLabel, this.chatReplyPreview);
    const cancelReplyBtn = document.createElement('button');
    cancelReplyBtn.type = 'button';
    cancelReplyBtn.className = 'cs-icon-btn cs-chat-replying-close';
    cancelReplyBtn.textContent = '×';
    cancelReplyBtn.setAttribute('aria-label', 'Отменить ответ');
    cancelReplyBtn.onclick = () => this.clearReply();
    this.chatReplyBanner.append(replyInfo, cancelReplyBtn);

    this.chatRoot.className = 'cs-chat-form';
    this.chatInput.type = 'text';
    this.chatInput.maxLength = 500;
    this.chatInput.placeholder = 'Сообщение (@ ник, : смайл)…';
    this.chatInput.autocomplete = 'off';
    this.chatInput.className = 'cs-input';
    this.chatInput.addEventListener('input', () => this.syncAutocomplete());
    this.chatInput.addEventListener('click', () => this.syncAutocomplete());
    this.chatInput.addEventListener('keydown', (e) => this.handleChatInputKeyDown(e));
    this.chatInput.addEventListener('keyup', (e) => {
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Enter' && e.key !== 'Tab' && e.key !== 'Escape') {
        this.syncAutocomplete();
      }
    });
    this.chatInput.addEventListener('blur', () => {
      window.setTimeout(() => {
        if (document.activeElement !== this.chatInput) this.closeAutocomplete();
      }, 120);
    });

    this.emoteToggleBtn.type = 'button';
    this.emoteToggleBtn.className = 'cs-icon-btn cs-chat-emote-btn';
    this.emoteToggleBtn.title = 'Выбрать смайлик';
    this.emoteToggleBtn.setAttribute('aria-label', 'Выбрать смайлик');
    this.emoteToggleBtn.setAttribute('aria-expanded', 'false');
    this.emoteToggleBtn.appendChild(smileyIcon());
    this.emoteToggleBtn.onclick = () => this.setEmotePickerOpen(!this.emotePickerOpen);

    const sendBtn = uiButton('Отправить', () => undefined, 'primary');
    sendBtn.type = 'submit';
    this.chatRoot.append(this.chatInput, this.emoteToggleBtn, sendBtn);
    this.chatRoot.onsubmit = (e) => {
      e.preventDefault();
      const text = this.chatInput.value.trim();
      if (!text) return;
      this.closeAutocomplete();
      this.setEmotePickerOpen(false);
      const reply = this.replyingTo ?? undefined;
      this.h.onSendChat(text, reply);
      this.chatInput.value = '';
      this.clearReply();
    };

    this.chatSplitter.className = 'cs-chat-splitter';
    this.chatSplitter.setAttribute('role', 'separator');
    this.chatSplitter.setAttribute('aria-label', 'Изменить размер чата');
    this.chatSplitter.title = 'Потяните для изменения размера · Двойной клик — сброс';
    this.setupChatSplitter();

    this.chatPanel.append(chatHeader, chatBody, this.chatFooter, this.chatSplitter);
    document.body.appendChild(this.chatPanel);
    this.applySavedChatSize();
    this.applyPreviewMaxPx();

    // Кнопка открытия скрытого чата
    this.chatToggleBtn.type = 'button';
    this.chatToggleBtn.className = 'cs-chat-toggle';
    this.chatToggleBtn.setAttribute('aria-label', 'Показать чат');
    this.stopSceneEvents(this.chatToggleBtn);
    const chatToggleLabel = document.createElement('span');
    chatToggleLabel.textContent = 'Чат';
    this.chatUnreadEl.className = 'cs-chat-unread';
    this.chatUnreadEl.style.display = 'none';
    this.chatToggleBtn.append(chatIcon(), chatToggleLabel, this.chatUnreadEl);
    this.chatToggleBtn.onclick = () => this.setChatOpen(true);
    document.body.appendChild(this.chatToggleBtn);

    // Сдвиг нижней панели чата над экранной клавиатурой на вертикальных/мобильных экранах.
    const vv = window.visualViewport;
    if (vv) {
      const syncKeyboardOffset = (): void => {
        const portraitOrMobile = isPortraitChatLayout();
        const kb = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
        if (portraitOrMobile && kb > 24 && this.chatOpen) {
          this.chatPanel.style.bottom = `${Math.round(kb)}px`;
          this.chatPanel.style.maxHeight = `${Math.max(160, Math.round(vv.height - 64))}px`;
          if (this.stickToBottom) this.scrollChatToBottom();
        } else {
          this.chatPanel.style.bottom = '';
          this.chatPanel.style.maxHeight = '';
        }
      };
      vv.addEventListener('resize', syncKeyboardOffset);
      vv.addEventListener('scroll', syncKeyboardOffset);
    }

    window.addEventListener('resize', () => this.applySavedChatSize());
    document.addEventListener('fullscreenchange', () => this.renderHud());

    window.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      if (this.activeSuggest) {
        e.preventDefault();
        this.closeAutocomplete();
      } else if (this.chatSettingsOpen) {
        e.preventDefault();
        this.setChatSettingsOpen(false);
      } else if (this.emotePickerOpen) {
        e.preventDefault();
        this.setEmotePickerOpen(false);
      } else if (this.actionsMenu.isOpen) {
        e.preventDefault();
        this.actionsMenu.close();
      } else if (this.activeModal !== null) {
        e.preventDefault();
        this.closeModal();
      } else if (this.drawerOpen) {
        e.preventDefault();
        this.closeDrawer();
      } else if (this.replyingTo) {
        e.preventDefault();
        this.clearReply();
      }
    });

    this.syncChatVisibility();
    this.renderChatMessages();
    this.render();
  }

  private setPreviewMaxPx(px: number): void {
    this.previewMaxPx = clampPreviewMaxPx(px);
    writeStoredNumber(PREVIEW_MAX_STORAGE_KEY, this.previewMaxPx);
    this.applyPreviewMaxPx();
    if (this.stickToBottom) this.scrollChatToBottom();
  }

  private applyPreviewMaxPx(): void {
    document.documentElement.style.setProperty('--cs-preview-max', `${this.previewMaxPx}px`);
    this.chatSettingsValEl.textContent = `${this.previewMaxPx} px`;
    this.chatSettingsRange.value = String(this.previewMaxPx);
    for (const [px, btn] of this.previewPresetBtns) {
      btn.classList.toggle('is-active', px === this.previewMaxPx);
    }
  }

  private setChatSettingsOpen(open: boolean): void {
    this.chatSettingsOpen = open && this.chatOpen;
    this.chatSettingsBtn.classList.toggle('is-active', this.chatSettingsOpen);
    this.chatSettingsBtn.setAttribute('aria-expanded', String(this.chatSettingsOpen));
    this.chatSettingsEl.style.display = this.chatSettingsOpen ? 'flex' : 'none';
    if (this.chatSettingsOpen) {
      this.closeAutocomplete();
      this.setEmotePickerOpen(false);
    }
  }

  private applySavedChatSize(): void {
    const portrait = isPortraitChatLayout();
    this.chatSplitter.setAttribute('aria-orientation', portrait ? 'horizontal' : 'vertical');

    const savedW = readStoredNumber(CHAT_WIDTH_STORAGE_KEY);
    if (savedW !== null) {
      document.documentElement.style.setProperty('--cs-chat-w', `${clampChatWidth(savedW)}px`);
    } else {
      document.documentElement.style.removeProperty('--cs-chat-w');
    }

    const savedH = readStoredNumber(CHAT_HEIGHT_STORAGE_KEY);
    if (savedH !== null) {
      document.documentElement.style.setProperty('--cs-chat-h', `${clampChatHeight(savedH)}px`);
    } else {
      document.documentElement.style.removeProperty('--cs-chat-h');
    }
  }

  private setupChatSplitter(): void {
    let dragging = false;
    let portrait = false;
    let latestValue = 0;

    const finishDrag = (): void => {
      if (!dragging) return;
      dragging = false;
      this.chatSplitter.classList.remove('is-dragging');
      document.body.classList.remove('cs-chat-resizing');
      document.body.style.cursor = '';
      if (latestValue > 0) {
        writeStoredNumber(portrait ? CHAT_HEIGHT_STORAGE_KEY : CHAT_WIDTH_STORAGE_KEY, latestValue);
      }
      if (this.stickToBottom) this.scrollChatToBottom();
    };

    this.chatSplitter.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      dragging = true;
      portrait = isPortraitChatLayout();
      latestValue = 0;
      this.chatSplitter.classList.add('is-dragging');
      document.body.classList.add('cs-chat-resizing');
      document.body.style.cursor = portrait ? 'row-resize' : 'col-resize';
      try {
        this.chatSplitter.setPointerCapture(e.pointerId);
      } catch {
        /* ignore pointer capture errors */
      }
    });

    this.chatSplitter.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      e.preventDefault();
      if (portrait) {
        latestValue = clampChatHeight(window.innerHeight - e.clientY);
        document.documentElement.style.setProperty('--cs-chat-h', `${latestValue}px`);
      } else {
        latestValue = clampChatWidth(e.clientX);
        document.documentElement.style.setProperty('--cs-chat-w', `${latestValue}px`);
      }
      if (this.stickToBottom) this.scrollChatToBottom();
    });

    this.chatSplitter.addEventListener('pointerup', finishDrag);
    this.chatSplitter.addEventListener('pointercancel', finishDrag);

    this.chatSplitter.addEventListener('dblclick', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const isPort = isPortraitChatLayout();
      writeStoredNumber(isPort ? CHAT_HEIGHT_STORAGE_KEY : CHAT_WIDTH_STORAGE_KEY, null);
      document.documentElement.style.removeProperty(isPort ? '--cs-chat-h' : '--cs-chat-w');
      if (this.stickToBottom) this.scrollChatToBottom();
    });
  }

  private stopSceneEvents(el: HTMLElement): void {
    el.addEventListener('pointerdown', (e) => e.stopPropagation());
    el.addEventListener('pointerup', (e) => e.stopPropagation());
    el.addEventListener('click', (e) => e.stopPropagation());
    el.addEventListener('wheel', (e) => e.stopPropagation(), { passive: true });
    el.addEventListener('touchstart', (e) => e.stopPropagation(), { passive: true });
    el.addEventListener('touchmove', (e) => e.stopPropagation(), { passive: true });
  }

  setLocation(locId: string, snowballsEnabled?: boolean): void {
    this.actionsMenu.setLocation(locId, snowballsEnabled);
  }

  setMe(me: MeMessage | null): void {
    const prevKey = this.me ? `${this.me.userId}:${this.me.login}:${this.me.name}:${this.me.canChat}` : '';
    const nextKey = me ? `${me.userId}:${me.login}:${me.name}:${me.canChat}` : '';
    this.me = me;
    if (!me?.canChat) {
      this.clearReply();
    }
    this.actionsMenu.onAuthenticatedChange(Boolean(me));
    if (!me) {
      this.chatInput.value = '';
      this.unreadMention = false;
      this.syncUnreadBadge();
      if (this.activeModal === 'skins' || this.activeModal === 'admin') {
        this.activeModal = null;
      }
    } else if (this.activeModal === 'login') {
      this.activeModal = null;
    }
    if (prevKey !== nextKey) {
      this.renderChatMessages();
    }
    this.render();
  }

  setAdminState(st: AdminStateMessage | null): void {
    this.adminState = st;
    if (!st && this.activeModal === 'admin') this.activeModal = null;
    this.render();
  }

  refreshSkinViews(): void {
    if (this.activeModal === 'skins' || this.activeModal === 'admin' || this.activeModal === 'character') {
      this.renderModal();
    }
  }

  setBlacklist(entries: readonly BlacklistEntry[]): void {
    this.blacklist = entries;
    this.renderChatMessages();
    this.render();
  }

  setEmoteCatalog(items: readonly EmoteCatalogItem[]): void {
    this.serverEmotes = [...items];
    if (this.emotePickerOpen) this.renderEmotePickerBody();
    if (this.activeSuggest?.mode === 'emote') this.syncAutocomplete();
  }

  setBadgeCatalog(items: readonly BadgeCatalogEntry[]): void {
    this.badgeCatalog.clear();
    for (const item of items) {
      this.badgeCatalog.set(badgeKey(item.id, item.version), item);
    }
    this.renderChatMessages();
    if (this.activeModal === 'character') this.renderModal();
    if (this.activeSuggest?.mode === 'mention') this.renderAutocomplete();
  }

  private buildChatBadgesEl(badges?: readonly ChatBadge[], role?: ChatRole, className = 'cs-chat-badges'): HTMLElement | null {
    const list = resolveDisplayBadges(badges, role);
    if (list.length === 0) return null;
    const wrap = document.createElement('span');
    wrap.className = className;
    for (const b of list) {
      wrap.appendChild(createBadgeElement(b, this.badgeCatalog));
    }
    return wrap;
  }

  private learnEmotesFromMessage(item: ChatHistoryItem): void {
    if (!item.emotes || item.emotes.length === 0) return;
    const cps = Array.from(item.text);
    for (const e of item.emotes) {
      if (e.s < 0 || e.l <= 0 || e.s + e.l > cps.length || !isAllowedEmoteUrl(e.u)) continue;
      const code = cps.slice(e.s, e.s + e.l).join('');
      if (!code || /\s/.test(code)) continue;
      if (!this.seenEmotes.has(code)) {
        this.seenEmotes.set(code, { name: code, url: e.u });
      }
    }
  }

  private allAvailableEmotes(): EmoteCatalogItem[] {
    const map = new Map<string, EmoteCatalogItem>();
    for (const e of this.serverEmotes) map.set(e.name, e);
    for (const [name, e] of this.seenEmotes) {
      if (!map.has(name)) map.set(name, e);
    }
    return [...map.values()];
  }

  setChatHistory(items: readonly ChatHistoryItem[]): void {
    this.chatMessages = items.slice(-MAX_CLIENT_CHAT);
    for (const item of this.chatMessages) this.learnEmotesFromMessage(item);
    this.unreadCount = 0;
    this.unreadMention = false;
    this.stickToBottom = true;
    this.chatJumpBtn.style.display = 'none';
    this.syncUnreadBadge();
    this.renderChatMessages();
    if (this.emotePickerOpen) this.renderEmotePickerBody();
  }

  addChatMessage(item: ChatHistoryItem): void {
    if (this.chatMessages.some((m) => m.id === item.id || (item.twitchId && m.twitchId === item.twitchId))) return;
    this.learnEmotesFromMessage(item);
    this.chatMessages.push(item);
    while (this.chatMessages.length > MAX_CLIENT_CHAT) this.chatMessages.shift();
    if (!this.isChatItemVisible(item)) return;

    if (!this.chatOpen) {
      this.unreadCount = Math.min(99, this.unreadCount + 1);
      if (isUserMentionedInMessage(item, this.me)) this.unreadMention = true;
      this.syncUnreadBadge();
    }

    const empty = this.chatMessagesEl.querySelector('.cs-chat-empty');
    if (empty) empty.remove();
    this.chatMessagesEl.classList.remove('is-empty');

    this.chatMessagesEl.appendChild(this.buildChatRow(item));
    while (this.chatMessagesEl.childElementCount > MAX_CLIENT_CHAT) {
      this.chatMessagesEl.firstElementChild?.remove();
    }
    this.syncChatCount();

    if (this.stickToBottom) {
      this.scrollChatToBottom();
    } else if (this.chatOpen) {
      this.chatJumpBtn.style.display = 'block';
    }
    if (this.emotePickerOpen) this.renderEmotePickerBody();
  }

  setSceneUsers(users: readonly SceneUserInfo[]): void {
    this.sceneUsers = users;
    if (this.pickedChar) {
      const fresh = users.find((u) => u.id === this.pickedChar!.id);
      if (fresh) {
        this.pickedChar = {
          ...fresh,
          role: fresh.role ?? this.pickedChar.role,
          badges: fresh.badges && fresh.badges.length > 0 ? fresh.badges : this.pickedChar.badges,
        };
      }
    }
    if (this.activeSuggest?.mode === 'mention') this.syncAutocomplete();
    // Перерисовываем только список подсказок ЧС, чтобы не сбивать фокус ввода.
    if (this.activeModal === 'blacklist') {
      syncSceneUsersDatalist(this.sceneUsers, this.blacklist, this.me);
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

  setNote(text: string): void {
    if (this.noteTimer !== null) {
      window.clearTimeout(this.noteTimer);
      this.noteTimer = null;
    }
    if (text) {
      this.toast.textContent = text;
      this.toast.style.display = 'block';
      this.noteTimer = window.setTimeout(() => {
        this.toast.style.display = 'none';
        this.noteTimer = null;
      }, 4500);
    } else {
      this.toast.style.display = 'none';
    }
  }

  onFeedbackResult(ok: boolean, message: string): void {
    this.setNote(message);
    if (ok) {
      this.feedbackText = '';
      if (this.activeModal === 'feedback') this.closeModal();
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
    this.lightboxUrl = null;
    this.renderModal();
  }

  private openImageModal(url: string): void {
    this.drawerOpen = false;
    this.lightboxUrl = url;
    this.activeModal = 'image';
    this.renderDrawer();
    this.renderModal();
  }

  private openModal(kind: Exclude<ModalKind, null | 'image'>): void {
    this.drawerOpen = false;
    this.lightboxUrl = null;
    this.activeModal = this.activeModal === kind ? null : kind;
    this.renderDrawer();
    this.renderModal();
  }

  private setChatOpen(open: boolean): void {
    this.chatOpen = open;
    saveChatOpen(open);
    if (open) {
      this.unreadCount = 0;
      this.unreadMention = false;
      this.stickToBottom = true;
      this.chatJumpBtn.style.display = 'none';
      this.syncUnreadBadge();
    } else {
      this.closeAutocomplete();
      this.setEmotePickerOpen(false);
      this.setChatSettingsOpen(false);
      this.chatPanel.style.bottom = '';
      this.chatPanel.style.maxHeight = '';
    }
    this.syncChatVisibility();
    if (open) this.scrollChatToBottom();
  }

  private syncChatVisibility(): void {
    document.body.classList.toggle('cs-chat-open', this.chatOpen);
    this.chatPanel.classList.toggle('is-collapsed', !this.chatOpen);
    this.chatPanel.setAttribute('aria-hidden', String(!this.chatOpen));
    this.chatToggleBtn.classList.toggle('is-hidden', this.chatOpen);
    this.chatToggleBtn.setAttribute('aria-expanded', String(this.chatOpen));
  }

  private syncUnreadBadge(): void {
    if (this.unreadCount > 0 && !this.chatOpen) {
      this.chatUnreadEl.textContent = this.unreadCount >= 99 ? '99+' : String(this.unreadCount);
      this.chatUnreadEl.classList.toggle('is-mentioned', this.unreadMention);
      this.chatUnreadEl.style.display = 'inline-block';
    } else {
      this.chatUnreadEl.classList.remove('is-mentioned');
      this.chatUnreadEl.style.display = 'none';
    }
  }

  private isChatItemVisible(item: ChatHistoryItem): boolean {
    return !this.blacklist.some((entry) => matchesBlacklist(entry, { id: item.userId, name: item.name }));
  }

  private syncChatCount(): void {
    const visible = this.chatMessages.reduce((acc, m) => (this.isChatItemVisible(m) ? acc + 1 : acc), 0);
    this.chatCountEl.textContent = visible > 0 ? String(visible) : '';
  }

  private scrollChatToBottom(): void {
    window.requestAnimationFrame(() => {
      this.chatMessagesEl.scrollTop = this.chatMessagesEl.scrollHeight;
    });
  }

  private appendTextWithLinks(target: HTMLElement, text: string): void {
    for (const seg of extractLinksFromText(text)) {
      if (seg.kind === 'text') {
        for (const m of splitMentionsInText(seg.text, this.me)) {
          if (m.kind === 'mention' && m.isSelf) {
            const span = document.createElement('span');
            span.className = 'cs-chat-mention-self';
            span.textContent = m.text;
            target.appendChild(span);
          } else {
            target.appendChild(document.createTextNode(m.text));
          }
        }
      } else {
        const a = document.createElement('a');
        a.className = 'cs-chat-link';
        a.href = seg.url;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        a.textContent = seg.display;
        target.appendChild(a);
      }
    }
  }

  private startReply(item: ChatHistoryItem): void {
    if (!this.me?.canChat) return;
    this.replyingTo = {
      id: item.id,
      ...(item.twitchId ? { twitchId: item.twitchId } : {}),
      name: item.name,
      text: item.text.slice(0, 180),
    };
    this.syncReplyBanner();
    this.setChatOpen(true);
    this.chatInput.focus();
  }

  private clearReply(): void {
    if (!this.replyingTo) return;
    this.replyingTo = null;
    this.syncReplyBanner();
  }

  private syncReplyBanner(): void {
    if (!this.replyingTo || !this.me?.canChat) {
      this.chatReplyBanner.style.display = 'none';
      return;
    }
    this.chatReplyLabel.textContent = `Ответ @${this.replyingTo.name}`;
    this.chatReplyPreview.textContent = this.replyingTo.text ?? '';
    this.chatReplyPreview.style.display = this.replyingTo.text ? 'block' : 'none';
    this.chatReplyBanner.style.display = 'flex';
  }

  private jumpToMessage(replyId?: string): void {
    if (!replyId) return;
    let target: HTMLElement | null = null;
    for (const child of Array.from(this.chatMessagesEl.children)) {
      if (!(child instanceof HTMLElement)) continue;
      if (child.dataset.twitchId === replyId || child.dataset.msgId === replyId) {
        target = child;
        break;
      }
    }
    if (!target) return;
    target.scrollIntoView({ block: 'center', behavior: 'smooth' });
    target.classList.remove('is-reply-target');
    void target.offsetWidth;
    target.classList.add('is-reply-target');
    window.setTimeout(() => target?.classList.remove('is-reply-target'), 1500);
  }

  private buildChatRow(item: ChatHistoryItem): HTMLElement {
    const row = document.createElement('div');
    const mentioned = isUserMentionedInMessage(item, this.me);
    row.className = mentioned ? 'cs-chat-msg is-mentioned' : 'cs-chat-msg';
    row.dataset.msgId = item.id;
    if (item.twitchId) row.dataset.twitchId = item.twitchId;

    if (item.reply) {
      const qBtn = document.createElement('button');
      qBtn.type = 'button';
      qBtn.className = 'cs-chat-reply';
      qBtn.title = 'Перейти к исходному сообщению';
      const qArrow = document.createElement('span');
      qArrow.textContent = '↩';
      const qAuthor = document.createElement('span');
      qAuthor.className = 'cs-chat-reply-author';
      qAuthor.textContent = `@${item.reply.name}`;
      qBtn.append(qArrow, qAuthor);
      if (item.reply.text) {
        const qText = document.createElement('span');
        qText.className = 'cs-chat-reply-text';
        qText.textContent = item.reply.text;
        qBtn.appendChild(qText);
      }
      qBtn.onclick = () => this.jumpToMessage(item.reply?.id);
      row.appendChild(qBtn);
    }

    const time = formatChatTime(item.ts);
    if (time) {
      const timeEl = document.createElement('span');
      timeEl.className = 'cs-chat-time';
      timeEl.textContent = time;
      row.appendChild(timeEl);
    }

    const badgesEl = this.buildChatBadgesEl(item.badges, item.role);
    if (badgesEl) row.appendChild(badgesEl);

    const authorBtn = document.createElement('button');
    authorBtn.type = 'button';
    authorBtn.className = 'cs-chat-author';
    authorBtn.textContent = item.name;
    authorBtn.style.color = ensureReadableColor(item.color, '#f3f4f6');
    authorBtn.onclick = () => {
      const live = this.sceneUsers.find((u) => u.id === item.userId);
      const info: SceneUserInfo = live
        ? {
            ...live,
            role: live.role ?? item.role,
            badges: live.badges && live.badges.length > 0 ? live.badges : item.badges,
          }
        : { id: item.userId, name: item.name, color: item.color, role: item.role, badges: item.badges };
      this.pickCharacter(info);
    };
    row.appendChild(authorBtn);

    const colon = document.createElement('span');
    colon.className = 'cs-chat-colon';
    colon.textContent = ':';
    row.appendChild(colon);

    const textWrap = document.createElement('span');
    textWrap.className = 'cs-chat-text';

    const cps = Array.from(item.text);
    const emotes = (item.emotes ?? [])
      .filter((e) => e.s >= 0 && e.l > 0 && e.s + e.l <= cps.length && isAllowedEmoteUrl(e.u))
      .sort((a, b) => a.s - b.s);

    let cursor = 0;
    for (const e of emotes) {
      if (e.s < cursor) continue;
      if (e.s > cursor) {
        this.appendTextWithLinks(textWrap, cps.slice(cursor, e.s).join(''));
      }
      const code = cps.slice(e.s, e.s + e.l).join('');
      const img = document.createElement('img');
      img.className = 'cs-chat-emote';
      img.alt = code;
      img.title = code;
      img.loading = 'lazy';
      img.decoding = 'async';
      img.referrerPolicy = 'no-referrer';
      attachEmoteImg(img, e.u);
      textWrap.appendChild(img);
      cursor = e.s + e.l;
    }
    if (cursor < cps.length) {
      this.appendTextWithLinks(textWrap, cps.slice(cursor).join(''));
    }

    row.appendChild(textWrap);

    const actionsEl = document.createElement('span');
    actionsEl.className = 'cs-chat-msg-actions';

    if (this.me?.canChat) {
      const replyBtn = document.createElement('button');
      replyBtn.type = 'button';
      replyBtn.className = 'cs-chat-msg-btn cs-chat-reply-btn';
      replyBtn.title = `Ответить ${item.name}`;
      replyBtn.setAttribute('aria-label', `Ответить на сообщение ${item.name}`);
      replyBtn.textContent = '↩';
      replyBtn.onclick = () => this.startReply(item);
      actionsEl.appendChild(replyBtn);
    }

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'cs-chat-msg-btn cs-chat-copy-btn';
    const copyTitle = 'Копировать сообщение';
    const copyAria = `Копировать сообщение ${item.name}`;
    copyBtn.title = copyTitle;
    copyBtn.setAttribute('aria-label', copyAria);
    copyBtn.appendChild(copyIcon());
    let copiedTimer: number | null = null;
    copyBtn.onclick = (e) => {
      e.stopPropagation();
      void copyTextToClipboard(item.text).then((ok) => {
        if (!ok || !copyBtn.isConnected) return;
        if (copiedTimer !== null) window.clearTimeout(copiedTimer);
        copyBtn.replaceChildren(checkIcon());
        copyBtn.classList.add('is-copied');
        copyBtn.title = 'Скопировано';
        copyBtn.setAttribute('aria-label', 'Скопировано');
        copiedTimer = window.setTimeout(() => {
          copiedTimer = null;
          if (!copyBtn.isConnected) return;
          copyBtn.replaceChildren(copyIcon());
          copyBtn.classList.remove('is-copied');
          copyBtn.title = copyTitle;
          copyBtn.setAttribute('aria-label', copyAria);
        }, 1500);
      });
    };
    actionsEl.appendChild(copyBtn);
    row.appendChild(actionsEl);

    const previews = collectMessagePreviews(item.text, item.emotes, 2);
    if (previews.length > 0) {
      const previewsEl = document.createElement('div');
      previewsEl.className = 'cs-chat-previews';
      let pendingProbes = 0;
      const cleanupIfEmpty = (): void => {
        if (pendingProbes === 0 && previewsEl.childElementCount === 0) {
          previewsEl.remove();
        }
      };
      for (const p of previews) {
        if (p.kind === 'image') {
          previewsEl.appendChild(this.media.buildImagePreview(p.url, previewsEl));
        } else if (p.kind === 'youtube') {
          previewsEl.appendChild(this.media.buildYouTubePreview(p.video));
        } else if (p.kind === 'tweet') {
          previewsEl.appendChild(this.media.buildTweetPreview(p.tweet));
        } else if (p.kind === 'telegram') {
          previewsEl.appendChild(this.media.buildTelegramPreview(p.post));
        } else {
          pendingProbes++;
          const slot = document.createElement('span');
          slot.style.display = 'none';
          previewsEl.appendChild(slot);
          void this.media.probeImageUrl(p.url).then((res) => {
            pendingProbes--;
            if (!previewsEl.isConnected) return;
            if (res.isImage && res.url) {
              slot.replaceWith(this.media.buildImagePreview(res.url, previewsEl));
              if (this.stickToBottom) this.scrollChatToBottom();
            } else {
              slot.remove();
              cleanupIfEmpty();
            }
          });
        }
      }
      if (previewsEl.childElementCount > 0) {
        row.appendChild(previewsEl);
      }
    }

    return row;
  }

  private renderChatMessages(): void {
    const visible = this.chatMessages.filter((m) => this.isChatItemVisible(m));
    this.chatMessagesEl.replaceChildren();
    this.chatMessagesEl.classList.toggle('is-empty', visible.length === 0);
    if (visible.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'cs-chat-empty';
      empty.textContent = 'Сообщений пока нет — новые сообщения чата появятся здесь.';
      this.chatMessagesEl.appendChild(empty);
    } else {
      const frag = document.createDocumentFragment();
      for (const item of visible) frag.appendChild(this.buildChatRow(item));
      this.chatMessagesEl.appendChild(frag);
    }
    this.syncChatCount();
    if (this.stickToBottom) this.scrollChatToBottom();
  }

  private setEmotePickerOpen(open: boolean): void {
    this.emotePickerOpen = open && Boolean(this.me?.canChat);
    this.emoteToggleBtn.classList.toggle('is-active', this.emotePickerOpen);
    this.emoteToggleBtn.setAttribute('aria-expanded', String(this.emotePickerOpen));
    this.emotePickerEl.style.display = this.emotePickerOpen ? 'flex' : 'none';
    if (this.emotePickerOpen) {
      this.closeAutocomplete();
      this.setChatSettingsOpen(false);
      this.renderEmotePickerBody();
    } else {
      this.emoteSearchQuery = '';
      this.emoteSearchInput.value = '';
    }
  }

  private renderEmotePickerBody(): void {
    this.emotePickerBody.replaceChildren();
    const q = this.emoteSearchQuery;
    const emotes = this.allAvailableEmotes()
      .filter((e) => !q || e.name.toLowerCase().includes(q))
      .slice(0, 120);
    const emojis = BUILTIN_EMOJIS.filter(
      (e) => !q || e.label.includes(q) || e.keywords.toLowerCase().includes(q) || e.char.includes(q),
    );

    if (emotes.length > 0) {
      const sec = document.createElement('div');
      const title = document.createElement('div');
      title.className = 'cs-emote-sec-title';
      title.textContent = `Эмоуты (${emotes.length})`;
      const grid = document.createElement('div');
      grid.className = 'cs-emote-grid';
      for (const e of emotes) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'cs-emote-tile';
        btn.title = e.name;
        btn.setAttribute('aria-label', e.name);
        const img = document.createElement('img');
        img.alt = e.name;
        img.loading = 'lazy';
        img.decoding = 'async';
        img.referrerPolicy = 'no-referrer';
        attachEmoteImg(img, e.url);
        btn.appendChild(img);
        btn.onmousedown = (ev) => ev.preventDefault();
        btn.onclick = () => this.insertTokenAtCaret(e.name);
        grid.appendChild(btn);
      }
      sec.append(title, grid);
      this.emotePickerBody.appendChild(sec);
    }

    if (emojis.length > 0) {
      const sec = document.createElement('div');
      const title = document.createElement('div');
      title.className = 'cs-emote-sec-title';
      title.textContent = 'Смайлы';
      const grid = document.createElement('div');
      grid.className = 'cs-emote-grid';
      for (const e of emojis) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'cs-emote-tile';
        btn.textContent = e.char;
        btn.title = e.label;
        btn.setAttribute('aria-label', e.label);
        btn.onmousedown = (ev) => ev.preventDefault();
        btn.onclick = () => this.insertTokenAtCaret(e.char);
        grid.appendChild(btn);
      }
      sec.append(title, grid);
      this.emotePickerBody.appendChild(sec);
    }

    if (emotes.length === 0 && emojis.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'cs-chat-empty';
      empty.textContent = 'Ничего не найдено';
      this.emotePickerBody.appendChild(empty);
    }
  }

  private insertTokenAtCaret(token: string): void {
    const val = this.chatInput.value;
    const start = this.chatInput.selectionStart ?? val.length;
    const end = this.chatInput.selectionEnd ?? start;
    const before = val.slice(0, start);
    const after = val.slice(end);
    const needLead = before.length > 0 && !/\s$/.test(before);
    const needTrail = after.length === 0 || !/^\s/.test(after);
    const insert = `${needLead ? ' ' : ''}${token}${needTrail ? ' ' : ''}`;
    const next = `${before}${insert}${after}`.slice(0, 500);
    const caret = Math.min(next.length, before.length + insert.length);
    this.chatInput.value = next;
    if (document.activeElement === this.chatInput || window.matchMedia('(pointer: fine)').matches) {
      this.chatInput.focus();
    }
    this.chatInput.setSelectionRange(caret, caret);
  }

  private detectSuggestQuery(): ActiveSuggestQuery | null {
    if (!this.me?.canChat) return null;
    const val = this.chatInput.value;
    const caret = this.chatInput.selectionStart ?? val.length;
    if ((this.chatInput.selectionEnd ?? caret) !== caret) return null;
    const before = val.slice(0, caret);

    const mention = /(?:^|\s)@([^\s@:]{0,25})$/.exec(before);
    if (mention) {
      const q = mention[1] ?? '';
      return { mode: 'mention', query: q.toLowerCase(), start: caret - q.length - 1, end: caret };
    }

    const emote = /(?:^|\s):([^\s@:]{0,30})$/.exec(before);
    if (emote) {
      const q = emote[1] ?? '';
      if (q.length > 0 && /^[-()DPO3/|\\*]+$/.test(q)) return null;
      return { mode: 'emote', query: q.toLowerCase(), start: caret - q.length - 1, end: caret };
    }
    return null;
  }

  private gatherMentionCandidates(query: string): SuggestEntry[] {
    const byId = new Map<string, Extract<SuggestEntry, { kind: 'mention' }>>();

    for (const u of this.sceneUsers) {
      if (this.me && u.id === this.me.userId) continue;
      if (this.blacklist.some(entry => matchesBlacklist(entry, u))) continue;
      byId.set(u.id, { kind: 'mention', userId: u.id, name: u.name, color: u.color, role: u.role, badges: u.badges, online: true });
    }
    for (let i = this.chatMessages.length - 1; i >= 0; i--) {
      const m = this.chatMessages[i]!;
      if (this.me && m.userId === this.me.userId) continue;
      if (!this.isChatItemVisible(m)) continue;
      const existing = byId.get(m.userId);
      if (!existing) {
        byId.set(m.userId, { kind: 'mention', userId: m.userId, name: m.name, color: m.color, role: m.role, badges: m.badges, online: false });
      } else {
        if ((!existing.badges || existing.badges.length === 0) && m.badges && m.badges.length > 0) {
          existing.badges = m.badges;
        }
        if (!existing.role && m.role) existing.role = m.role;
      }
    }

    const list = [...byId.values()].filter((u) => !query || u.name.toLowerCase().includes(query));
    list.sort((a, b) => {
      if (query) {
        const ap = a.name.toLowerCase().startsWith(query) ? 0 : 1;
        const bp = b.name.toLowerCase().startsWith(query) ? 0 : 1;
        if (ap !== bp) return ap - bp;
      }
      if (a.online !== b.online) return a.online ? -1 : 1;
      return a.name.localeCompare(b.name, 'ru', { sensitivity: 'base' });
    });
    return list.slice(0, 20);
  }

  private gatherEmoteCandidates(query: string): SuggestEntry[] {
    const emotes = this.allAvailableEmotes()
      .filter((e) => !query || e.name.toLowerCase().includes(query))
      .sort((a, b) => {
        if (query) {
          const ap = a.name.toLowerCase().startsWith(query) ? 0 : 1;
          const bp = b.name.toLowerCase().startsWith(query) ? 0 : 1;
          if (ap !== bp) return ap - bp;
        }
        return a.name.localeCompare(b.name);
      })
      .slice(0, 18)
      .map((e): SuggestEntry => ({ kind: 'emote', name: e.name, url: e.url, source: e.source }));

    const emojis = BUILTIN_EMOJIS.filter(
      (e) => !query || e.label.includes(query) || e.keywords.toLowerCase().includes(query) || e.char.includes(query),
    )
      .slice(0, query ? 10 : 12)
      .map((e): SuggestEntry => ({ kind: 'emoji', char: e.char, label: e.label }));

    return [...emotes, ...emojis].slice(0, 24);
  }

  private syncAutocomplete(): void {
    const q = this.detectSuggestQuery();
    if (!q) {
      this.closeAutocomplete();
      return;
    }
    const items = q.mode === 'mention' ? this.gatherMentionCandidates(q.query) : this.gatherEmoteCandidates(q.query);
    if (items.length === 0) {
      this.closeAutocomplete();
      return;
    }
    if (this.emotePickerOpen) this.setEmotePickerOpen(false);
    this.activeSuggest = q;
    this.suggestItems = items;
    if (this.suggestIndex >= items.length) this.suggestIndex = 0;
    this.renderAutocomplete();
  }

  private closeAutocomplete(): void {
    this.activeSuggest = null;
    this.suggestItems = [];
    this.suggestIndex = 0;
    this.suggestEl.style.display = 'none';
    this.suggestEl.replaceChildren();
  }

  private renderAutocomplete(): void {
    if (!this.activeSuggest || this.suggestItems.length === 0) {
      this.suggestEl.style.display = 'none';
      return;
    }
    this.suggestEl.replaceChildren();
    this.suggestItems.forEach((item, idx) => {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = idx === this.suggestIndex ? 'cs-suggest-item is-active' : 'cs-suggest-item';
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', String(idx === this.suggestIndex));

      const main = document.createElement('span');
      main.className = 'cs-suggest-main';

      const meta = document.createElement('span');
      meta.className = 'cs-suggest-meta';

      if (item.kind === 'mention') {
        const badgesEl = this.buildChatBadgesEl(item.badges, item.role, 'cs-suggest-badges');
        if (badgesEl) main.appendChild(badgesEl);
        const lbl = document.createElement('span');
        lbl.className = 'cs-suggest-label';
        lbl.textContent = `@${item.name}`;
        lbl.style.color = ensureReadableColor(item.color, '#f3f4f6');
        main.appendChild(lbl);
        meta.textContent = item.online ? 'на сцене' : 'в чате';
      } else if (item.kind === 'emote') {
        const img = document.createElement('img');
        img.className = 'cs-suggest-img';
        img.alt = item.name;
        img.loading = 'lazy';
        img.referrerPolicy = 'no-referrer';
        attachEmoteImg(img, item.url);
        const lbl = document.createElement('span');
        lbl.className = 'cs-suggest-label';
        lbl.textContent = item.name;
        main.append(img, lbl);
        meta.textContent = item.source ? item.source.toUpperCase() : 'Эмоут';
      } else {
        const em = document.createElement('span');
        em.className = 'cs-suggest-emoji';
        em.textContent = item.char;
        const lbl = document.createElement('span');
        lbl.className = 'cs-suggest-label';
        lbl.textContent = `:${item.label}`;
        main.append(em, lbl);
        meta.textContent = 'Смайл';
      }

      row.append(main, meta);
      row.onmousedown = (e) => e.preventDefault();
      row.onclick = () => this.applyAutocomplete(item);
      this.suggestEl.appendChild(row);
    });
    this.suggestEl.style.display = 'flex';
    const activeEl = this.suggestEl.children[this.suggestIndex] as HTMLElement | undefined;
    activeEl?.scrollIntoView({ block: 'nearest' });
  }

  private applyAutocomplete(item: SuggestEntry): void {
    const q = this.activeSuggest;
    if (!q) return;
    const token = item.kind === 'mention' ? `@${item.name}` : item.kind === 'emote' ? item.name : item.char;
    const val = this.chatInput.value;
    const before = val.slice(0, q.start);
    const after = val.slice(q.end);
    const needTrail = after.length === 0 || !/^\s/.test(after);
    const inserted = `${token}${needTrail ? ' ' : ''}`;
    const next = `${before}${inserted}${after}`.slice(0, 500);
    const caret = Math.min(next.length, before.length + inserted.length);
    this.chatInput.value = next;
    this.closeAutocomplete();
    this.chatInput.focus();
    this.chatInput.setSelectionRange(caret, caret);
  }

  private handleChatInputKeyDown(e: KeyboardEvent): void {
    if (!this.activeSuggest || this.suggestItems.length === 0) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      this.suggestIndex = (this.suggestIndex + 1) % this.suggestItems.length;
      this.renderAutocomplete();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      this.suggestIndex = (this.suggestIndex - 1 + this.suggestItems.length) % this.suggestItems.length;
      this.renderAutocomplete();
    } else if (e.key === 'Tab' || e.key === 'Enter') {
      e.preventDefault();
      const picked = this.suggestItems[this.suggestIndex];
      if (picked) this.applyAutocomplete(picked);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      this.closeAutocomplete();
    }
  }

  private renderChatBar(): void {
    this.chatFooter.replaceChildren();
    if (this.me?.canChat) {
      this.syncReplyBanner();
      this.chatFooter.append(this.chatReplyBanner, this.chatRoot);
      return;
    }

    this.closeAutocomplete();
    this.setEmotePickerOpen(false);
    this.clearReply();
    const prompt = document.createElement('div');
    prompt.className = 'cs-chat-auth-prompt';

    const note = document.createElement('span');
    note.className = 'cs-chat-auth-note';
    if (this.me) {
      note.textContent = 'Отправка в чат отключена';
      const enableBtn = uiButton('Включить', () => this.h.onLogin(true), 'primary', true);
      prompt.append(note, enableBtn);
    } else {
      note.textContent = 'Войдите, чтобы писать в чат';
      const loginBtn = uiButton('Войти', () => this.openModal('login'), 'primary', true);
      prompt.append(note, loginBtn);
    }
    this.chatFooter.appendChild(prompt);
  }

  /** Запускает отображение перезарядки / лепки снежка на панели управления. */
  triggerSnowballCooldown(durationMs: number): void {
    this.actionsMenu.triggerSnowballCooldown(durationMs);
  }

  /** Запускает отображение перезарядки удара мечом на панели управления. */
  triggerSwordCooldown(durationMs: number): void {
    this.actionsMenu.triggerSwordCooldown(durationMs);
  }

  setSelfRole(role: ChatRole | null): void {
    this.actionsMenu.setSelfRole(role);
  }

  setSelfSled(active: boolean): void {
    this.actionsMenu.setSled(active);
  }

  setSelfBeer(held: boolean, busy: boolean): void {
    this.actionsMenu.setBeer(held, busy);
  }

  setSelfAnim(anim: ManualAnimName | null): void {
    this.actionsMenu.setSelfAnim(anim);
  }

  setSelfKo(ko: boolean): void {
    this.actionsMenu.setSelfKo(ko);
  }

  private render(): void {
    this.actionsMenu.render();
    this.renderHud();
    this.renderDrawer();
    this.renderModal();
    this.renderChatBar();
  }

  private toggleFullscreen(): void {
    const doc = document as Document & { webkitFullscreenElement?: Element | null; webkitExitFullscreen?: () => Promise<void> | void };
    const root = document.documentElement as HTMLElement & { webkitRequestFullscreen?: () => Promise<void> | void };
    const active = Boolean(doc.fullscreenElement || doc.webkitFullscreenElement);
    if (active) {
      const p = doc.exitFullscreen ? doc.exitFullscreen() : doc.webkitExitFullscreen?.();
      void Promise.resolve(p).catch(() => this.setNote('Не удалось выйти из полноэкранного режима'));
    } else {
      const fn = root.requestFullscreen ?? root.webkitRequestFullscreen;
      if (!fn) {
        this.setNote('Полноэкранный режим не поддерживается этим браузером');
        return;
      }
      void Promise.resolve(fn.call(root)).catch(() => {
        this.setNote('Браузер или встроенное окно запретили полноэкранный режим');
      });
    }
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

    const isFs = Boolean(
      document.fullscreenElement || (document as Document & { webkitFullscreenElement?: Element | null }).webkitFullscreenElement,
    );
    const fsBtn = document.createElement('button');
    fsBtn.type = 'button';
    fsBtn.className = isFs ? 'cs-icon-btn cs-hud-fs-btn is-active' : 'cs-icon-btn cs-hud-fs-btn';
    fsBtn.title = isFs ? 'Выйти из полноэкранного режима' : 'Во весь экран';
    fsBtn.setAttribute('aria-label', fsBtn.title);
    fsBtn.setAttribute('aria-pressed', String(isFs));
    fsBtn.appendChild(isFs ? exitFullscreenIcon() : fullscreenIcon());
    fsBtn.onclick = () => this.toggleFullscreen();

    const menuBtn = document.createElement('button');
    menuBtn.type = 'button';
    menuBtn.className = 'cs-btn';
    menuBtn.setAttribute('aria-expanded', String(this.drawerOpen));
    menuBtn.setAttribute('aria-label', 'Открыть меню');
    const lbl = document.createElement('span');
    lbl.textContent = 'Меню';
    menuBtn.append(menuIcon(), lbl);
    menuBtn.onclick = () => this.toggleDrawer();

    this.hud.append(userEl, div, fsBtn, menuBtn);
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
    list.appendChild(this.menuItem('Обратная связь', () => this.openModal('feedback')));
    list.appendChild(this.menuItem('О сайте', () => this.openModal('about')));
    if (this.me && !this.me.canChat) {
      list.appendChild(
        this.menuItem('Включить чат Twitch', () => {
          this.closeDrawer();
          this.h.onLogin(true);
        }),
      );
    }
    if (this.me?.admin && this.adminState) {
      list.appendChild(
        this.menuItem('Администрирование', () => this.openModal('admin'), {
          meta: this.adminState.feedback.length > 0 ? String(this.adminState.feedback.length) : undefined,
        }),
      );
    }
    if (this.me?.admin && this.h.onOpenSceneStudio) {
      list.appendChild(
        this.menuItem('Редактор сцен', () => {
          this.closeDrawer();
          this.h.onOpenSceneStudio?.();
        }, { variant: 'primary' }),
      );
    }
    if (this.me?.admin && this.h.onOpenSkinStudio) {
      list.appendChild(
        this.menuItem('Редактор скинов', () => {
          this.closeDrawer();
          this.h.onOpenSkinStudio?.();
        }, { variant: 'primary' }),
      );
    }

    navSec.append(navLabel, list);
    body.appendChild(navSec);

    drawer.append(header, body);

    if (this.me) {
      const footer = document.createElement('div');
      footer.className = 'cs-drawer-footer';
      const logoutBtn = uiButton(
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

  private currentTarget(): AdminTarget | null {
    const text = this.targetText.trim().replace(/^@/, '').toLowerCase();
    if (this.targetId !== null) return { userId: this.targetId };
    return /^\w{1,25}$/.test(text) ? { login: text } : null;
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
    modal.className =
      this.activeModal === 'admin' || this.activeModal === 'skins' || this.activeModal === 'image'
        ? 'cs-modal cs-modal-wide'
        : 'cs-modal';
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');

    renderModalContent(this.activeModal, modal, {
      me: this.me,
      wantChat: this.wantChat,
      setWantChat: (v) => {
        this.wantChat = v;
      },
      lightboxUrl: this.lightboxUrl,
      blacklist: this.blacklist,
      blacklistInputValue: this.blacklistInputValue,
      setBlacklistInputValue: (v) => {
        this.blacklistInputValue = v;
      },
      feedbackName: this.feedbackName,
      setFeedbackName: (v) => {
        this.feedbackName = v;
      },
      feedbackText: this.feedbackText,
      setFeedbackText: (v) => {
        this.feedbackText = v;
      },
      onSendFeedback: (text, name) => this.h.onSendFeedback(text, name),
      sceneUsers: this.sceneUsers,
      pickedChar: this.pickedChar,
      badgeCatalog: this.badgeCatalog,
      adminState: this.adminState,
      adminTab: this.adminTab,
      setAdminTab: (tab) => {
        this.adminTab = tab;
      },
      targetText: this.targetText,
      setTargetText: (v) => {
        this.targetText = v;
        this.targetId = null;
      },
      targetId: this.targetId,
      clearTarget: () => {
        this.targetId = null;
        this.targetText = '';
      },
      selectTarget: (id, name) => {
        this.targetId = id;
        this.targetText = name;
      },
      adminSkin: this.adminSkin,
      setAdminSkin: (skin) => {
        this.adminSkin = skin;
      },
      currentTarget: () => this.currentTarget(),
      onLogin: (withChat) => this.h.onLogin(withChat),
      onPickSkin: (skin) => this.h.onPickSkin(skin),
      onAddBlacklist: (target) => this.h.onAddBlacklist(target),
      onRemoveBlacklist: (key) => this.h.onRemoveBlacklist(key),
      onClearBlacklist: () => this.h.onClearBlacklist(),
      onAdmin: (target, action) => this.h.onAdmin(target, action),
      onPickAdminTarget: (id, name) => this.pickTarget(id, name),
      onNote: (text) => this.setNote(text),
      onClose: () => this.closeModal(),
      onRerender: () => this.renderModal(),
    });

    backdrop.appendChild(modal);
    this.modalHost.appendChild(backdrop);
    this.modalHost.style.display = 'block';
  }
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to execCommand fallback (e.g. iframe permissions or insecure context)
    }
  }
  const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.readOnly = true;
  textarea.className = 'cs-sr-clipboard';
  textarea.setAttribute('aria-hidden', 'true');
  document.body.appendChild(textarea);
  textarea.select();
  textarea.setSelectionRange(0, text.length);
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  textarea.remove();
  if (active && active.isConnected) {
    active.focus({ preventScroll: true });
  }
  return ok;
}


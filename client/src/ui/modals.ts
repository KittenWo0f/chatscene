import {
  ensureReadableColor,
  type AdminAction,
  type AdminStateMessage,
  type AdminTarget,
  type BadgeCatalogEntry,
  type ChatBadge,
  type ChatRole,
  type MeMessage,
} from '@chatscene/shared';
import type { BlacklistEntry } from '../blacklist.js';
import { createBadgeElement, resolveBadgeMeta, resolveDisplayBadges } from '../chatBadges.js';
import { uiButton } from './icons.js';
import { loadSkinThumb, makeCharacterStageCanvas, makePreviewCanvas } from './skinPreview.js';
import { ROLE_LABELS } from './storage.js';

export interface SceneUserInfo {
  id: string;
  name: string;
  skin?: string;
  color?: string;
  role?: ChatRole;
  badges?: ChatBadge[];
}

export type ModalKind = 'login' | 'skins' | 'blacklist' | 'feedback' | 'about' | 'admin' | 'character' | 'image' | null;

export interface ModalContext {
  me: MeMessage | null;
  wantChat: boolean;
  setWantChat: (v: boolean) => void;
  lightboxUrl: string | null;
  blacklist: readonly BlacklistEntry[];
  blacklistInputValue: string;
  setBlacklistInputValue: (v: string) => void;
  feedbackName: string;
  setFeedbackName: (v: string) => void;
  feedbackText: string;
  setFeedbackText: (v: string) => void;
  onSendFeedback: (text: string, name?: string) => void;
  sceneUsers: readonly SceneUserInfo[];
  pickedChar: SceneUserInfo | null;
  badgeCatalog: ReadonlyMap<string, BadgeCatalogEntry>;
  adminState: AdminStateMessage | null;
  adminTab: 'manage' | 'feedback';
  setAdminTab: (tab: 'manage' | 'feedback') => void;
  targetText: string;
  setTargetText: (v: string) => void;
  targetId: string | null;
  clearTarget: () => void;
  selectTarget: (id: string, name: string) => void;
  adminSkin: string;
  setAdminSkin: (skin: string) => void;
  currentTarget: () => AdminTarget | null;
  onLogin: (withChat: boolean) => void;
  onPickSkin: (skin: string) => void;
  onAddBlacklist: (target: { id?: string; name: string }) => void;
  onRemoveBlacklist: (key: string) => void;
  onClearBlacklist: () => void;
  onAdmin: (target: AdminTarget, action: AdminAction) => void;
  onPickAdminTarget: (id: string, name: string) => void;
  onNote: (text: string) => void;
  onClose: () => void;
  onRerender: () => void;
}

function buildModalHeader(title: string, onClose: () => void, meta?: string): HTMLElement {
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
  closeBtn.onclick = onClose;

  header.append(titleWrap, closeBtn);
  return header;
}

export function syncSceneUsersDatalist(
  sceneUsers: readonly SceneUserInfo[],
  blacklist: readonly BlacklistEntry[],
  me: MeMessage | null,
): void {
  const dl = document.getElementById('cs-scene-users');
  if (!dl) return;
  dl.replaceChildren();
  const blockedNames = new Set(blacklist.map((b) => b.name.trim().toLowerCase()));
  const blockedIds = new Set(blacklist.map((b) => b.id).filter((id): id is string => Boolean(id)));
  for (const u of sceneUsers) {
    if (me && u.id === me.userId) continue;
    if (blockedIds.has(u.id) || blockedNames.has(u.name.trim().toLowerCase())) continue;
    const opt = document.createElement('option');
    opt.value = u.name;
    dl.appendChild(opt);
  }
}

function isEntryOnScene(entry: BlacklistEntry, sceneUsers: readonly SceneUserInfo[]): boolean {
  const norm = entry.name.trim().toLowerCase();
  return sceneUsers.some((u) => (entry.id && u.id === entry.id) || u.name.trim().toLowerCase() === norm);
}

function buildImageModal(modal: HTMLElement, ctx: ModalContext): void {
  const url = ctx.lightboxUrl;
  if (!url) {
    ctx.onClose();
    return;
  }
  modal.appendChild(buildModalHeader('Изображение', ctx.onClose));

  const body = document.createElement('div');
  body.className = 'cs-modal-body';
  const wrap = document.createElement('div');
  wrap.className = 'cs-lightbox-wrap';
  const img = document.createElement('img');
  img.className = 'cs-lightbox-img';
  img.src = url;
  img.alt = 'Просмотр изображения';
  img.referrerPolicy = 'no-referrer';
  wrap.appendChild(img);
  body.appendChild(wrap);

  const footer = document.createElement('div');
  footer.className = 'cs-modal-footer';
  const openLink = document.createElement('a');
  openLink.className = 'cs-btn cs-btn-ghost';
  openLink.href = url;
  openLink.target = '_blank';
  openLink.rel = 'noopener noreferrer';
  openLink.textContent = 'Открыть оригинал';
  footer.append(openLink, uiButton('Закрыть', ctx.onClose, 'primary'));
  modal.append(body, footer);
}

function buildLoginModal(modal: HTMLElement, ctx: ModalContext): void {
  modal.appendChild(buildModalHeader('Вход через Twitch', ctx.onClose));

  const body = document.createElement('div');
  body.className = 'cs-modal-body';

  const desc = document.createElement('p');
  desc.className = 'cs-hint';
  desc.textContent = 'Авторизуйтесь, чтобы выбирать скин, передвигать персонажа кликом и писать в чат прямо со сцены.';

  const lbl = document.createElement('label');
  lbl.className = 'cs-checkbox-row';
  const cb = document.createElement('input');
  cb.type = 'checkbox';
  cb.checked = ctx.wantChat;
  cb.onchange = () => {
    ctx.setWantChat(cb.checked);
  };
  const txt = document.createElement('span');
  txt.textContent = 'Разрешить отправку сообщений в чат Twitch с сайта';
  lbl.append(cb, txt);

  const authHint = document.createElement('p');
  authHint.className = 'cs-hint';
  authHint.textContent = 'Авторизация проходит на официальном сайте Twitch (id.twitch.tv) — пароль не запрашивается и не передаётся этому сайту.';

  body.append(desc, lbl, authHint);

  const footer = document.createElement('div');
  footer.className = 'cs-modal-footer';
  footer.append(
    uiButton('Отмена', ctx.onClose, 'ghost'),
    uiButton('Войти через Twitch', () => ctx.onLogin(ctx.wantChat), 'primary'),
  );

  modal.append(body, footer);
}

function makeAboutItem(title: string, text: string): HTMLLIElement {
  const li = document.createElement('li');
  li.className = 'cs-about-item';
  const strong = document.createElement('strong');
  strong.textContent = title;
  li.append(strong, document.createTextNode(` ${text}`));
  return li;
}

function buildAboutModal(modal: HTMLElement, ctx: ModalContext): void {
  modal.appendChild(buildModalHeader('О сайте', ctx.onClose, 'Чат на площади'));

  const body = document.createElement('div');
  body.className = 'cs-modal-body';

  const introSec = document.createElement('div');
  introSec.className = 'cs-section';
  const lead = document.createElement('p');
  lead.className = 'cs-about-text';
  lead.textContent =
    '«Чат на площади» — интерактивная 2D-сцена для зрителей стрима, где участники чата отображаются в виде персонажей, общаются и взаимодействуют друг с другом.';
  const disclaimer = document.createElement('p');
  disclaimer.className = 'cs-about-note';
  disclaimer.textContent =
    'Это независимый фанатский проект для визуализации чата. Сайт не является официальным сервисом Twitch и не связан с Twitch Interactive, Inc.';
  introSec.append(lead, disclaimer);

  const authSec = document.createElement('div');
  authSec.className = 'cs-section';
  const authLabel = document.createElement('div');
  authLabel.className = 'cs-label';
  authLabel.textContent = 'Авторизация и безопасность данных';
  const authList = document.createElement('ul');
  authList.className = 'cs-about-list';
  authList.append(
    makeAboutItem(
      'Официальный Twitch OAuth:',
      'вход происходит на стороне id.twitch.tv. Сайт никогда не запрашивает, не видит и не хранит ваш пароль от Twitch.',
    ),
    makeAboutItem(
      'Минимальные разрешения:',
      'при обычном входе передаются только ваш ID и ник. Разрешение писать в чат Twitch с сайта запрашивается отдельно и только по вашему желанию.',
    ),
    makeAboutItem(
      'Шифрование токенов на сервере:',
      'если вы разрешили отправку сообщений в чат, токен Twitch остаётся только на сервере, шифруется алгоритмом AES-256-GCM с привязкой к вашему ID пользователя и никогда не передаётся в браузер. В браузере хранится только подписанный сессионный пропуск приложения.',
    ),
    makeAboutItem(
      'Выход и удаление:',
      'при нажатии «Выйти из аккаунта» активная сессия и серверный токен чата немедленно удаляются.',
    ),
  );
  authSec.append(authLabel, authList);

  const controlsSec = document.createElement('div');
  controlsSec.className = 'cs-section';
  const controlsLabel = document.createElement('div');
  controlsLabel.className = 'cs-label';
  controlsLabel.textContent = 'Управление на сцене';
  const controlsList = document.createElement('ul');
  controlsList.className = 'cs-about-list';
  controlsList.append(
    makeAboutItem('Перемещение:', 'левый клик по сцене или клавиши WASD.'),
    makeAboutItem('Профиль пользователя:', 'правый клик по персонажу открывает его карточку, упоминание и чёрный список.'),
    makeAboutItem('Действия:', 'анимации, кружка и снежки доступны в меню действий внизу справа после входа.'),
  );
  controlsSec.append(controlsLabel, controlsList);

  body.append(introSec, authSec, controlsSec);

  const footer = document.createElement('div');
  footer.className = 'cs-modal-footer';
  footer.append(uiButton('Закрыть', ctx.onClose, 'primary'));

  modal.append(body, footer);
}

function buildSkinsModal(modal: HTMLElement, ctx: ModalContext): void {
  const me = ctx.me;
  if (!me) {
    ctx.onClose();
    return;
  }

  modal.appendChild(buildModalHeader('Выбор скина', ctx.onClose, `${me.skins.length} доступно`));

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

    card.onclick = () => ctx.onPickSkin(id);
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
  footer.append(uiButton('Готово', ctx.onClose, 'primary'));
  modal.append(body, footer);
}

function buildBlacklistModal(modal: HTMLElement, ctx: ModalContext): void {
  const countText = ctx.blacklist.length > 0 ? `${ctx.blacklist.length}` : 'пусто';
  modal.appendChild(buildModalHeader('Чёрный список', ctx.onClose, countText));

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
  input.value = ctx.blacklistInputValue;
  input.setAttribute('list', 'cs-scene-users');
  input.oninput = () => {
    ctx.setBlacklistInputValue(input.value);
  };

  const datalist = document.createElement('datalist');
  datalist.id = 'cs-scene-users';

  const addBtn = uiButton('Добавить', () => undefined, 'primary');
  addBtn.type = 'submit';

  form.onsubmit = (e) => {
    e.preventDefault();
    const raw = input.value.trim().replace(/^@+/, '');
    if (!raw) return;
    ctx.setBlacklistInputValue('');
    input.value = '';
    ctx.onAddBlacklist({ name: raw });
  };

  form.append(input, datalist, addBtn);

  const hint = document.createElement('p');
  hint.className = 'cs-hint';
  hint.textContent = 'Персонажи и сообщения этих пользователей скрыты только для вас. Также можно нажать на любого персонажа прямо на сцене.';

  addSection.append(form, hint);
  body.appendChild(addSection);

  const listSection = document.createElement('div');
  listSection.className = 'cs-section';

  if (ctx.blacklist.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'cs-empty';
    empty.textContent = 'В чёрном списке пока никого нет.';
    listSection.appendChild(empty);
  } else {
    const list = document.createElement('div');
    list.className = 'cs-list';
    for (const entry of ctx.blacklist) {
      const row = document.createElement('div');
      row.className = 'cs-list-item';

      const left = document.createElement('div');
      left.style.cssText = 'min-width:0;display:flex;align-items:baseline;gap:8px';

      const nameEl = document.createElement('span');
      nameEl.className = 'cs-list-name';
      nameEl.textContent = entry.name;
      left.appendChild(nameEl);

      if (isEntryOnScene(entry, ctx.sceneUsers)) {
        const meta = document.createElement('span');
        meta.className = 'cs-list-meta';
        meta.textContent = '· сейчас в чате';
        left.appendChild(meta);
      }

      const removeBtn = uiButton('Убрать', () => ctx.onRemoveBlacklist(entry.key), 'ghost', true);
      row.append(left, removeBtn);
      list.appendChild(row);
    }
    listSection.appendChild(list);
  }

  body.appendChild(listSection);

  const footer = document.createElement('div');
  footer.className = 'cs-modal-footer';
  if (ctx.blacklist.length > 0) {
    footer.append(uiButton('Очистить список', () => ctx.onClearBlacklist(), 'danger'));
  }
  footer.append(uiButton('Закрыть', ctx.onClose, 'primary'));

  modal.append(body, footer);
  syncSceneUsersDatalist(ctx.sceneUsers, ctx.blacklist, ctx.me);
}

function buildCharacterModal(modal: HTMLElement, ctx: ModalContext): void {
  const char = ctx.pickedChar;
  if (!char) {
    ctx.onClose();
    return;
  }

  const blockedEntry = ctx.blacklist.find(
    (e) => e.id === char.id || e.name.trim().toLowerCase() === char.name.trim().toLowerCase(),
  );

  modal.appendChild(buildModalHeader('О пользователе', ctx.onClose, blockedEntry ? 'в чёрном списке' : 'на сцене'));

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
  nameEl.style.color = ensureReadableColor(char.color, '#f3f4f6');
  info.appendChild(nameEl);

  const badgesList = resolveDisplayBadges(char.badges, char.role);
  if (badgesList.length > 0) {
    const badgesWrap = document.createElement('div');
    badgesWrap.className = 'cs-char-badges';
    for (const b of badgesList) {
      const meta = resolveBadgeMeta(b, ctx.badgeCatalog);
      const chip = document.createElement('span');
      chip.className = 'cs-char-badge-chip';
      chip.title = meta.title;
      const icon = createBadgeElement(b, ctx.badgeCatalog, 'cs-char-badge-icon');
      const label = document.createElement('span');
      label.className = 'cs-char-badge-title';
      label.textContent = meta.title;
      chip.append(icon, label);
      badgesWrap.appendChild(chip);
    }
    info.appendChild(badgesWrap);
  } else {
    const roleEl = document.createElement('span');
    roleEl.className = char.role ? `cs-role-tag is-${char.role}` : 'cs-role-tag';
    roleEl.textContent = char.role ? ROLE_LABELS[char.role] : 'Чатер';
    info.appendChild(roleEl);
  }

  const skinMeta = document.createElement('div');
  skinMeta.className = 'cs-char-meta';
  const skinId = char.skin || 'knight';
  skinMeta.textContent = `Скин: ${skinId}`;

  info.appendChild(skinMeta);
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
      uiButton(
        'Убрать из ЧС',
        () => {
          ctx.onRemoveBlacklist(blockedEntry.key);
          ctx.onClose();
        },
        'primary',
      ),
    );
  } else {
    row.append(
      uiButton(
        'Добавить в ЧС',
        () => {
          ctx.onAddBlacklist({ id: char.id, name: char.name });
          ctx.onClose();
        },
        'danger',
      ),
    );
  }
  blSection.append(desc, row);
  body.appendChild(blSection);

  if (ctx.me?.admin && ctx.adminState) {
    const adminSection = document.createElement('div');
    adminSection.className = 'cs-section';

    const lbl = document.createElement('div');
    lbl.className = 'cs-label';
    lbl.textContent = 'Администрирование';

    const adminRow = document.createElement('div');
    adminRow.className = 'cs-row';
    adminRow.append(
      uiButton('Открыть в админ-панели', () => {
        ctx.onPickAdminTarget(char.id, char.name);
      }),
    );
    adminSection.append(lbl, adminRow);
    body.appendChild(adminSection);
  }

  const footer = document.createElement('div');
  footer.className = 'cs-modal-footer';
  footer.append(uiButton('Закрыть', ctx.onClose, 'ghost'));

  modal.append(body, footer);
}

function formatFeedbackTime(ts: number): string {
  try {
    return new Date(ts).toLocaleString('ru-RU', {
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

function buildFeedbackModal(modal: HTMLElement, ctx: ModalContext): void {
  modal.appendChild(buildModalHeader('Обратная связь', ctx.onClose));

  const body = document.createElement('div');
  body.className = 'cs-modal-body';

  const desc = document.createElement('p');
  desc.className = 'cs-hint';
  desc.textContent = 'Напишите отзыв, идею или сообщение об ошибке — оно попадёт администратору сайта.';
  body.appendChild(desc);

  if (ctx.me) {
    const sender = document.createElement('div');
    sender.className = 'cs-label';
    sender.textContent = `Отправитель: ${ctx.me.name} (@${ctx.me.login})`;
    body.appendChild(sender);
  } else {
    const nameSec = document.createElement('div');
    nameSec.className = 'cs-section';
    const nameLbl = document.createElement('label');
    nameLbl.className = 'cs-label';
    nameLbl.textContent = 'Ваше имя (необязательно)';
    const nameInput = document.createElement('input');
    nameInput.type = 'text';
    nameInput.className = 'cs-input';
    nameInput.placeholder = 'Например, ник на Twitch';
    nameInput.maxLength = 40;
    nameInput.value = ctx.feedbackName;
    nameInput.oninput = () => ctx.setFeedbackName(nameInput.value);
    nameSec.append(nameLbl, nameInput);
    body.appendChild(nameSec);
  }

  const msgSec = document.createElement('div');
  msgSec.className = 'cs-section';
  const msgLbl = document.createElement('label');
  msgLbl.className = 'cs-label';
  msgLbl.textContent = 'Сообщение';

  const textarea = document.createElement('textarea');
  textarea.className = 'cs-textarea';
  textarea.placeholder = 'Опишите идею, проблему или пожелание…';
  textarea.maxLength = 1000;
  textarea.rows = 5;
  textarea.value = ctx.feedbackText;

  const counter = document.createElement('div');
  counter.className = 'cs-char-counter';

  const sendBtn = uiButton('Отправить', () => submit(), 'primary');

  const syncState = (): void => {
    const len = textarea.value.length;
    counter.textContent = `${len} / 1000`;
    sendBtn.disabled = textarea.value.trim().length === 0;
  };

  const submit = (): void => {
    const text = textarea.value.trim();
    if (!text) return;
    const guestName = ctx.me ? undefined : ctx.feedbackName.trim() || undefined;
    ctx.onSendFeedback(text, guestName);
  };

  textarea.oninput = () => {
    ctx.setFeedbackText(textarea.value);
    syncState();
  };
  textarea.onkeydown = (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      submit();
    }
  };
  syncState();

  msgSec.append(msgLbl, textarea, counter);
  body.appendChild(msgSec);

  const footer = document.createElement('div');
  footer.className = 'cs-modal-footer';
  footer.append(uiButton('Отмена', ctx.onClose, 'ghost'), sendBtn);

  modal.append(body, footer);
}

function buildAdminModal(modal: HTMLElement, ctx: ModalContext): void {
  const st = ctx.adminState;
  if (!ctx.me?.admin || !st) {
    ctx.onClose();
    return;
  }

  modal.appendChild(buildModalHeader('Администрирование', ctx.onClose));

  const body = document.createElement('div');
  body.className = 'cs-modal-body';

  const tabs = document.createElement('div');
  tabs.className = 'cs-tabs';
  tabs.setAttribute('role', 'tablist');

  const manageTab = document.createElement('button');
  manageTab.type = 'button';
  manageTab.className = ctx.adminTab === 'manage' ? 'cs-tab is-active' : 'cs-tab';
  manageTab.setAttribute('role', 'tab');
  manageTab.setAttribute('aria-selected', String(ctx.adminTab === 'manage'));
  manageTab.textContent = 'Управление';
  manageTab.onclick = () => {
    if (ctx.adminTab !== 'manage') {
      ctx.setAdminTab('manage');
      ctx.onRerender();
    }
  };

  const feedbackTab = document.createElement('button');
  feedbackTab.type = 'button';
  feedbackTab.className = ctx.adminTab === 'feedback' ? 'cs-tab is-active' : 'cs-tab';
  feedbackTab.setAttribute('role', 'tab');
  feedbackTab.setAttribute('aria-selected', String(ctx.adminTab === 'feedback'));
  const fbLabel = document.createElement('span');
  fbLabel.textContent = 'Обратная связь';
  feedbackTab.appendChild(fbLabel);
  if (st.feedback.length > 0) {
    const fbBadge = document.createElement('span');
    fbBadge.className = 'cs-tab-badge';
    fbBadge.textContent = String(st.feedback.length);
    feedbackTab.appendChild(fbBadge);
  }
  feedbackTab.onclick = () => {
    if (ctx.adminTab !== 'feedback') {
      ctx.setAdminTab('feedback');
      ctx.onRerender();
    }
  };

  tabs.append(manageTab, feedbackTab);
  body.appendChild(tabs);

  if (ctx.adminTab === 'feedback') {
    const toolbar = document.createElement('div');
    toolbar.className = 'cs-feedback-toolbar';
    const info = document.createElement('span');
    info.className = 'cs-label';
    info.textContent = st.feedback.length > 0 ? `Всего обращений: ${st.feedback.length}` : 'Обратная связь';
    toolbar.appendChild(info);
    if (st.feedback.length > 0) {
      toolbar.appendChild(
        uiButton('Очистить всё', () => ctx.onAdmin({ login: 'x' }, { kind: 'clearFeedback' }), 'danger', true),
      );
    }
    body.appendChild(toolbar);

    if (st.feedback.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'cs-empty';
      empty.textContent = 'Обращений пока нет.';
      body.appendChild(empty);
    } else {
      const list = document.createElement('div');
      list.className = 'cs-feedback-list';
      for (const item of st.feedback) {
        const card = document.createElement('div');
        card.className = 'cs-feedback-item';

        const head = document.createElement('div');
        head.className = 'cs-feedback-head';

        const authorWrap = document.createElement('div');
        authorWrap.style.cssText = 'display:flex;align-items:baseline;gap:6px;flex-wrap:wrap;min-width:0';

        const authorEl = document.createElement('span');
        authorEl.className = 'cs-feedback-author';
        authorEl.textContent = item.name || 'Гость';
        authorWrap.appendChild(authorEl);

        const subEl = document.createElement('span');
        subEl.className = 'cs-feedback-meta';
        const loginPart = item.login ? `@${item.login}` : 'гость';
        const timePart = formatFeedbackTime(item.ts);
        subEl.textContent = timePart ? `${loginPart} · ${timePart}` : loginPart;
        authorWrap.appendChild(subEl);

        const delBtn = uiButton(
          'Удалить',
          () => ctx.onAdmin({ login: 'x' }, { kind: 'deleteFeedback', id: item.id }),
          'ghost',
          true,
        );
        head.append(authorWrap, delBtn);

        const textEl = document.createElement('p');
        textEl.className = 'cs-feedback-text';
        textEl.textContent = item.text;

        card.append(head, textEl);
        list.appendChild(card);
      }
      body.appendChild(list);
    }

    const footer = document.createElement('div');
    footer.className = 'cs-modal-footer';
    footer.append(uiButton('Закрыть', ctx.onClose, 'primary'));
    modal.append(body, footer);
    return;
  }

  // Секция: выбор пользователя
  const targetSec = document.createElement('div');
  targetSec.className = 'cs-section';
  const targetLbl = document.createElement('div');
  targetLbl.className = 'cs-label';
  targetLbl.textContent = 'Пользователь';

  const input = document.createElement('input');
  input.className = 'cs-input';
  input.placeholder = 'Логин Twitch или кликните по персонажу на сцене';
  input.value = ctx.targetText;
  input.oninput = () => {
    ctx.setTargetText(input.value);
  };
  targetSec.append(targetLbl, input);

  if (ctx.targetId !== null) {
    const tag = document.createElement('div');
    tag.className = 'cs-target-tag';
    const info = document.createElement('span');
    info.textContent = `Выбран персонаж (ID ${ctx.targetId})`;
    const clearBtn = uiButton(
      'Сбросить',
      () => {
        ctx.clearTarget();
        ctx.onRerender();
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
        uiButton(
          id,
          () => ctx.onAdmin({ login: 'x' }, { kind: 'setLocation', location: id }),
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

  let selectedSkin = ctx.adminSkin;
  if (!selectedSkin || !st.skins.includes(selectedSkin)) {
    selectedSkin = st.skins[0] ?? '';
    ctx.setAdminSkin(selectedSkin);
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

  const runAction = (make: () => AdminAction): void => {
    const t = ctx.currentTarget();
    if (!t) {
      ctx.onNote('Укажите логин или выберите персонажа на сцене');
      return;
    }
    ctx.onAdmin(t, make());
  };

  const toggleHideBtn = uiButton(
    '',
    () => {
      if (!selectedSkin) return;
      const nextHidden = !hiddenSet.has(selectedSkin);
      ctx.onAdmin({ login: 'x' }, { kind: 'hideSkin', skin: selectedSkin, hidden: nextHidden });
    },
    'default',
    true,
  );

  const grantBtn = uiButton('Выдать доступ', () => runAction(() => ({ kind: 'grant', skin: selectedSkin, grant: true })), 'default', true);
  const revokeBtn = uiButton('Отозвать доступ', () => runAction(() => ({ kind: 'grant', skin: selectedSkin, grant: false })), 'ghost', true);

  const syncSelectedSkinUi = (): void => {
    for (const [id, card] of cards) {
      card.classList.toggle('is-active', id === selectedSkin);
    }
    const isHidden = hiddenSet.has(selectedSkin);
    const isPrivate = privateSet.has(selectedSkin);
    const isBot = selectedSkin === 'bot';
    toggleHideBtn.textContent = isHidden ? 'Открыть для всех' : 'Скрыть от всех';
    toggleHideBtn.className = isHidden ? 'cs-btn cs-btn-success cs-btn-sm' : 'cs-btn cs-btn-danger cs-btn-sm';
    toggleHideBtn.disabled = !selectedSkin || isBot;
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
      id === selectedSkin ? 'is-active' : '',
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
      selectedSkin = id;
      ctx.setAdminSkin(id);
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

  syncSelectedSkinUi();

  const skinRow = document.createElement('div');
  skinRow.className = 'cs-row';
  skinRow.append(
    uiButton('Назначить скин', () => runAction(() => ({ kind: 'setSkin', skin: selectedSkin })), 'primary', true),
    uiButton('Сбросить скин', () => runAction(() => ({ kind: 'resetSkin' })), 'default', true),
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
    uiButton('Бот', () => runAction(() => ({ kind: 'setBot', bot: true })), 'default', true),
    uiButton('Не бот', () => runAction(() => ({ kind: 'setBot', bot: false })), 'default', true),
    uiButton('Снять пометку', () => runAction(() => ({ kind: 'setBot', bot: null })), 'ghost', true),
  );

  const visRow = document.createElement('div');
  visRow.className = 'cs-row';
  visRow.append(
    uiButton('Скрыть', () => runAction(() => ({ kind: 'hide', hidden: true })), 'danger', true),
    uiButton('Показать', () => runAction(() => ({ kind: 'hide', hidden: false })), 'default', true),
    uiButton('Убрать со сцены', () => runAction(() => ({ kind: 'kick' })), 'danger', true),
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
          uiButton(
            item.label,
            () => {
              ctx.selectTarget(item.id, item.name);
              ctx.onRerender();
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
  footer.append(uiButton('Закрыть', ctx.onClose, 'primary'));

  modal.append(body, footer);
}

export function renderModalContent(kind: Exclude<ModalKind, null>, modal: HTMLElement, ctx: ModalContext): void {
  if (kind === 'login') buildLoginModal(modal, ctx);
  else if (kind === 'skins') buildSkinsModal(modal, ctx);
  else if (kind === 'blacklist') buildBlacklistModal(modal, ctx);
  else if (kind === 'feedback') buildFeedbackModal(modal, ctx);
  else if (kind === 'about') buildAboutModal(modal, ctx);
  else if (kind === 'character') buildCharacterModal(modal, ctx);
  else if (kind === 'admin') buildAdminModal(modal, ctx);
  else if (kind === 'image') buildImageModal(modal, ctx);
}

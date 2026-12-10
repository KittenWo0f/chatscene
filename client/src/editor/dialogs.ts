import { uiButton } from '../ui/icons.js';

function createModalShell(titleText: string, wide = false): {
  backdrop: HTMLDivElement;
  modal: HTMLDivElement;
  body: HTMLDivElement;
  footer: HTMLDivElement;
  close: () => void;
} {
  const backdrop = document.createElement('div');
  backdrop.className = 'cs-modal-backdrop cs-studio-dialog-backdrop';

  const modal = document.createElement('div');
  modal.className = wide ? 'cs-modal cs-modal-wide' : 'cs-modal';
  modal.setAttribute('role', 'dialog');
  modal.setAttribute('aria-modal', 'true');

  const header = document.createElement('div');
  header.className = 'cs-modal-header';
  const title = document.createElement('h2');
  title.className = 'cs-modal-title';
  title.textContent = titleText;
  const xBtn = document.createElement('button');
  xBtn.type = 'button';
  xBtn.className = 'cs-icon-btn';
  xBtn.textContent = '×';
  xBtn.setAttribute('aria-label', 'Закрыть');
  header.append(title, xBtn);

  const body = document.createElement('div');
  body.className = 'cs-modal-body';

  const footer = document.createElement('div');
  footer.className = 'cs-modal-footer';

  modal.append(header, body, footer);
  backdrop.appendChild(modal);
  document.body.appendChild(backdrop);

  const close = (): void => {
    window.removeEventListener('keydown', onKey);
    backdrop.remove();
  };
  const onKey = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      close();
    }
  };
  window.addEventListener('keydown', onKey);
  xBtn.onclick = close;
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) close();
  });

  return { backdrop, modal, body, footer, close };
}

export function showConfirmDialog(
  titleText: string,
  message: string,
  confirmLabel = 'Подтвердить',
  danger = false,
): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (val: boolean): void => {
      if (settled) return;
      settled = true;
      shell.close();
      resolve(val);
    };
    const shell = createModalShell(titleText);
    const p = document.createElement('p');
    p.className = 'cs-hint';
    p.style.color = 'var(--cs-text)';
    p.textContent = message;
    shell.body.appendChild(p);

    const cancelBtn = uiButton('Отмена', () => finish(false), 'ghost');
    const okBtn = uiButton(confirmLabel, () => finish(true), danger ? 'danger' : 'primary');
    shell.footer.append(cancelBtn, okBtn);
    shell.backdrop.addEventListener('click', (e) => {
      if (e.target === shell.backdrop) finish(false);
    });
    const prevClose = shell.close;
    shell.close = () => {
      prevClose();
      if (!settled) {
        settled = true;
        resolve(false);
      }
    };
    okBtn.focus();
  });
}

export function showPromptDialog(
  titleText: string,
  labelText: string,
  defaultValue = '',
  confirmLabel = 'Сохранить',
): Promise<string | null> {
  return new Promise((resolve) => {
    let settled = false;
    const shell = createModalShell(titleText);
    const finish = (val: string | null): void => {
      if (settled) return;
      settled = true;
      shell.close();
      resolve(val);
    };

    const form = document.createElement('form');
    form.className = 'cs-section';
    const lbl = document.createElement('label');
    lbl.className = 'cs-label';
    lbl.textContent = labelText;
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'cs-input';
    input.value = defaultValue;
    input.maxLength = 80;
    form.append(lbl, input);
    shell.body.appendChild(form);

    const cancelBtn = uiButton('Отмена', () => finish(null), 'ghost');
    const okBtn = uiButton(confirmLabel, () => undefined, 'primary');
    okBtn.type = 'submit';
    form.appendChild(shell.footer);
    shell.footer.append(cancelBtn, okBtn);
    shell.modal.appendChild(form);

    form.onsubmit = (e) => {
      e.preventDefault();
      const v = input.value.trim();
      if (!v) return;
      finish(v);
    };

    const prevClose = shell.close;
    shell.close = () => {
      prevClose();
      if (!settled) {
        settled = true;
        resolve(null);
      }
    };
    window.requestAnimationFrame(() => {
      input.focus();
      input.select();
    });
  });
}

export function showErrorDialog(titleText: string, message: string, details: readonly string[] = []): void {
  const shell = createModalShell(titleText, details.length > 0);
  const p = document.createElement('p');
  p.className = 'cs-hint';
  p.style.color = '#fca5a5';
  p.textContent = message;
  shell.body.appendChild(p);

  if (details.length > 0) {
    const ul = document.createElement('ul');
    ul.className = 'cs-studio-error-list';
    for (const d of details) {
      const li = document.createElement('li');
      li.textContent = d;
      ul.appendChild(li);
    }
    shell.body.appendChild(ul);
  }
  shell.footer.appendChild(uiButton('Понятно', () => shell.close(), 'primary'));
}

export function showHotkeysDialog(): void {
  const shell = createModalShell('Горячие клавиши редактора', true);
  const rows: ReadonlyArray<[string, string]> = [
    ['Ctrl + Z / Ctrl + Shift + Z', 'Отменить / вернуть действие'],
    ['Ctrl + S', 'Сохранить черновик'],
    ['Ctrl + D', 'Дублировать выделенные объекты'],
    ['Ctrl + C / Ctrl + V', 'Копировать / вставить объекты'],
    ['Delete / Backspace', 'Удалить выделенный объект или зону'],
    ['Стрелки / Shift + Стрелки', 'Сдвинуть на 1 px / 10 px'],
    ['Shift + клик или рамка', 'Мультивыделение объектов'],
    ['Колесо мыши', 'Масштабирование вокруг курсора'],
    ['Пробел + перетаскивание / СКМ', 'Панорамирование холста'],
    ['ПКМ по объекту', 'Контекстное меню'],
  ];
  const list = document.createElement('div');
  list.className = 'cs-list';
  for (const [keys, desc] of rows) {
    const item = document.createElement('div');
    item.className = 'cs-list-item';
    const k = document.createElement('kbd');
    k.className = 'cs-studio-kbd';
    k.textContent = keys;
    const d = document.createElement('span');
    d.className = 'cs-list-meta';
    d.textContent = desc;
    item.append(k, d);
    list.appendChild(item);
  }
  shell.body.appendChild(list);
  shell.footer.appendChild(uiButton('Закрыть', () => shell.close(), 'primary'));
}

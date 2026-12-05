import type { Location } from '@chatscene/shared';
import { clearToken, consumeAuthHash, getToken, loginUrl } from './auth.js';
import { connect, type ConnState } from './net.js';
import { Scene } from './scene.js';
import { Panel } from './ui.js';

const locations = Object.fromEntries(
  Object.values(import.meta.glob<Location>('../../shared/locations/*.json', { eager: true, import: 'default' })).map((l) => [l.id, l]),
);

/** Адрес сервера: VITE_SERVER_URL при сборке; параметр ?server= разрешён только в dev. */
function serverUrl(): string {
  if (import.meta.env.DEV) {
    const q = new URLSearchParams(window.location.search).get('server');
    if (q) return q;
  }
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return (import.meta.env.VITE_SERVER_URL as string | undefined) ?? `${proto}//${window.location.host}`;
}

const statusEl = document.getElementById('status')!;
function setStatus(state: ConnState): void {
  statusEl.textContent = state === 'open' ? '' : state === 'connecting' ? 'Подключение…' : 'Нет связи, переподключаюсь…';
  statusEl.classList.toggle('hidden', state === 'open');
}

async function main(): Promise<void> {
  const url = serverUrl();
  const authError = consumeAuthHash();
  const scene = await Scene.create(document.getElementById('app')!);

  let conn: ReturnType<typeof connect> | null = null;
  const panel = new Panel({
    onLogin: () => window.location.assign(loginUrl(url)),
    onLogout: () => {
      clearToken();
      panel.setMe(null);
      // сессия на сервере живёт до закрытия сокета — перезагрузка закрывает его
      window.location.reload();
    },
    onPickSkin: (skin) => conn?.send({ type: 'setSkin', skin }),
    onAdmin: (target, action) => conn?.send({ type: 'admin', target, action }),
  });
  if (authError) panel.setNote('Не удалось войти через Twitch');

  let currentLocation = '';
  conn = connect(url, {
    onState: (s) => {
      setStatus(s);
      if (s === 'open') {
        const token = getToken();
        if (token) conn?.send({ type: 'auth', token });
      } else {
        panel.setMe(null);
        panel.setAdminState(null);
        scene.setPickHandler(null);
      }
    },
    onMessage: (msg) => {
      if (msg.type === 'hello') {
        const loc = locations[msg.location];
        if (!loc) return console.error('Неизвестная локация', msg.location);
        if (currentLocation !== loc.id) {
          currentLocation = loc.id;
          void scene.setLocation(loc);
        }
      } else if (msg.type === 'snapshot') {
        scene.applySnapshot(msg.characters);
      } else if (msg.type === 'me') {
        panel.setMe(msg);
        // Клик по персонажу выбирает цель админ-действий (сервер всё равно проверяет права).
        scene.setPickHandler(msg.admin ? (id, name) => panel.pickTarget(id, name) : null);
      } else if (msg.type === 'adminState') {
        panel.setAdminState(msg);
      } else if (msg.type === 'adminResult') {
        panel.setNote(msg.message);
        window.setTimeout(() => panel.setNote(''), 6000);
      } else if (msg.type === 'error' && msg.code === 'auth') {
        clearToken(); // токен просрочен или недействителен
        panel.setMe(null);
      }
    },
  });
}

void main();

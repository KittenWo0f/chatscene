# Чатеры Twitch на локации

Страница для GitHub Pages: зрители чата Twitch — пиксельные персонажи на локации, сообщения —
облачка над головами. Сервер читает чат анонимно и ведёт симуляцию, клиент только рисует.

```
client/  Vite + TypeScript + PixiJS      → GitHub Pages
server/  Node.js + TS (twurple, ws)      → VPS / Docker / Fly.io / Render
shared/  протокол, типы, JSON локаций
tools/   генератор плейсхолдер-ассетов
```

## Быстрый старт (разработка)
```bash
npm install
cp server/config.example.yaml config.yaml   # поправьте channel
npm run dev:server                          # ws://localhost:8080
npm run dev:client                          # http://localhost:5173
npm test
```
В dev параметр `?server=ws://host:port` переопределяет адрес сервера. В production адрес задаётся
только при сборке (`VITE_SERVER_URL`), чтобы нельзя было подсунуть чужой сервер ссылкой.

## Сервер: деплой
Конфиг — `config.yaml` (пример: `server/config.example.yaml`), секреты — только переменные окружения
(`.env.example`). `allowed_origins` обязателен: подключения с других Origin отклоняются.
Браузер на https-странице подключается только по **wss://**, поэтому перед сервером нужен TLS.
Данные (SQLite) хранятся в `db_path` (по умолчанию `data/chatscene.db`) — монтируйте этот каталог как том.

**VPS + Docker + Caddy** (основной вариант)
```bash
git clone <repo> && cd <repo>
cp server/config.example.yaml config.yaml && cp .env.example .env   # заполнить
docker compose up -d --build        # слушает 127.0.0.1:8080
# Caddy: deploy/Caddyfile (автоматический HTTPS), в config.yaml: trust_proxy: true
```
**Cloudflare Tunnel** (без открытых портов): `cloudflared tunnel --url http://localhost:8080`
(или именованный туннель на ваш домен); `trust_proxy: true`, `public_url` — адрес туннеля.

**Fly.io**: `deploy/fly.toml` (том для SQLite, `config.yaml` пробрасывается через `[[files]]`, секреты — `fly secrets set`).
**Render**: `deploy/render.yaml` (Blueprint; `config.yaml` — Secret File; для SQLite нужен диск).
На любом хостинге проверьте `GET /healthz` → `ok`.

Обновление: `git pull && docker compose up -d --build`. Резервная копия — файл `data/chatscene.db`.

## Клиент → GitHub Pages
1. Settings → Pages → Source: **GitHub Actions**.
2. Settings → Secrets and variables → Actions → Variables: `VITE_SERVER_URL=wss://ваш-сервер`.
3. Пуш в `main` запускает `.github/workflows/deploy-client.yml`.
4. Добавьте `https://<user>.github.io` в `allowed_origins` сервера.

## Вход через Twitch и скины (этап 3)
1. На [dev.twitch.tv/console](https://dev.twitch.tv/console) создайте приложение; **OAuth Redirect URL** = `<public_url>/auth/callback`.
2. Задайте в окружении сервера `TWITCH_CLIENT_ID`, `TWITCH_CLIENT_SECRET`, `SESSION_SECRET`
   (случайная строка от 32 символов, например `openssl rand -base64 48`) и `public_url` в `config.yaml`.
3. Поток: кнопка «Войти» → `/auth/login` → Twitch (без scope) → `/auth/callback` → редирект на страницу
   с `#token=…`. Токен сессии (HMAC, `session_ttl_days`) хранится в localStorage и передаётся первым
   сообщением WebSocket `auth`; токен Twitch нигде не сохраняется. Адрес возврата проверяется по `allowed_origins`.
4. Выбранный скин хранится в SQLite (`db_path`, ключ — Twitch user id); для остальных — скин по хэшу user id.
5. `skins.private` — закрытые скины: сервер включает их в список выбора только админам (`admin_ids`)
   и тем, кому выдан доступ (таблица `skin_grants`; управление — в админ-панели на этапе 4).

> Закрытый скин ограничивает *выбор*, но не скрывает файлы: всё, что лежит в `client/public`, публично
> на GitHub Pages. Чтобы ассеты закрытого скина не были видны, не коммитьте их в публичный репозиторий.

## Админ-панель (этап 4)
Админ определяется **только на сервере** по `admin_ids` (Twitch user id). После входа админу доступна
кнопка «Админ»: цель выбирается логином или кликом по персонажу на сцене. Действия:
назначить любой скин (включая закрытые и скин бота), сбросить скин, пометить/снять «бот»
(поверх списка `bots`), скрыть/показать пользователя (скрытый не появляется на сцене, пока не показан),
убрать со сцены (уйдёт к выходу), выдать/отозвать доступ к закрытому скину.
Логин вне сцены резолвится в user id через Helix (app-токен); пометки и скрытие хранятся в SQLite
и восстанавливаются при перезапуске. Каждое действие проверяется на сервере заново; чужое
`admin`-сообщение от обычного пользователя получает `forbidden`.
Выданный доступ появляется в списке скинов пользователя при следующем входе/переподключении.

## Эмоуты и локации (этап 5)
- **Эмоуты Twitch** берутся из IRC-тега `emotes` и рисуются в облачке картинками (`emotes.twitch`).
  **7TV / BTTV** (`emotes.seventv`, `emotes.bttv`, по умолчанию выключены): сервер раз в `refresh_min`
  минут загружает глобальные эмоуты и эмоуты канала (id канала берётся из IRC `room-id`) и находит их по
  целым словам. Сервер отдаёт клиенту только URL с разрешённых CDN (`static-cdn.jtvnw.net`, `cdn.7tv.app`,
  `cdn.betterttv.net`), клиент проверяет их повторно; названия и позиции проходят строгую валидацию.
- **Локации**: `shared/locations/<id>.json` (фон, проходимые зоны, препятствия, вход/выход, точки простоя и сбора).
  Новая локация = новый JSON + картинка фона, код менять не нужно. Список доступных — `locations` в конфиге;
  админ переключает активную в панели, выбор сохраняется в SQLite. При смене все присутствующие
  появляются у входа новой локации.

## Как это работает
- Первое сообщение → персонаж входит через точку входа и идёт на свободную точку; каждое сообщение
  продлевает присутствие; после `presence_ttl_min` молчания идёт к выходу.
- Облачка — очередь (до 3), длительность зависит от длины текста; текст рисуется на canvas.
- Теги (`@login` или reply) на персонажей, находящихся на сцене, создают связь на `tag_link_ttl_sec`;
  компоненты связности (≥2) — группа, участники встают по кругу лицом к центру. Перестроение групп
  не чаще `group_rebalance_sec`.
- Боты из `bots` — скин-робот.

## Статус этапов
- [x] 1. MVP  - [x] 2. Теги и группы  - [x] 3. Вход через Twitch, скины, SQLite
- [x] 4. Админ-панель  - [x] 5. Полировка (эмоуты, 7TV/BTTV, локации, деплой-конфиги)

Ассеты и лицензии — `ASSETS.md`.

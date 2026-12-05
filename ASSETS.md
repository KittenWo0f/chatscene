# Ассеты и лицензии

Все текущие графические ассеты — **плейсхолдеры, сгенерированные кодом** (`tools/gen-assets.mjs`),
сторонних материалов нет. Авторские права принадлежат владельцу репозитория.

| Файл | Источник | Лицензия |
|---|---|---|
| `client/public/locations/town/bg.png` | `tools/gen-assets.mjs` | собственная работа |
| `client/public/locations/park/bg.png` | `tools/gen-assets.mjs` | собственная работа |
| `client/public/skins/person1..4/sheet.png` | `tools/gen-assets.mjs` | собственная работа |
| `client/public/skins/robot/sheet.png` | `tools/gen-assets.mjs` | собственная работа |

## Замена своими спрайтами
Скин — папка `client/public/skins/<id>/` с `manifest.json` и спрайт-листом (формат —
`shared/src/skins.ts`: размер кадра, якорь «ног», строки анимаций `idle`/`walk`).
Добавьте `<id>` в `client/public/skins/index.json` и (для случайных скинов людей) в `skins.default`
серверного `config.yaml`. Код менять не нужно. Фон локации — `background` в `shared/locations/<id>.json`.

## Сторонние ассеты
Если будете использовать чужие, добавляйте сюда строку: файл, автор, ссылка, лицензия.

## Эмоуты
Картинки эмоутов Twitch, 7TV и BTTV загружаются браузером напрямую с их CDN во время работы и в
репозиторий не включаются; права на эмоуты принадлежат их авторам и платформам.

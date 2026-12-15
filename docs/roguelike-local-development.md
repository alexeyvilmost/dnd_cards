# Локальная разработка Bag of Holding на Windows

Из корня проекта в подготовленной среде выполните `node scripts/start-local.mjs`. Дождитесь сообщения о готовности и откройте [страницу входа](http://localhost:3001/login). Терминал можно закрыть.

| Задача | Команда |
| --- | --- |
| Запустить и проверить сервисы | `node scripts/start-local.mjs` |
| Проверить работающий стек | `node scripts/start-local.mjs status` |
| Остановить интерфейс, API и worker | `node scripts/start-local.mjs stop` |
| Запустить на другой локальной копии после остановки | `node scripts/start-local.mjs --database my_local_copy` |

Повторный запуск проверяет уже работающие процессы. После изменения Go, правил worker или приватной конфигурации выполните `stop`, затем запустите стек заново. Исходники интерфейса обновляет Vite. Для PowerShell 7 есть [обёртка](../scripts/start-local.ps1) с параметрами `-Action`, `-DatabaseName`, `-EnvironmentFile`, `-GoExecutable` и `-PgBin`.

## Подготовка локальной среды

1. Установите Node.js 24, Go 1.25, PostgreSQL 17 и Docker Desktop с Linux-контейнерами и Compose. Запустите Docker Desktop. После клонирования или изменения файлов зависимостей выполните `npm --prefix frontend ci --ignore-scripts`. Для набора `core` также выполните `npm --prefix campaigns ci --ignore-scripts --include=dev`.
2. Подготовьте существующий кластер PostgreSQL в `%LOCALAPPDATA%/dnd-cards-dev/postgres/data` и отдельную базу с каталогом. По умолчанию используется `handouts_local_20261023`. Запуск **применяет миграции API к выбранной локальной базе**. Он не создаёт, не загружает и не перезаписывает её из дампа. Для восстановления есть [отдельное руководство](backup-restore.md).
3. Вне репозитория подготовьте `%LOCALAPPDATA%/dnd-cards-dev/local-env.json` в UTF-8. Укажите в JSON-объекте строковые поля из таблицы. Для другого файла используйте `--env-file C:/private/local-env.json`.

| Поле | Что указать |
| --- | --- |
| `DATABASE_URL` | PostgreSQL URL с локальными учётными данными, хостом `127.0.0.1` или `localhost` и явным портом кластера, на рабочем компьютере `5434`. Допустим параметр `sslmode=disable`. Имя базы выбирается отдельно через `--database`. |
| `JWT_SECRET`, `RULES_WORKER_TOKEN` | Два независимых локальных секрета длиной от 32 символов каждый. |
| `ENCOUNTER_INVITE_SECRET` | Отдельный локальный секрет для приглашений, от 32 символов. При отсутствии используется ключ JWT. |
| `OAUTH_GOOGLE_CLIENT_ID`, `OAUTH_GOOGLE_CLIENT_SECRET`, `OAUTH_YANDEX_CLIENT_ID`, `OAUTH_YANDEX_CLIENT_SECRET` | Необязательные ключи локальных OAuth-приложений. Только для этих четырёх полей есть резервное чтение из корневого `.env`. |

Скрипт находит инструменты в `PATH` и в `%LOCALAPPDATA%/dnd-cards-dev/tools` по путям `go/bin` и `postgresql-17.11/pgsql/bin`. Для другой установки укажите `--go` с полным путём к `go.exe` и `--pg-bin` с каталогом `pg_ctl.exe` и `psql.exe`. Также поддерживаются `TEST_GO` и `TEST_PG_BIN`.

## Что проверяет запуск

- PostgreSQL при необходимости запускается на loopback. Скрипт получает фактический путь от `postgres -C data_directory` и сверяет его с `postmaster.pid` и результатом SQL вместе с адресом, портом и именем базы. Это учитывает перенаправление `%LOCALAPPDATA%` в приложениях Windows. На текущей машине сервер использует каталог `.local-postgres`. Не удаляйте его при очистке сборок.
- API на 8080 и worker на 8090 собираются из текущих исходников. Скрипт проверяет идентификаторы компонентов и сверяет хеш артефакта worker.
- Кампании на 8091 используют [свой Compose](../docker-compose.campaigns.yml) и постоянный том. При запуске контейнера скрипт задаёт адрес API `http://host.docker.internal:8080`. У уже работающего контейнера проверяет адрес и доступность авторизации. Для пересборки после изменений кампаний остановите их командой `docker compose -f docker-compose.campaigns.yml stop campaigns` и повторите общий запуск.
- Vite на 3001 стартует с `--config vite.config.ts --strictPort`. Интерфейс проксирует `/api` и `/campaigns-api`. Адрес входа, разрешённый Origin и возврат OAuth совпадают. У провайдера зарегистрируйте callback `http://localhost:8080/api/auth/oauth/google/callback` или `http://localhost:8080/api/auth/oauth/yandex/callback`.
- При новом запуске [проверка маршрутизации авторизации](../scripts/testing/check-local-auth-origin.mjs) тестирует редирект с 127.0.0.1 с сохранением пути и параметров, CORS и локальную часть OAuth. Для приёмки дополнительно войдите тестовой учётной записью через форму в чистом профиле, проверьте профиль и перезагрузите страницу. Реальный вход у внешнего провайдера проверяется отдельно.

## Диагностика

Сборки, журналы и список управляемых процессов находятся в `outputs/local-dev/`. При занятом порте проверьте его владельца через `Get-NetTCPConnection -State Listen -LocalPort 3001,8080,8090,8091`. Команда `stop` сверяет PID, путь к программе и время запуска. Она оставляет PostgreSQL, контейнер кампаний и их данные на месте. Не запускайте одновременно старые сценарии для отдельных сервисов на тех же портах. Отдельная среда кампаний с API на 8082 описана в [руководстве кампаний](../campaigns/README.md).

Каждый новый бой получает текущий артефакт worker. Уже начатый бой продолжает использовать свою сохранённую версию. Для приёмки новых правил создайте новый бой. Сохраняйте архивы `outputs/handouts-rules-artifacts/`. Журнал из `roguelike_combat_events` можно проверить командой `node frontend/worker/replay.mjs <journal.json> <archived-artifact.cjs>`. Журналы содержат приватную случайность и остаются вне Git.

Для проверок запускайте `node --test scripts/start-local.test.mjs`, `node scripts/testing/run.mjs --suite core` и [профильные наборы](testing-suites.md). Интеграционные тесты используют [одноразовый стек](../scripts/testing/README.md).

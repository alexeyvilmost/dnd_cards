# Постоянный тестовый стенд

Стенд доступен по адресу `http://192.168.1.3:3000/`. Compose-проект `dnd-cards-stand` изолирован от разработки и production. Единственный внешний порт принадлежит nginx. Он направляет запросы `/api/` в основное приложение, `/campaigns-api/` в «Кампании», остальные запросы в интерфейс. Настройки находятся в `infra/compose.stand.yml` и `infra/nginx.stand.conf`.

В режиме разработки Vite раздел «Кампании» включён по умолчанию. На стенде Compose задаёт `CAMPAIGNS_ENABLED=1` интерфейсу. В обычной установке без флага раздел скрыт. Для релизов `candidate-*` без явной настройки интерфейс проверяет доступность отдельно включённого сервиса по [процедуре выпуска](../DEPLOYMENT.md#отдельный-выпуск-кампаний). Значение `0` отключает и раздел, и проверку.

## Первый запуск

1. На компьютере `192.168.1.3` нужны SSH, Git и Docker Engine с Compose v2. Docker должен запускаться автоматически при загрузке компьютера. Порт 3000 открыть только для локальной сети; PostgreSQL, API и worker наружу не публикуются.
2. В отдельном каталоге стенда получить проверенный базовый commit и доставить проверенные изменения. Для сборки нужны также каталог `campaigns/` с `Dockerfile.dockerignore` и обе конфигурации стенда. Проверить `git rev-parse HEAD` и записать этот SHA в `infra/.env.local`.
3. Создать `infra/.env.local` с правами только для владельца. Обязательные поля: `STAND_DB_PASSWORD`, `STAND_JWT_SECRET`, `STAND_WORKER_TOKEN`, `STAND_SOURCE_COMMIT`. Каждый секрет — случайное значение не короче 32 байт. Не переносить production `DATABASE_URL`, JWT или ключи внешних сервисов. При необходимости отдельный тестовый OpenAI ключ задаётся как `STAND_OPENAI_API_KEY`.
4. Получить свежий согласованный `pg_dump --format=custom` актуальной БД, записать дату, источник и SHA-256. Снимок содержит приватные данные и остаётся вне Git. Передавать его только по SSH. Нельзя считать старый fixture или экспорт каталога актуальной полной БД.
5. В каталоге репозитория запустить только PostgreSQL: `docker compose --env-file infra/.env.local -f infra/compose.stand.yml up -d postgres`. Дождаться healthcheck, затем создать пустую БД из `template0`: `docker compose --env-file infra/.env.local -f infra/compose.stand.yml exec -T postgres createdb -U stand -T template0 dnd_cards`. Скопировать dump в контейнер `docker cp <путь-к-dump> dnd-cards-stand-postgres-1:/tmp/stand.dump`, восстановить `docker compose --env-file infra/.env.local -f infra/compose.stand.yml exec -T postgres pg_restore --exit-on-error --no-owner --no-privileges -U stand -d dnd_cards /tmp/stand.dump` и удалить временную копию dump из контейнера. Повторно не выполнять эти команды поверх рабочей БД.
6. Выполнить команды обновления и проверки ниже. При первом запуске «Кампании» создадут пустую базу SQLite и каталоги загрузок в собственном томе `campaigns_data`. Снимок PostgreSQL содержит учётные записи, данные кампаний хранятся отдельно. Сервис сверяет личную сессию через `http://backend:8080/api/auth/profile`. Ключ JWT и пароль PostgreSQL ему не передаются.

## Обновление после локальной проверки

До обновления существующего стенда сохранить резервную копию тестовой БД и данных кампаний вне Git. Для согласованного снимка тома `campaigns_data` на время его копирования остановить только `campaigns`, затем сразу запустить сервис. В снимок входят SQLite вместе с WAL и загруженные файлы. Сохранить также том `rules_artifacts` для воспроизведения прошлых боёв. Не применять `down -v` и не восстанавливать production dump поверх существующего тестового тома без отдельной процедуры с резервной копией и проверкой.

Доставить проверенные файлы. `STAND_SOURCE_COMMIT` и `releaseCommit` обозначают базовый commit. Для незакоммиченных изменений отдельно записать список файлов и контрольные суммы. `STAND_BIND_IP` по умолчанию равен `192.168.1.3` и задаёт одновременно интерфейс nginx и разрешённый Origin API. Вводить конкретный IP стенда. На этом HTTP-адресе использовать тестовый аккаунт с паролем. Внешний OAuth для него не настроен.

```sh
docker compose --env-file infra/.env.local -f infra/compose.stand.yml config --quiet
docker compose --env-file infra/.env.local -f infra/compose.stand.yml up -d --build --wait --wait-timeout 300
docker compose --env-file infra/.env.local -f infra/compose.stand.yml ps -a
```

При изменении `infra/nginx.stand.conf` после обновления пересоздать шлюз, чтобы nginx перечитал файл.

```sh
docker compose --env-file infra/.env.local -f infra/compose.stand.yml up -d --no-deps --force-recreate --wait gateway
```

## Проверки после запуска

1. Убедиться, что `postgres`, `rules-worker`, `backend`, `campaigns`, `frontend` и `gateway` имеют статус `healthy`. Одноразовый `worker-artifacts-init` завершается с кодом 0. Проверка worker запрашивает его внутренний `GET /health`, сверяет `releaseCommit` и наличие `artifactHash`.
2. Через адрес стенда проверить `GET /`, `GET /build-info.json` и `GET /api/health`. Сверить `component` и `releaseCommit` в ответах интерфейса и API. Для чтения PostgreSQL отдельно запросить `GET /api/cards?limit=1&fields=list` и проверить JSON с полями `cards` и `total`. Сам `/api/health` БД не запрашивает.
3. Проверить `GET /campaigns-api/health` с полями `service=campaigns`, `status=ok`. Без авторизации запрос `GET /campaigns-api/campaigns` должен вернуть 401. В чистом профиле войти через форму, проверить профиль и открыть `/campaigns`. Запрос списка кампаний должен вернуть 200 и массив. Перезагрузить страницу и убедиться, что вход и доступ к ранее созданным тестовым кампаниям сохранились. Не включать токены, пароли и тела приватных ответов в отчёт.

Если какая-либо проверка не прошла, восстановить работоспособность стенда или явно сообщить о блокировке.

`restart: unless-stopped` в Compose возвращает сервисы после перезагрузки при работающем Docker. На Windows Docker Desktop должен стартовать при входе пользователя; для стенда, который обязан работать до входа, нужен Docker Engine как системная служба на Linux. Коммит, push и TimeWeb выполняются только по отдельному запросу пользователя.

# Резервная копия кампаний и репетиция восстановления

Данные сервиса кампаний лежат в отдельном каталоге `CAMPAIGNS_DATA_DIR` (в контейнере `/data`). В него входят SQLite, оригиналы вложений, превью и тайлы карт. Копии PostgreSQL основного сайта не содержат этих данных. Локальные настройки браузера и комплекты раздаток у пользователей также не попадают в эту копию.

## Справочник CLI

Скрипт `campaigns/scripts/backup.mjs` автономен. Нужен Node.js 24.15 или новее в ветке 24. Проверено на 24.21.0 в Windows и Linux. Работает без npm-пакетов, сети, паролей и переменных окружения. В финальном образе campaigns доступен по пути `/app/backup.mjs`. Для прежних образов можно подключить файл скрипта из проверенного релиза только для чтения.

```text
node campaigns/scripts/backup.mjs --help
node campaigns/scripts/backup.mjs create --source DATA --destination NEW_BACKUP --offline
node campaigns/scripts/backup.mjs verify --source BACKUP --sha256 MANIFEST_SHA256
node campaigns/scripts/backup.mjs restore --source BACKUP --sha256 MANIFEST_SHA256 --destination NEW_DATA
```

| Команда | Вход | Результат |
| --- | --- | --- |
| `create` | Сервис остановлен, `--offline` подтверждает отсутствие записывающих процессов | В новом каталоге находятся `campaigns.sqlite`, `uploads/`, `manifest.json` |
| `verify` | Каталог резервной копии и независимо сохранённый SHA-256 манифеста | Повторная проверка содержимого без записи в копию |
| `restore` | Проверяемая резервная копия и тот же SHA-256 | Новая изолированная БД и медиа, проверенные после копирования |

Для `--destination` нужен **несуществующий** каталог вне исходного дерева. Его родитель должен существовать и быть доступен для записи. Скрипт отказывается перезаписывать даже пустой каталог. На ошибке может остаться новый каталог с маркером `.incomplete`. Его нельзя подключать к сервису. Повторять под новым именем. Путь источника можно монтировать только для чтения. Укажите обычный каталог со стабильным содержимым без символьных ссылок, junction и жёстких ссылок. Не используйте пересекающиеся bind-mount одного дерева под разными именами.

При успехе код выхода равен нулю, stdout содержит одну JSON-строку. Поля `ok`, `command`, `sha256`, `schema`, `counts`, `entries` описывают результат, версию схемы, количество записей в таблицах схемы и число элементов дерева включая каталоги. Значение `sha256` состоит из 64 шестнадцатеричных символов нижнего регистра и относится к точным байтам `manifest.json`. Сохраните его отдельно в защищённом журнале выпуска. При ошибке код выхода ненулевой, сообщение об ошибке идёт в stderr. Не используйте хеш, пересчитанный из проверяемой копии, как доверенный эталон.

## Самостоятельная выкладка кампаний рядом с основным сайтом

На Linux-хосте запускайте `campaigns/scripts/rollout.mjs` через установленный на самом хосте Node.js с правами на Docker, приватные каталоги и назначение владельца UID/GID 1000. Образ заранее скачивается по digest. Владелец данных внутри образа — `node`. Доступ к реестру из скрипта не требуется.

```bash
set -euo pipefail
umask 077
: "${SOURCE_COMMIT:?40 lowercase hex digits}"
: "${IMAGE_DIGEST:?ghcr.io/alexeyvilmost/dnd_cards/campaigns@sha256:...}"
: "${DEPLOYMENT_ID:?GitHub run ID}"
node campaigns/scripts/rollout.mjs deploy "$SOURCE_COMMIT" "$IMAGE_DIGEST" "$DEPLOYMENT_ID"
node campaigns/scripts/rollout.mjs verify "$SOURCE_COMMIT" "$IMAGE_DIGEST" "$DEPLOYMENT_ID"
```

При установке `SOURCE_COMMIT` совпадает с `manifest.releaseCommit` основного активного релиза и с меткой образа `org.opencontainers.image.revision`. В `IMAGE_DIGEST` передаётся полное имя с SHA-256, в `DEPLOYMENT_ID` — положительный десятичный номер запуска без ведущих нулей. Для последующей проверки `verify` берите параметры исходной успешной выкладки кампаний. Основное приложение к этому моменту уже может быть обновлено. Команда проверит статус основного релиза, готовность API, сеть и точное соответствие кампаний их собственной квитанции.

1. Скрипт занимает общую блокировку `/opt/bagofholding/deploy.lock`, проверяет `/opt/bagofholding/active.json`, состояние `bagofholding-backend-1` и сеть `bagofholding_edge`. Он отказывается работать при конфликте сетевых псевдонимов, идентификаторов контейнеров или источников записи в рабочий каталог. Политика свободного места для новой выкладки — три размера текущего каталога данных плюс 1,5 ГиБ. Автоматической очистки нет.
2. При первой установке сервис инициализирует пустую базу без сети. При обновлении скрипт останавливает только подтверждённый предыдущей квитанцией контейнер кампаний. До завершения обновления кампании временно недоступны. Сервисы основного сайта продолжают работать.
3. Новый образ делает холодную копию, сверяет контрольные суммы и восстанавливает копию в отдельный каталог. Репетиция проходит с `--network none` и `CAMPAIGNS_ENABLED=0`. Обязательны успешный ответ `/campaigns-api/health`, схема 4, исправная БД и HTTP 401 при анонимном запросе `/campaigns-api/campaigns`.
4. Скрипт ещё раз восстанавливает проверенную копию в новый постоянный каталог. Только после репетиции запускается `boh-campaigns-<deploymentId>` с псевдонимом `boh-campaigns`, внутренним портом 8090, `CAMPAIGNS_ENABLED=1`, `BAG_API_URL=http://backend:8080`, защищёнными cookie, лимитом вложений 512 МиБ и политикой перезапуска `unless-stopped`. Порты хоста не публикуются. После повторной проверки готовности и доступа обновляется квитанция. Настройки прокси и основного приложения скрипт не меняет.
5. `verify` повторно проверяет действующую квитанцию, историю, идентификатор образа и digest, состояние контейнера, его имя, окружение, путь данных, доступность API и SHA-256 снимка. Повторный `deploy` активной версии с теми же тремя параметрами выполняет проверку без остановки сервиса. Уже использованный номер другой или неудачной попытки повторно не используется.

В закрытом каталоге `/opt/bagofholding/campaign-service` находятся действующая квитанция `active.json` и история `history/<deploymentId>/`. В истории сохраняются намерение `intent.json`, отчёт `backup.json`, результат `rehearsal.json`, итоговая квитанция `receipt.json` или сведения о сбое `failure.json`. В подкаталоге `storage` остаются проверенная копия `snapshot`, данные репетиции `rehearsal` и рабочие данные `live`. Предыдущий контейнер после успешного обновления остаётся остановленным со своими данными. Копии на том же диске следует дополнительно сохранять в независимом защищённом хранилище.

При успехе stdout содержит JSON с `status: "active"`, идентификаторами образа, коммита, запуска и контейнера, `backup.sha256`, `restoreDrill: "passed"` и результатами проверок. При ошибке код выхода ненулевой. До записи активной квитанции скрипт пытается остановить и убрать только своего кандидата и запустить прежний контейнер на его прежних данных. Результат записывается в `failure.json` в поле `rollback`. При `manual-recovery-required`, аварийном завершении процесса или оставшейся блокировке сначала проверьте владельца блокировки, историю, последние данные обеих версий и фактические контейнеры. Не перезаписывайте каталоги и не выполняйте слепой повтор. Проверка уже завершённой выкладки не делает откат, так как после переключения могли появиться новые записи.

## Ручная копия отдельной установки Compose в Linux

Выполняйте из корня проверенного релиза на Docker-хосте. Сначала проверьте фактический контейнер, том, свободное место и UID владельца данных. Для standalone Compose имя проекта зависит от места запуска. Ниже `CID` берётся из действующего проекта, а том и образ определяются по контейнеру. Для другой конфигурации подставьте ID работающего контейнера campaigns. Команды не останавливают другие сервисы.

```bash
set -euo pipefail
umask 077
CID="$(docker compose -f docker-compose.campaigns.yml ps -q campaigns)"
test -n "$CID"
VOLUME="$(docker inspect --format '{{range .Mounts}}{{if eq .Destination "/data"}}{{.Name}}{{end}}{{end}}' "$CID")"
IMAGE="$(docker inspect --format '{{.Image}}' "$CID")"
test -n "$VOLUME"
docker volume inspect "$VOLUME" --format '{{.Name}} {{.Mountpoint}}'
docker ps --filter "volume=$VOLUME" --format '{{.ID}} {{.Names}}'
SCRIPT="$PWD/campaigns/scripts/backup.mjs"
test -f "$SCRIPT"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
ROOT=/srv/backups/campaigns
mkdir -p "$ROOT"
df -h "$ROOT"
```

Для копии и репетиции нужно свободное место минимум под два полных набора данных с запасом на WAL и временные файлы. Ниже используется учётная запись `node` из штатного образа и отдельный рабочий каталог выпуска. Пример предполагает, что администратор имеет права создавать каталоги и задавать владельца на хосте. При rootless Docker учитывайте сопоставление UID. В примере для извлечения хеша требуется `jq`.

```bash
command -v jq >/dev/null
WORK="$ROOT/$STAMP"
mkdir -m 700 "$WORK"
APP_UID="$(docker run --rm --network none --entrypoint id "$IMAGE" -u)"
APP_GID="$(docker run --rm --network none --entrypoint id "$IMAGE" -g)"
chown "$APP_UID:$APP_GID" "$WORK"
runner=(docker run --rm --network none --read-only --tmpfs /tmp:mode=1777
  --mount "type=bind,src=$SCRIPT,dst=/backup.mjs,readonly" --entrypoint node)

(
  trap 'docker start "$CID" >/dev/null' EXIT
  docker stop -t 60 "$CID" >/dev/null
  test -z "$(docker ps -q --filter "volume=$VOLUME")"
  "${runner[@]}" --mount "type=volume,src=$VOLUME,dst=/data,readonly" \
    --mount "type=bind,src=$WORK,dst=/work" "$IMAGE" /backup.mjs create \
    --source /data --destination /work/snapshot --offline
) > "$ROOT/$STAMP.create.json"
SHA="$(jq -er 'select(.ok == true) | .sha256' "$ROOT/$STAMP.create.json")"
printf '%s\n' "$SHA"

"${runner[@]}" --mount "type=bind,src=$WORK/snapshot,dst=/snapshot,readonly" \
  "$IMAGE" /backup.mjs verify --source /snapshot --sha256 "$SHA"
"${runner[@]}" --mount "type=bind,src=$WORK/snapshot,dst=/snapshot,readonly" \
  --mount "type=bind,src=$WORK,dst=/work" "$IMAGE" /backup.mjs restore \
  --source /snapshot --sha256 "$SHA" --destination /work/rehearsal
```

Пример запускает исходный контейнер обратно сразу после снятия копии, в том числе при ошибке. Убедитесь, что исходный контейнер снова healthy. Для релиза без потери новых записей на время финального переключения закройте запись и снимите финальную копию тем же способом. Если остальные процессы пишут в этот том, остановите их до запуска `create`. Флаг `--offline` сам ничего не останавливает. Сохраняйте резервные копии вне репозитория и образов, в закрытом хранилище с независимым шифрованным дубликатом. Манифест содержит пути к медиа и хеши, сама копия включает приватные страницы, историю и данные общего доступа.

## Проверка миграции на репетиции

Сравните `sha256`, `schema` и все `counts` трёх отчётов. Перед запуском нового образа можно проверить миграцию только на восстановленном каталоге. Укажите проверенный образ кандидата по его фактическому ID. Контейнер ниже изолирован от сети хоста и не публикует порты.

```bash
: "${CANDIDATE_IMAGE:?set the candidate campaigns image ID}"
PROBE="$(docker run -d --network none --mount "type=bind,src=$WORK/rehearsal,dst=/data" "$CANDIDATE_IMAGE")"
(
  trap 'docker rm -f "$PROBE" >/dev/null' EXIT
  docker exec "$PROBE" node -e '
    (async () => {
      for (let i=0; i<30; i++) {
        const h = await fetch("http://127.0.0.1:8090/campaigns-api/health").then(r=>r.json()).catch(()=>null);
        if (h?.status === "ok" && h.service === "campaigns" && h.schema === 4) {
          console.log(JSON.stringify(h));
          return;
        }
        await new Promise(resolve=>setTimeout(resolve,1000));
      }
      process.exitCode = 1;
    })()'
)
```

Для реального восстановления используйте ещё один новый каталог или новый том с подкаталогом данных и явным `CAMPAIGNS_DATA_DIR`. Остановите campaigns и переключите его монтирование на свежую проверенную копию. Сохраните прежний том для отката. Каталог репетиции после запуска кандидата уже может содержать миграции. Не подключайте к нему старый образ без проверки совместимости.

## Что проверяет скрипт

- Исходная БД открывается только как файл для чтения. Копируются основная БД и имеющийся WAL. SQLite на копии перестраивает индекс SHM и выполняет checkpoint. База в архиве самодостаточна. При запуске сервис возвращается в WAL.
- Копируется всё дерево `uploads/`, включая исторические вложения. Временный каталог `incoming/` исключён. Изменения размера, структуры и времени изменения файлов при снятии копии прерывают операцию.
- Для каждого файла проверяется SHA-256. Проверяются точный состав архива, `integrity_check`, `foreign_key_check`, схема 1–4, таблицы campaigns, files, versions, shares, rolls и, начиная с версии 4, share_fog, соответствие размеров оригиналов, наличие превью и всех ожидаемых тайлов. Содержимое медиа не декодируется. Контрольные суммы выявляют изменения после создания копии.
- Исходные данные не изменяются. Скрипт не выполняет миграций приложения, не запускает сервис и не удаляет архивы.

## Тесты без рабочих данных

```bash
node --test campaigns/test/backup.test.mjs campaigns/test/rollout.test.mjs
docker run --rm --network none --read-only --tmpfs /tmp:mode=1777,size=128m \
  --mount "type=bind,src=$PWD/campaigns/test/backup.test.mjs,dst=/qa/test/backup.test.mjs,readonly" \
  --mount "type=bind,src=$PWD/campaigns/scripts/backup.mjs,dst=/qa/scripts/backup.mjs,readonly" \
  --mount "type=bind,src=$PWD/campaigns/src/store.mjs,dst=/qa/src/store.mjs,readonly" \
  --entrypoint node dnd_cards-campaigns:latest --test /qa/test/backup.test.mjs
```

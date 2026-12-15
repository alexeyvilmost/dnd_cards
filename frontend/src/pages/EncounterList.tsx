/** Список онлайн-боёв + создание нового. Открытие боя — общий realtime-стол (/encounter/:id). */
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ApiRequestError, formatRequestError } from '../api/client';
import { readPersistedAuthToken } from '../api/authSession';
import { newRequestId } from '../api/requestId';
import { encountersApi, isEncounterCreationId } from '../battle/encountersApi';
import type { Encounter } from '../battle/encounterTypes';
import { useAuth } from '../contexts/AuthContext';
import { sha256String } from '../rules-core/determinism';

const errorStyle = {
  borderLeft: '3px solid #c37650', background: 'var(--site-panel-raised)', color: 'var(--site-text)',
  borderRadius: 6, padding: '10px 14px', overflowWrap: 'anywhere',
} as const;

// Each tab keeps only opaque account/title fingerprints and UUIDs. The memory
// fallback survives page navigation if the browser blocks sessionStorage.
const memory = new Map<string, string>();
function pendingCreations(prefix: string): Map<string, string> {
  const pending = new Map<string, string>();
  try {
    for (const key of Object.keys(sessionStorage)) {
      if (!key.startsWith(prefix)) continue;
      const id = sessionStorage.getItem(key);
      if (isEncounterCreationId(id)) pending.set(key, id);
    }
  } catch { /* Storage is optional. */ }
  for (const [key, id] of memory) if (key.startsWith(prefix)) pending.set(key, id);
  return pending;
}

function remember(key: string, id: string | null) {
  if (id) memory.set(key, id);
  else memory.delete(key);
  try {
    if (id) sessionStorage.setItem(key, id);
    else sessionStorage.removeItem(key);
  } catch { /* In-memory retries remain safe for this tab. */ }
}

export default function EncounterList() {
  const { user, token } = useAuth();
  return user ? <AccountEncounters key={user.id} accountId={user.id} token={token} /> : null;
}

function AccountEncounters({ accountId, token }: { accountId: string; token: string | null }) {
  const [encs, setEncs] = useState<Encounter[] | null>(null);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const posting = useRef(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [createError, setCreateError] = useState<string | null>(null);
  const prefix = `encounter:create:${sha256String(accountId)}:`;
  const [pending, setPending] = useState(() => pendingCreations(prefix));
  const [attempt, setAttempt] = useState(0);
  const navigate = useNavigate();
  const title = name.trim() || 'Новый бой';
  const key = prefix + sha256String(JSON.stringify([accountId, title]));
  const retryId = pending.get(key);
  const canCreate = encs !== null && !busy;

  const reload = () => {
    setLoadError(null);
    setEncs(null);
    setAttempt((n) => n + 1);
  };
  useEffect(() => {
    let active = true;
    encountersApi.list().then((items) => {
      if (active) setEncs(items);
    }).catch((error) => {
      if (active) setLoadError(formatRequestError('Не удалось загрузить список боёв.', error));
    });
    return () => { active = false; posting.current = false; };
  }, [attempt]);

  const create = async () => {
    if (!canCreate || posting.current) return;
    if (token !== readPersistedAuthToken()) {
      setCreateError('Аккаунт изменился. Обновите страницу перед созданием боя.');
      return;
    }
    posting.current = true;
    setBusy(true);
    setCreateError(null);
    const creationId = retryId ?? newRequestId();
    remember(key, creationId);
    const clearPending = () => {
      remember(key, null);
      setPending((prev) => { const next = new Map(prev); next.delete(key); return next; });
    };
    try {
      const enc = await encountersApi.create(title, creationId);
      if (!posting.current || token !== readPersistedAuthToken()) return;
      clearPending();
      navigate(`/encounter/${enc.id}`);
    } catch (error) {
      if (!posting.current) return;
      if (error instanceof ApiRequestError && error.status && error.status < 500 && error.status !== 408) {
        const conflict = error.status === 409 && error.code === 'encounter_creation_conflict';
        const deleted = error.status === 410 && error.code === 'encounter_deleted';
        if (!retryId || conflict || deleted) clearPending();
        const message = conflict ? 'Этот запрос относится к другому бою. Следующая попытка создаст новый бой.'
          : deleted ? 'Созданный бой уже удалён. Можно создать новый бой.'
          : error.status === 404 || error.status === 405 ? 'Сервер пока не поддерживает безопасное создание боя.'
          : error.message;
        setCreateError(formatRequestError(message, error));
      } else {
        setCreateError(formatRequestError('Не удалось подтвердить создание боя.', error));
        setPending((prev) => new Map(prev).set(key, creationId));
        reload();
      }
    } finally {
      posting.current = false;
      setBusy(false);
    }
  };

  return (
    <div className="site-surface" style={{ maxWidth: 820, margin: '0 auto', padding: 28 }}>
      <h1 className="site-heading" style={{ fontSize: 32 }}>Онлайн-бои</h1>
      <p style={{ color: '#a99f8b', fontSize: 14 }}>
        Общий стол боя в реальном времени: изменения видны всем участникам на разных устройствах без обновления страницы.
      </p>
      <div style={{ display: 'flex', gap: 8, margin: '12px 0 20px' }}>
        <input disabled={busy} value={name} onChange={(e) => setName(e.target.value)} placeholder="Название боя"
          className="site-control" style={{ flex: 1, minWidth: 0, padding: '8px 10px' }} />
        <button onClick={create} disabled={!canCreate} className="site-button site-button-primary">
          {busy ? 'Отправляем…' : retryId ? 'Повторить запрос' : 'Создать бой'}
        </button>
      </div>
      {createError && <p role="alert" style={errorStyle}>{createError}</p>}
      {!busy && pending.size > 0 && <p role="status">
        {retryId ? 'Можно безопасно повторить запрос. Если бой уже создан, он откроется без дубликата.'
          : 'Есть неподтверждённое создание боя. Для повтора введите прежнее название. Другое название создаст новый бой.'}
      </p>}
      {loadError && <p role="alert" style={errorStyle}>{loadError}</p>}
      {(loadError || (createError && encs)) && <button className="site-button" onClick={reload}>Обновить список</button>}
      {encs === null ? !loadError && <p role="status" style={{ color: '#a99f8b' }}>Загрузка…</p> : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {encs.map((e) => (
            <Link key={e.id} to={`/encounter/${e.id}`} style={{
              display: 'flex', justifyContent: 'space-between', padding: '10px 12px', borderRadius: 8,
              border: '1px solid var(--site-line)', background: 'var(--site-bg)', color: 'var(--site-text)', textDecoration: 'none',
            }}>
              <span>{e.name}</span>
              <span style={{ color: '#a99f8b', fontSize: 13 }}>{(e.state?.combatants?.length ?? 0)} участн. · раунд {e.state?.round ?? 1}</span>
            </Link>
          ))}
          {encs.length === 0 && <p style={{ color: '#a99f8b' }}>Боёв пока нет — создайте первый.</p>}
        </div>
      )}
    </div>
  );
}

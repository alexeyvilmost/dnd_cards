import { newRequestId } from '../api/requestId';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Dices, LockKeyhole } from 'lucide-react';
import { CampaignError, campaignsApi } from './api';
import type { SessionRoll } from './types';

type Pending = { id: string; formula: string; shared: boolean };
function readPending(key: string): Pending | undefined {
  try {
    const data = JSON.parse(sessionStorage.getItem(key) || 'null');
    if (typeof data?.id === 'string' && typeof data.formula === 'string' && typeof data.shared === 'boolean') return data;
  } catch { /* A tab may have session storage disabled. */ }
}

export default function SessionRolls({ scope, fileId, guest }: { scope: string; fileId: string; guest: boolean }) {
  const key = `campaign-pending-roll:${scope}:${fileId}`;
  const [pending, setPending] = useState<Pending | undefined>(() => readPending(key));
  const [formula, setFormula] = useState(pending?.formula ?? '1к20');
  const [shared, setShared] = useState(pending?.shared ?? guest);
  const [rolls, setRolls] = useState<SessionRoll[]>([]);
  const [error, setError] = useState('');
  const [offline, setOffline] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const inFlight = useRef(false);
  useEffect(() => {
    let active = true;
    let timer: number;
    async function update() {
      try {
        const values = await campaignsApi.sessionRolls(scope, fileId);
        if (active) { setRolls(values); setOffline(false); }
      } catch {
        if (active) { setOffline(true); if (guest) setRolls([]); }
      }
      if (active) timer = window.setTimeout(() => void update(), 7500);
    }
    void update();
    return () => { active = false; clearTimeout(timer); };
  }, [scope, fileId, guest, refresh]);
  function remember(command?: Pending) {
    setPending(command);
    try {
      if (command) sessionStorage.setItem(key, JSON.stringify(command));
      else sessionStorage.removeItem(key);
    } catch { /* Keep the same command in memory while this tab is open. */ }
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (inFlight.current) return;
    const command = pending ?? { id: newRequestId(), formula: formula.trim(), shared };
    inFlight.current = true;
    setBusy(true); setError(''); remember(command);
    try {
      await campaignsApi.roll(scope, fileId, command.formula, command.id, command.shared);
      remember(); setRefresh(value => value + 1);
    } catch (reason) {
      if (reason instanceof CampaignError && reason.status >= 400 && reason.status < 500) remember();
      setError(reason instanceof Error ? reason.message : 'Не удалось получить результат броска.');
    } finally { setBusy(false); inFlight.current = false; }
  }
  return <section className="campaign-session-block">
    <h2><Dices size={19} />Броски за столом</h2>
    <form onSubmit={event => void submit(event)}>
      <div className="campaign-session-line">
        <input aria-label="Формула броска" value={formula} maxLength={120} required disabled={!!pending}
          onChange={event => setFormula(event.target.value)} />
        <button disabled={busy || !formula.trim()}>{busy ? 'Бросаем…' : pending ? 'Узнать результат' : 'Бросить'}</button>
      </div>
      {guest ? <p className="campaign-muted">Ваш бросок виден всем за столом.</p>
        : <label className="campaign-check"><input type="checkbox" checked={shared} disabled={!!pending}
          onChange={event => setShared(event.target.checked)} />Показать бросок игрокам</label>}
      {error && <p role="alert">{error}</p>}
      {pending && !busy && <p role="status">Бросок не подтверждён. Повторный запрос вернёт тот же результат.</p>}
    </form>
    {offline && <p role="status">Журнал недоступен. Повторяем подключение…</p>}
    <ol className="campaign-session-rolls">{rolls.filter(row => !guest || row.shared).map(row =>
      <li key={row.id}><span>{!row.shared && <LockKeyhole size={13} aria-label="Только мастер" />}
        {row.author === 'gm' ? 'Мастер' : 'Игрок'} · {new Date(row.created_at).toLocaleTimeString('ru-RU')}</span>
        <span>{row.formula} = <strong>{row.total}</strong></span></li>)}</ol>
  </section>;
}

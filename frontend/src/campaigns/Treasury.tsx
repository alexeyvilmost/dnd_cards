import { useEffect, useState } from 'react';
import { Coins, PackageOpen, Plus, X } from 'lucide-react';
import { cardsApi } from '../api/client';
import { ReferenceItem } from '../components/EntityReferences';
import type { CampaignFile, TreasuryContent } from './types';

const COINS = { pp: 'Платиновые', gp: 'Золотые', ep: 'Электрум', sp: 'Серебряные', cp: 'Медные' };
const maximum = 999999999;

function Quantity({ label, value, minimum, onChange }: { label: string; value: number; minimum: number; onChange: (value: number) => void }) {
  const [empty, setEmpty] = useState(false);
  return <input type="number" aria-label={label} min={minimum} max={maximum} step={1} value={empty ? '' : value}
    onBlur={() => setEmpty(false)} onChange={event => {
      const { valueAsNumber, value } = event.target;
      setEmpty(!value);
      if (!value) onChange(minimum);
      else if (Number.isInteger(valueAsNumber)) onChange(Math.min(maximum, Math.max(minimum, valueAsNumber)));
    }} />;
}

export default function Treasury({ file, editing, onChange }: {
  file: CampaignFile; editing: boolean; onChange: (file: CampaignFile) => void;
}) {
  const coins = file.content.coins ?? { cp: 0, sp: 0, ep: 0, gp: 0, pp: 0 };
  const items = file.content.items ?? [];
  const patch = (change: Partial<TreasuryContent>) => onChange({ ...file, content: { coins, items, ...change } });
  const [query, setQuery] = useState('');
  const [candidates, setCandidates] = useState<string[]>([]);
  const [status, setStatus] = useState('');
  useEffect(() => {
    setCandidates([]); setStatus('');
    if (!editing || !query.trim()) return;
    let active = true;
    setStatus('Поиск…');
    const timer = setTimeout(() => {
      void cardsApi.getCards({ search: query.trim(), fields: 'list', limit: 10, exclude_template_only: true }).then(result => {
        if (!active) return;
        setCandidates(result.cards.map(item => item.id));
        setStatus(result.cards.length ? '' : 'Предметы не найдены');
      }).catch(() => { if (active) setStatus('Библиотека недоступна. Повторите поиск позже.'); });
    }, 300);
    return () => { active = false; clearTimeout(timer); };
  }, [editing, query]);
  function amount(id: string, quantity: number) {
    patch({ items: items.map(item => item.id === id ? { id, quantity } : item) });
  }
  const card = (id: string) => <ReferenceItem compact reference={{ entity_type: 'card', entity_id: id, paths: [] }} />;
  return <section className="campaign-session campaign-treasury">
    <div className="campaign-session-block">
      <h2><Coins size={19} />Казна</h2>
      <div className="campaign-treasury-coins">{(Object.keys(COINS) as (keyof typeof COINS)[]).map(key =>
        <label key={key}>{COINS[key]}{editing
          ? <Quantity label={COINS[key]} minimum={0} value={coins[key]} onChange={value => patch({ coins: { ...coins, [key]: value } })} />
          : <strong>{coins[key].toLocaleString('ru-RU')}</strong>}</label>)}</div>
    </div>
    <div className="campaign-session-block">
      <h2><PackageOpen size={19} />Общий инвентарь · {items.length}</h2>
      <p className="campaign-muted">Содержимое казны учитывается отдельно от личных листов героев.</p>
      {editing && <>
        <label>Добавить предмет из библиотеки<input type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder="Название предмета" /></label>
        {status && <p role="status">{status}</p>}
        {candidates.length > 0 && <div className="campaign-reference-results">{candidates.map(id => {
          const current = items.find(row => row.id === id);
          return <div key={id}>{card(id)}
            <button disabled={current ? current.quantity >= maximum : items.length >= 100} onClick={() => {
              if (current) amount(id, current.quantity + 1);
              else patch({ items: [...items, { id, quantity: 1 }] });
              setQuery('');
            }}><Plus size={14} />{current ? 'Ещё один' : 'Добавить'}</button>
          </div>;
        })}</div>}
      </>}
      {items.map(({ id, quantity }, index) => <div key={id} className="campaign-session-entry">
        <div className="campaign-entity">{card(id)}</div>
        {editing ? <><div className="campaign-treasury-count"><Quantity label={`Количество · строка ${index + 1}`}
          minimum={1} value={quantity} onChange={value => amount(id, value)} /></div>
          <button aria-label={`Убрать предмет · строка ${index + 1}`} onClick={() => patch({ items: items.filter(item => item.id !== id) })}><X size={15} /></button></>
          : <strong>× {quantity}</strong>}
      </div>)}
      {!items.length && <p className="campaign-muted">В инвентаре пока пусто.</p>}
    </div>
  </section>;
}

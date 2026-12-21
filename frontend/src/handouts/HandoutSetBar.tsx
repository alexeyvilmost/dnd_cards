import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { FolderOpen, Pencil, Presentation, Save, Trash2 } from 'lucide-react';
import { newRequestId } from '../api/requestId';
import PrivateCopy from '../components/PrivateCopy';
import type { HandoutRecord } from './model';
import { loadHandoutSet, readHandoutSets, writeHandoutSets } from './sets';

type Props = {
  userId?: string;
  rows: HandoutRecord[];
  copies: Record<string, number>;
  onLoad: (rows: HandoutRecord[], copies: Record<string, number>) => void;
  onShow: () => void;
  onBusy: (busy: boolean) => void;
};

function initialSets(userId?: string) {
  try { return { sets: userId ? readHandoutSets(userId) : [], error: '' }; }
  catch (error) { return { sets: [], error: (error as Error).message }; }
}

export default function HandoutSetBar({ userId, rows, copies, onLoad, onShow, onBusy }: Props) {
  const [params, setParams] = useSearchParams();
  const requested = params.get('set');
  const [initial] = useState(() => initialSets(userId));
  const [sets, setSets] = useState(initial.sets);
  const [activeId, setActiveId] = useState('');
  const [opening, setOpening] = useState('');
  const [retry, setRetry] = useState(0);
  const [editing, setEditing] = useState<'new' | 'update' | null>(null);
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [missing, setMissing] = useState(0);
  const active = sets.find(set => set.id === activeId);
  const items = rows.map(row => ({ id: row.id, copies: copies[row.id] ?? 1 }));
  const changed = active ? JSON.stringify(active.items) !== JSON.stringify(items) : items.length > 0;
  const opened = useRef('');

  // Session links request a set once. Filter edits and changing copy counts must not reload it.
  useEffect(() => {
    if (!requested || !userId || initial.error || requested === opened.current) return;
    const set = sets.find(item => item.id === requested);
    if (!set) {
      // A bulk export from a collection can create a set while this library is still mounted.
      const refreshed = initialSets(userId);
      if (refreshed.sets.some(item => item.id === requested)) setSets(refreshed.sets);
      else setError(refreshed.error || 'Комплект не найден для этого аккаунта в данном браузере.');
      return;
    }
    const controller = new AbortController();
    setOpening(requested); onBusy(true); setError('');
    void loadHandoutSet(set, userId, controller.signal).then(result => {
      if (controller.signal.aborted) return;
      opened.current = requested;
      setActiveId(requested); setMissing(result.missing);
      setEditing(null); onLoad(result.rows, result.copies);
    }).catch(cause => {
      if (!controller.signal.aborted) setError(cause.message);
    }).finally(() => {
      if (!controller.signal.aborted) { setOpening(''); onBusy(false); }
    });
    return () => { controller.abort(); setOpening(''); onBusy(false); };
  }, [requested, sets, initial.error, userId, onLoad, onBusy, retry]);

  const linkSet = (id: string) => setParams(previous => {
    const next = new URLSearchParams(previous);
    if (id) next.set('set', id); else next.delete('set');
    return next;
  }, { replace: true });

  const select = (id: string) => {
    if (changed && !confirm('Заменить текущий выбор? Несохранённые изменения будут потеряны.')) return;
    setEditing(null); setError('');
    if (!id) {
      setActiveId(''); setMissing(0); opened.current = ''; onLoad([], {});
    }
    linkSet(id);
  };

  const edit = (mode: 'new' | 'update') => {
    setName(mode === 'update' && active ? active.name : '');
    setEditing(mode); setError('');
  };
  const save = () => {
    if (!userId || !name.trim() || !items.length) return;
    const update = editing === 'update' && active;
    if (update && missing && !confirm('При сохранении недоступные карточки будут исключены из комплекта. Продолжить?')) return;
    try {
      const id = update ? update.id : newRequestId();
      const set = { id, name, items };
      setSets(writeHandoutSets(userId, sets, update ? sets.map(item => item.id === id ? set : item) : [...sets, set]));
      opened.current = id; setActiveId(id); setMissing(0); linkSet(id);
      setEditing(null); setError('');
    } catch (cause) { setError((cause as Error).message); }
  };
  const remove = () => {
    if (!userId || !active || !confirm(`Удалить комплект «${active.name}»? Сами раздатки останутся в библиотеке.`)) return;
    try {
      setSets(writeHandoutSets(userId, sets, sets.filter(set => set.id !== active.id)));
      setActiveId(''); setMissing(0); opened.current = ''; linkSet(''); setError('');
    } catch (cause) { setError((cause as Error).message); }
  };

  if (!userId && !rows.length && !requested) return null;
  return <section className="h-set-bar" aria-label="Комплекты раздаток">
    {userId && !initial.error && !editing && <div className="h-set-bar__tools">
      <label><FolderOpen size={18} aria-hidden />Комплект
        <select aria-label="Комплект" value={opening || activeId} onChange={event => select(event.target.value)} disabled={!!opening}>
          <option value="">Новый комплект</option>
          {sets.map(set => <option key={set.id} value={set.id}>{set.name}</option>)}
        </select>
      </label>
      {active && <button className="library-chrome-button" disabled={!!opening || !items.length} onClick={() => edit('update')}>
        {changed ? <><Save size={16} aria-hidden />Сохранить изменения</> : <><Pencil size={16} aria-hidden />Переименовать</>}
      </button>}
      {!!items.length && <button className="library-chrome-button" disabled={!!opening} onClick={() => edit('new')}>
        {active ? 'Сохранить как…' : 'Сохранить комплект'}
      </button>}
      {active && <button className="library-chrome-button" aria-label="Удалить комплект" disabled={!!opening} onClick={remove}><Trash2 size={17} aria-hidden /></button>}
      <PrivateCopy ownerId={userId} scope="self" kind="handouts" disabled={!!opening}
        read={() => ({sets: readHandoutSets(userId)})} beforeRestore={() => JSON.stringify(readHandoutSets(userId))}
        restore={doc => {
          setSets(writeHandoutSets(userId, sets, (doc as {sets: typeof sets}).sets));
          setActiveId(''); opened.current = ''; setMissing(0); setError(''); linkSet('');
        }} />
    </div>}
    {editing && <form className="h-set-bar__tools" onSubmit={event => { event.preventDefault(); save(); }}>
      <input autoFocus aria-label="Название комплекта" placeholder="Название комплекта" value={name} onChange={e => setName(e.target.value)} maxLength={100} />
      <button className="library-chrome-button library-chrome-button--primary" disabled={!items.length || !name.trim()}>Сохранить</button>
      <button type="button" className="library-chrome-button" onClick={() => { setEditing(null); setError(''); }}>Отмена</button>
    </form>}
    {!!items.length && <button className="library-chrome-button" disabled={!!opening} onClick={onShow}><Presentation size={17} aria-hidden />Показать игрокам</button>}
    <span className="h-set-bar__note" role="status">{opening ? 'Загрузка комплекта…' : !userId
      ? 'Войдите в аккаунт, чтобы открыть или сохранить комплект.'
      : 'Число копий меняется перед печатью. Для переноса комплектов используйте копию в аккаунте.'}</span>
    {!!missing && <span className="h-set-bar__note" role="alert">Недоступно раздаток — {missing}. Они исключены из показа и печати. Исходный комплект сохранён.</span>}
    {(initial.error || error) && <span className="h-set-bar__note" role="alert">{initial.error || error}</span>}
    {error && requested && requested !== opened.current && sets.some(set => set.id === requested) &&
      <button className="library-chrome-button" onClick={() => setRetry(value => value + 1)}>Повторить загрузку</button>}
  </section>;
}

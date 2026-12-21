import { createContext, lazy, Suspense, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { BookmarkPlus, Check, FolderPlus, ListFilter, Pencil, Star, Trash2, X } from 'lucide-react';
import { Link } from 'react-router-dom';
import { newRequestId } from '../../api/requestId';
import DialogShell from '../DialogShell';
import PrivateCopy from '../PrivateCopy';
import { LIBRARY_CATALOG, type LibrarySection } from './libraryCatalog';
import {
  filterQuery, libraryFilterPath, readWorkspace, refKey, toggleRef, workspaceKey, writeWorkspace,
  type LibraryRef, type Workspace,
} from './workspaceData';
import '../../contexts/DiceDialog.css';
import './LibraryWorkspace.css';

const Entries = lazy(() => import('./WorkspaceEntries'));
const empty: Workspace = { favorites: [], collections: [], filters: [] };
// The library spans several routes. Remember the target while navigating between them in this tab.
const currentTargets = new Map<string, string>();
const unavailable = 'Личные подборки недоступны. Проверьте доступ к хранилищу браузера.';
const load = (id: string) => {
  try { return { data: readWorkspace(id), issue: '' }; }
  catch { return { data: empty, issue: unavailable }; }
};

type Selection = {
  kind: LibrarySection;
  target: string;
  has: (ref: LibraryRef) => boolean;
  toggle: (ref: LibraryRef) => void;
};
const WorkspaceContext = createContext<Selection | null>(null);

// Keep the bookmark a sibling of the canonical button or link, never a nested control.
export function LibraryBookmark({ id, name, children }: { id: string; name: string; children?: ReactNode }) {
  const selection = useContext(WorkspaceContext);
  if (!selection) return <>{children}</>;
  const ref = { kind: selection.kind, id };
  const saved = selection.has(ref);
  const Icon = selection.target === 'Избранное' ? Star : saved ? Check : BookmarkPlus;
  const button = <button type="button" className="library-bookmark" aria-pressed={saved}
    aria-label={saved ? `Убрать «${name}» из «${selection.target}»` : `Добавить «${name}» в «${selection.target}»`}
    onClick={event => { event.stopPropagation(); selection.toggle(ref); }}>
    <Icon size={16} aria-hidden fill={saved && Icon === Star ? 'currentColor' : 'none'} />
  </button>;
  return children ? <div className="library-bookmark-wrap">{children}{button}</div> : button;
}

type Props = { userId?: string; kind: LibrarySection; params: URLSearchParams; children: ReactNode };
export default function LibraryWorkspace({ userId, children, ...props }: Props) {
  return userId ? <PersonalLibrary key={userId} userId={userId} {...props}>{children}</PersonalLibrary> : <>{children}</>;
}

function PersonalLibrary({ userId, kind, params, children }: Props & { userId: string }) {
  const [stored, setStored] = useState(() => load(userId));
  const { data, issue } = stored;
  const [target, setTarget] = useState(() => currentTargets.get(userId) ?? '');
  const [panel, setPanel] = useState<'entries' | 'filters' | 'create' | 'rename' | null>(null);
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const collection = data.collections.find(item => item.id === target);
  useEffect(() => {
    if (collection) currentTargets.set(userId, collection.id);
    else currentTargets.delete(userId);
  }, [collection, userId]);
  const current = collection?.entries ?? data.favorites;
  const keys = useMemo(() => new Set(current.map(refKey)), [current]);
  const label = collection?.name ?? 'Избранное';
  const close = () => { if (!busy) { setPanel(null); setError(''); setName(''); } };
  useEffect(() => {
    const update = (event: StorageEvent) => {
      if (event.key === workspaceKey(userId) || !event.key) setStored(load(userId));
    };
    window.addEventListener('storage', update);
    return () => window.removeEventListener('storage', update);
  }, [userId]);

  const save = (next: Workspace) => {
    try {
      setStored({ data: writeWorkspace(userId, data, next), issue: '' });
      setError('');
      return true;
    } catch (reason) {
      setError(reason instanceof Error && !(reason instanceof DOMException) && !(reason instanceof SyntaxError) ? reason.message : unavailable);
      return false;
    }
  };
  const toggle = (entry: LibraryRef) => {
    const entries = toggleRef(current, entry);
    if (collection) save({ ...data, collections: data.collections.map(item => item.id === target ? { ...item, entries } : item) });
    else save({ ...data, favorites: entries });
  };
  const submit = () => {
    const value = name.trim();
    if (!value) return;
    if (panel === 'filters') {
      const filter = { id: newRequestId(), name: value, kind, query: filterQuery(kind, params) };
      if (data.filters.some(item => item.kind === kind && item.name.toLowerCase() === value.toLowerCase())) {
        setError('В этом разделе уже есть фильтр с таким названием.'); return;
      }
      if (save({ ...data, filters: [...data.filters, filter] })) setName('');
      return;
    }
    if (value.toLowerCase() === 'избранное' || data.collections.some(item =>
      (panel !== 'rename' || item.id !== target) && item.name.toLowerCase() === value.toLowerCase())) {
      setError('Коллекция с таким названием уже есть.'); return;
    }
    const id = panel === 'rename' && collection ? collection.id : newRequestId();
    const next = panel === 'rename' ? data.collections.map(item => item.id === id ? { ...item, name: value } : item)
      : [...data.collections, { id, name: value, entries: [] }];
    if (save({ ...data, collections: next })) { setTarget(id); close(); }
  };
  const removeCollection = () => {
    if (!collection || !confirm(`Удалить коллекцию «${label}»? Все записи останутся в библиотеке.`)) return;
    if (save({ ...data, collections: data.collections.filter(item => item.id !== target) })) { setTarget(''); close(); }
  };
  const heading = panel === 'entries' ? label : panel === 'filters' ? 'Сохранённые фильтры' : panel === 'rename' ? 'Переименовать коллекцию' : 'Новая коллекция';
  const nameLabel = panel === 'filters' ? 'Название фильтра' : 'Название коллекции';
  const sectionName = LIBRARY_CATALOG.find(item => item.id === kind)?.label;
  return <WorkspaceContext.Provider value={issue ? null : { kind, target: label, has: ref => keys.has(refKey(ref)), toggle }}>
    {issue ? <p role="alert">{issue}</p> : <div className="library-personal" role="group" aria-label="Личная библиотека">
      <label className="library-personal__target">
        {collection ? <BookmarkPlus size={16} aria-hidden /> : <Star size={16} aria-hidden />}
        <select aria-label="Куда добавлять записи" value={collection?.id ?? ''} onChange={event => setTarget(event.target.value)}>
          <option value="">Избранное</option>
          {data.collections.map(item => <option value={item.id} key={item.id}>{item.name}</option>)}
        </select>
      </label>
      <button type="button" className="library-chrome-button" onClick={() => setPanel('entries')}>Открыть · {current.length}</button>
      <button type="button" className="library-chrome-button" onClick={() => setPanel('create')}><FolderPlus size={16} aria-hidden />Новая коллекция</button>
      <button type="button" className="library-chrome-button" onClick={() => setPanel('filters')}><ListFilter size={16} aria-hidden />Сохранённые фильтры</button>
      {!panel && error && <span role="alert">{error}</span>}
    </div>}
    {panel && createPortal(<DialogShell className="library-personal-dialog" label={heading} onCancel={close}>
      <header><h2>{heading}</h2><button className="library-chrome-button" aria-label="Закрыть" onClick={close} disabled={busy}><X size={18} aria-hidden /></button></header>
      {panel === 'entries' ? <>
        {collection && <div className="library-personal">
          <button className="library-chrome-button" disabled={busy} onClick={() => { setName(label); setPanel('rename'); }}><Pencil size={15} aria-hidden />Переименовать</button>
          <button className="library-chrome-button" disabled={busy} onClick={removeCollection}><Trash2 size={15} aria-hidden />Удалить коллекцию</button>
        </div>}
        {!current.length ? <p>Пока пусто. Нажмите значок на карточке в библиотеке, чтобы добавить её в «{label}».</p>
          : <Suspense fallback={<p role="status">Загрузка подборки…</p>}>
            <Entries key={collection?.id ?? 'favorites'} entries={current} remove={toggle} userId={userId} collectionName={label} busy={busy} setBusy={setBusy} />
          </Suspense>}
      </> : <>
        {panel === 'filters' && <p>Сохранить текущие настройки раздела «{sectionName}» вместе с поисковым запросом.</p>}
        {panel === 'create' && <p>Выберите коллекцию в библиотеке и добавляйте записи из любых разделов значком закладки.</p>}
        <form className="library-personal" onSubmit={event => { event.preventDefault(); submit(); }}>
          <input aria-label={nameLabel} placeholder={nameLabel} value={name} onChange={e => setName(e.target.value)} maxLength={100} />
          <button className="library-chrome-button library-chrome-button--primary" disabled={!name.trim()}>Сохранить</button>
        </form>
        {panel === 'filters' && data.filters.map(filter => <div key={filter.id} className="library-personal__filter">
          <Link to={libraryFilterPath(filter)} onClick={close}>{filter.name}<small>{LIBRARY_CATALOG.find(item => item.id === filter.kind)?.label}</small></Link>
          <button className="library-chrome-button" aria-label={`Удалить фильтр «${filter.name}»`} onClick={() =>
            save({ ...data, filters: data.filters.filter(item => item.id !== filter.id) })}><Trash2 size={16} aria-hidden /></button>
        </div>)}
      </>}
      {error && <span role="alert">{error}</span>}
      {(panel === 'entries' || panel === 'filters') && !issue && <PrivateCopy kind="library" scope="self" ownerId={userId} disabled={busy}
        read={() => readWorkspace(userId)} beforeRestore={() => JSON.stringify(readWorkspace(userId))}
        restore={document => {
          const next = writeWorkspace(userId, data, document as Workspace);
          setStored({data: next, issue: ''});
          setTarget(''); currentTargets.delete(userId); setError('');
        }} />}
    </DialogShell>, document.body)}
    {children}
  </WorkspaceContext.Provider>;
}

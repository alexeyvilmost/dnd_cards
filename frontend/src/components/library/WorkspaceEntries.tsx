import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ScrollText, X } from 'lucide-react';
import { apiClient } from '../../api/client';
import { newRequestId } from '../../api/requestId';
import { usePassiveCatalog } from '../../character/passiveCatalog';
import { handoutsApi } from '../../handouts/api';
import { handoutDisplayName, handoutFromEntity, isHandoutDocument, type HandoutSourceKind } from '../../handouts/model';
import { readHandoutSets, writeHandoutSets, type HandoutSet } from '../../handouts/sets';
import { monstersApi } from '../../monsters/api';
import { useSiteSettings } from '../../settings';
import type { Action, Card, PassiveEffect, Spell } from '../../types';
import CanonicalEntityPreview from '../CanonicalEntityPreview';
import { useEntityRef, type EntityRefType } from '../EntityRefRegistry';
import HoverCard from '../HoverCard';
import SheetActionLine from '../SheetActionLine';
import SheetEntityRow from '../SheetEntityRow';
import { LIBRARY_CATALOG } from './libraryCatalog';
import { refKey, type LibraryRef } from './workspaceData';

const refs: Record<Exclude<LibraryRef['kind'], 'monsters' | 'passives' | 'handouts'>, EntityRefType> = {
  cards: 'card', actions: 'action', effects: 'effect', spells: 'spell', backgrounds: 'background', feats: 'feat',
  classes: 'class', races: 'race', concepts: 'concept', resources: 'resource', variables: 'variable',
};
type Entity = { name: string; image_url?: string; token_url?: string };
type Source = LibraryRef & { kind: HandoutSourceKind };
const printable = (item: LibraryRef): item is Source => ['actions', 'effects', 'spells'].includes(item.kind);
const section = (item: LibraryRef) => LIBRARY_CATALOG.find(row => row.id === item.kind)?.label;
const pageSize = 12;

function ResolvedEntry({ item, entity, loading }: { item: LibraryRef; entity?: Entity | null; loading?: boolean }) {
  const navigate = useNavigate();
  const { entityDisplay } = useSiteSettings();
  if (!entity) return <span>{section(item)} · {loading ? 'Загрузка…' : 'Запись недоступна'}</span>;
  const { kind, id } = item;
  const open = () => navigate(kind === 'handouts' ? `/handouts/${encodeURIComponent(id)}` : `/entity/${kind}/${encodeURIComponent(id)}`);
  const image = entity.image_url || entity.token_url;
  if (kind === 'cards' || kind === 'actions' || kind === 'effects' || kind === 'spells') {
    const variant = entityDisplay[kind === 'cards' ? 'items' : kind];
    return <><SheetActionLine variant={variant} onActivate={open} name={entity.name} imageUrl={image} detail={section(item)}
      itemRef={kind === 'cards' ? entity as Card : undefined} effectRef={kind === 'effects' ? entity as PassiveEffect : undefined}
      actionRef={kind === 'actions' ? entity as Action : undefined} spellRef={kind === 'spells' ? entity as Spell : undefined} />
      {variant === 'icon' && <button className="library-personal__name" onClick={open}>{entity.name}<small>{section(item)}</small></button>}</>;
  }
  const row = <SheetEntityRow name={entity.name} imageUrl={image} detail={section(item)} onClick={open}/>;
  if (kind === 'handouts') return row;
  return <HoverCard className="library-personal__ref" content={<CanonicalEntityPreview kind={kind} entity={entity as Record<string, unknown>}/>}>{row}</HoverCard>;
}

function ExtraEntry({ item }: { item: LibraryRef }) {
  const [entity, setEntity] = useState<Entity | null>();
  useEffect(() => {
    let active = true;
    const request = item.kind === 'monsters' ? monstersApi.get(item.id)
      : handoutsApi.get(item.id).then(row => ({ name: handoutDisplayName(row), image_url: row.document.imageUrl }));
    void request.then(result => { if (active) setEntity(result); }).catch(() => { if (active) setEntity(null); });
    return () => { active = false; };
  }, [item.kind, item.id]);
  return <ResolvedEntry item={item} entity={entity} loading={entity === undefined}/>;
}
function PassiveEntry({ item }: { item: LibraryRef }) {
  const catalog = usePassiveCatalog();
  return <ResolvedEntry item={item} entity={catalog.passives.find(row => row.key === item.id)} loading={catalog.loading}/>;
}
function CatalogEntry({ item, type }: { item: LibraryRef; type: EntityRefType }) {
  const { entity, loading } = useEntityRef(type, item.id);
  return <ResolvedEntry item={item} entity={entity} loading={loading}/>;
}
function Entry({ item }: { item: LibraryRef }) {
  if (item.kind === 'passives') return <PassiveEntry item={item}/>;
  if (item.kind === 'monsters' || item.kind === 'handouts') return <ExtraEntry item={item}/>;
  return <CatalogEntry type={refs[item.kind]} item={item}/>;
}

type Props = {
  entries: LibraryRef[]; userId: string; collectionName: string; remove: (entry: LibraryRef) => void;
  busy: boolean; setBusy: (busy: boolean) => void;
};

export default function WorkspaceEntries({ entries, userId, collectionName, remove, busy, setBusy }: Props) {
  const [limit, setLimit] = useState(pageSize);
  const [selected, setSelected] = useState<string[]>([]);
  const [status, setStatus] = useState('');
  const [warning, setWarning] = useState('');
  const [savedId, setSavedId] = useState('');
  const [name, setName] = useState(collectionName);
  const active = useRef(false);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  const sources = entries.filter(printable);
  const chosen = sources.filter(item => selected.includes(refKey(item)));

  const create = async () => {
    if (busy || !chosen.length || !name.trim()) return;
    setBusy(true); setStatus(''); setWarning(''); setSavedId('');
    const set: HandoutSet = { id: newRequestId(), name: name.trim(), items: [] };
    try {
      const previous = readHandoutSets(userId);
      if (previous.some(item => item.name.toLowerCase() === set.name.toLowerCase())) {
        setWarning('Такой комплект уже есть. Укажите другое название.'); return;
      }
      const failed: string[] = [];
      for (const [index, item] of chosen.entries()) {
        if (!active.current) return;
        setStatus(`Создание раздаток · ${index + 1} / ${chosen.length}`);
        try {
          const { data } = await apiClient.get<Record<string, unknown>>(`/api/${item.kind}/${encodeURIComponent(item.id)}`);
          if (!active.current) return;
          const document = handoutFromEntity(item.kind, data);
          if (!isHandoutDocument(document) || data.id !== item.id) throw new Error();
          const row = await handoutsApi.save(document, false);
          set.items.push({ id: row.id, copies: 1 });
        } catch { failed.push(refKey(item)); }
      }
      setSelected(failed);
      setStatus(`Создано личных раздаток — ${set.items.length} из ${chosen.length}.`);
      if (failed.length) setWarning('Некоторые записи не удалось подтвердить. Они остались отмеченными. Перед повтором проверьте личные раздатки.');
      if (set.items.length) {
        writeHandoutSets(userId, previous, [...previous, set]);
        setSavedId(set.id);
      }
    } catch {
      setWarning(set.items.length ? 'Не удалось сохранить комплект. Созданные карточки уже есть в личных раздатках.' : 'Хранилище комплектов недоступно.');
    } finally { setBusy(false); }
  };
  return <>
    {!!sources.length && <div className="library-personal__print">
      <label><input type="checkbox" checked={chosen.length === sources.length} disabled={busy}
        onChange={event => setSelected(event.target.checked ? sources.map(refKey) : [])} /> Все заклинания, действия и эффекты · {sources.length}</label>
      {!!chosen.length && <form className="library-personal" onSubmit={event => { event.preventDefault(); void create(); }}>
        <input aria-label="Название комплекта раздаток" maxLength={100} value={name} onChange={event => setName(event.target.value)} disabled={busy} />
        <button className="library-chrome-button" disabled={busy || !name.trim()}><ScrollText size={16} aria-hidden />Создать личные раздатки · {chosen.length}</button>
      </form>}
    </div>}
    {status && <span role="status">{status}</span>}
    {warning && <span role="alert">{warning}</span>}
    {savedId && <Link className="library-chrome-button" to={`/handouts?set=${savedId}`}>Открыть комплект для печати</Link>}
    {entries.slice(0, limit).map(item => <div key={refKey(item)} className="library-personal__entry">
      {printable(item) && <input type="checkbox" disabled={busy} checked={selected.includes(refKey(item))} aria-label="В комплект раздаток"
        onChange={event => setSelected(event.target.checked ? [...selected, refKey(item)] : selected.filter(key => key !== refKey(item)))} />}
      <div className="library-personal__content" ref={node => node?.toggleAttribute('inert', busy)}><Entry item={item} /></div>
      <button className="library-chrome-button" disabled={busy} aria-label="Убрать из подборки" onClick={() => remove(item)}><X size={15} aria-hidden /></button>
    </div>)}
    {limit < entries.length && <button className="library-chrome-button" onClick={() => setLimit(limit + pageSize)}>Показать ещё</button>}
  </>;
}

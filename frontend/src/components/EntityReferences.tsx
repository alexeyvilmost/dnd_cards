import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { apiClient } from '../api/client';
import { subscribeApiCacheInvalidation } from '../api/apiCache';
import { cachedCatalogRead } from '../api/ownedItemCache';
import { entityReferencesApi, REFERENCE_KIND, REFERENCE_LABEL, referenceLabel, withoutEntityReferences, type EntityReference, type EntityReferences as ReferenceFields, type ReferenceEntityType } from '../api/entityReferences';
import { tagError } from '../api/entityTags';
import type { Action, Card, PassiveEffect, Spell } from '../types';
import { useSiteSettings } from '../settings';
import { useContentPermissions } from '../hooks/useContentPermissions';
import { useEntityDetail } from '../contexts/entityDetail';
import SheetActionLine from './SheetActionLine';
import SheetEntityRow from './SheetEntityRow';
import HoverCard from './HoverCard';
import CanonicalEntityPreview from './CanonicalEntityPreview';
import './EntityReferences.css';

export function loadReferenceEntity(type: ReferenceEntityType, id: string): Promise<Record<string, unknown> | undefined> {
  if (type === 'passive') return cachedCatalogRead('/api/passive-presentations', 60_000,
    async () => (await apiClient.get<{ passives: { key: string }[] }>('/api/passive-presentations')).data)
    .then(data => data.passives.find(row => row.key === id));
  const path = `/api/${REFERENCE_KIND[type]}/${encodeURIComponent(id)}`;
  const fetch = async () => (await apiClient.get<Record<string, unknown>>(path)).data;
  // Same entity at different progression levels shares a request; reference
  // metadata in every catalog is scoped to the authenticated identity.
  return cachedCatalogRead(path, 60_000, fetch);
}

const REFERENCE_PREFIXES = [...Object.values(REFERENCE_KIND).map(kind => `/api/${kind}`), '/api/passive-presentations', '/api/entity-references'];

export function ReferenceItem({ reference, onNavigate, compact = false, newTab = false }: { reference: EntityReference; onNavigate?: () => void; compact?: boolean; newTab?: boolean }) {
  const { entity_type: type, entity_id: id } = reference;
  const [entity, setEntity] = useState<Record<string, unknown> | null>(null);
  const [failed, setFailed] = useState(false);
  const { entityDisplay } = useSiteSettings();
  const navigate = useNavigate();
  useEffect(() => {
    let live = true;
    setEntity(null); setFailed(false);
    if (reference.missing) { setFailed(true); return; }
    const request = loadReferenceEntity(type, id);
    void request.then(value => { if (live) { setEntity(value || null); setFailed(!value); } }).catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [type, id, reference.missing]);
  const name = String(entity?.name || reference.name || id);
  const detail = `${REFERENCE_LABEL[type]}${reference.level != null ? ` · уровень ${reference.level}` : ''}`;
  const icon = type === 'card' ? entityDisplay.items === 'icon'
    : type === 'action' ? entityDisplay.actions === 'icon'
    : type === 'effect' ? entityDisplay.effects === 'icon'
    : type === 'spell' && entityDisplay.spells === 'icon';
  const open = () => {
    const url = `/entity/${REFERENCE_KIND[type]}/${encodeURIComponent(id)}`;
    if (newTab) { window.open(url, '_blank', 'noopener,noreferrer'); return; }
    onNavigate?.(); navigate(url);
  };
  const paths = !compact && reference.paths.length > 0 && <details className="entity-references__paths"><summary>Поля механики</summary><ul>{reference.paths.map(path => <li key={path}><code>{path}</code></li>)}</ul></details>;
  if (!entity) return <div className="entity-references__pending">{referenceLabel(reference)}<small>{failed ? reference.missing ? 'Сущность не найдена' : 'Превью недоступно' : 'Загрузка…'}</small>{failed && paths}</div>;
  const shared = { name, imageUrl: String(entity.image_url || entity.token_url || ''), detail, onActivate: open };
  return <div className="entity-references__item">
    {type === 'card' ? <SheetActionLine {...shared} itemRef={entity as unknown as Card} variant={entityDisplay.items} />
      : type === 'action' ? <SheetActionLine {...shared} actionRef={entity as unknown as Action} variant={entityDisplay.actions} />
      : type === 'effect' ? <SheetActionLine {...shared} effectRef={entity as unknown as PassiveEffect} variant={entityDisplay.effects} />
      : type === 'spell' ? <SheetActionLine {...shared} spellRef={entity as unknown as Spell} variant={entityDisplay.spells} level={Number(entity.level)} />
      : <HoverCard content={<CanonicalEntityPreview kind={REFERENCE_KIND[type]} entity={entity} />}>
        <SheetEntityRow name={name} imageUrl={shared.imageUrl} detail={detail} onClick={open} />
      </HoverCard>}
    {!compact && reference.level != null && icon && <small>Уровень {reference.level}</small>}
    {paths}
  </div>;
}

type ReferenceSource = { type: ReferenceEntityType; id?: string | null; draft?: object };

function validLinks(value: unknown): value is EntityReference[] {
  return Array.isArray(value) && value.every(link => link && Object.hasOwn(REFERENCE_KIND,link.entity_type)
    && typeof link.entity_id === 'string' && !!link.entity_id && Array.isArray(link.paths)
    && link.paths.every((path: unknown) => typeof path === 'string'));
}

/** Both directions come from the backend mechanic index, including draft previews. */
function useReferences({type,id,draft}:ReferenceSource,open:boolean) {
  const [fields, setFields] = useState<ReferenceFields | null>(null);
  const [error, setError] = useState('');
  const [unlistedCard,setUnlistedCard] = useState(false);
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  const reload = useCallback(() => {
    setFields(null);
    setRevision(value => value + 1);
  },[]);
  const draftJSON = draft === undefined ? undefined : JSON.stringify(withoutEntityReferences(draft));
  useEffect(() => {
    if (!open) return;
    return subscribeApiCacheInvalidation(({ prefix }) => {
      if (prefix === null || REFERENCE_PREFIXES.some(path => path.startsWith(prefix) || prefix.startsWith(path))) {
        reload();
      }
    });
  }, [open,reload]);
  useEffect(() => {
    if (!open) return;
    let live = true;
    setBusy(true); setError(''); setFields(null); setUnlistedCard(false);
    const timer = window.setTimeout(() => {
      const request = draftJSON !== undefined
        ? entityReferencesApi.preview(type, { ...JSON.parse(draftJSON), ...(id ? { id } : {}) })
        : id ? entityReferencesApi.get(type, id) : Promise.resolve({ references: [], referenced_by: [] });
      void request.then(value => {
        if (!validLinks(value?.references) || !validLinks(value?.referenced_by)) throw Error('Список зависимостей неполный');
        if (live) setFields(value);
      })
        .catch(reason => {
          if (!live) return;
          setError(tagError(reason) || 'Список зависимостей недоступен');
          // A private card can be visible to its author on the detail page
          // while absent from the public mechanic index.
          setUnlistedCard(type === 'card' && (reason?.status ?? reason?.response?.status) === 404);
        })
        .finally(() => { if (live) setBusy(false); });
    }, draftJSON !== undefined ? 350 : 0);
    return () => { live = false; window.clearTimeout(timer); };
  }, [type, id, draftJSON, open, revision]);
  return {fields,error,busy,reload,setBusy,setError,setFields,unlistedCard,revision};
}

export default function EntityReferences({ type, id, draft, author, onNavigate, newTab = false }: ReferenceSource & {
  author?: string; onNavigate?: () => void; newTab?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const { canEdit } = useContentPermissions();
  const { readOnly } = useEntityDetail();
  const {fields,error,busy,reload,setBusy,setError,setFields} = useReferences({type,id,draft}, open);
  return <details className="entity-references" open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>Связи механик</summary>
    <p>Связи вычисляются из полей механик. Текстовые ссылки не учитываются. Измените механику и сохраните сущность, чтобы обновить связи.</p>
    {draft && <p>Исходящие связи относятся к текущему черновику, входящие — к сохранённым сущностям.</p>}
    {busy && <p role="status">Обновление связей…</p>}
    {error && <p role="alert">{error}</p>}
    {error && !fields && <button type="button" className="entity-references__more" onClick={reload}>Повторить</button>}
    {open && fields && <div className="entity-references__directions">{([
      ['references', 'Ссылается на'], ['referenced_by', 'На неё ссылаются'],
    ] as const).map(([field, label]) => <section key={field} aria-label={label}>
      <h3>{label} · {fields[field]?.length || 0}</h3>
      {fields[field]?.length ? <div className="entity-references__list">{fields[field]!.map(ref => <ReferenceItem key={`${ref.entity_type}:${ref.entity_id}:${ref.level ?? ''}`} reference={ref} onNavigate={onNavigate} newTab={newTab} />)}</div> : <p>Нет связей</p>}
    </section>)}</div>}
    {id && !readOnly && canEdit({ author }) && <button type="button" disabled={busy} onClick={async () => {
      setBusy(true); setError('');
      try { const saved = await entityReferencesApi.refresh(type, id); if (!draft) setFields(saved); }
      catch (reason) { setError(tagError(reason)); }
      finally { setBusy(false); }
    }}>Пересчитать сохранённые связи</button>}
  </details>;
}

function ReferenceList({items}: {items: EntityReference[]}) {
  const [limit, setLimit] = useState(8);
  return <>
    <div className="entity-references__list">
      {items.slice(0, limit).map(ref => <ReferenceItem key={`${ref.entity_type}:${ref.entity_id}:${ref.level ?? ''}`} reference={ref} newTab />)}
    </div>
    {items.length > limit && <button type="button" className="entity-references__more" onClick={() => setLimit(current => current + 8)}>
      Показать ещё {Math.min(items.length - limit, 8)}
    </button>}
  </>;
}

type ReviewProps = {
  id: string; type: ReferenceEntityType;
  deletion?: {busy: boolean; onCancel: () => void; onConfirm: () => void};
};

/** Recheck access-scoped metadata before a destructive operation. A missing
 * index is not evidence that no other mechanics depend on this entity. */
export function ReferenceImpact({type,id,deletion}:ReviewProps){
  const {fields,error,busy,reload,unlistedCard,revision} = useReferences({type,id}, true);
  useEffect(() => {
    // The dependency may have been modified in a new tab. Do not retain
    // acknowledgement of a potentially obsolete list on return.
    window.addEventListener('focus',reload);
    return () => window.removeEventListener('focus',reload);
  },[reload]);
  const [accepted,setAccepted] = useState<number|null>(null);
  const incoming = fields?.referenced_by ?? [];
  const outgoing = fields?.references ?? [];
  const sources = new Set(incoming.map(ref => ref.entity_type + ':' + ref.entity_id)).size;
  const missing = outgoing.filter(ref => ref.missing);
  const [expanded,setExpanded] = useState(false);
  const needsConfirmation = sources > 0 || unlistedCard;
  const disabled = busy || (!fields && !unlistedCard) || deletion?.busy || (needsConfirmation && accepted !== revision);
  return <section className="entity-references entity-references--impact" aria-label="Зависимости механик">
    <h2>{deletion ? 'Что затронет удаление' : 'Что затронут изменения'}</h2>
    {error ? <p role="alert">Не удалось проверить зависимости. {error}{' '}
      <button type="button" className="entity-references__more" onClick={reload}>Повторить</button>
    </p> : (busy || !fields) && <p role="status">Проверяем связи механик…</p>}
    {fields && <>
      {sources ? <>
        <p className="entity-references__notice">
          <strong>Зависимых сущностей — {sources}</strong>
          {deletion ? 'После удаления их механики могут перестать работать.' : 'Проверьте, как правки повлияют на их механики.'}
        </p>
        <ReferenceList items={incoming} />
      </> : <p>В доступных механиках нет ссылок на эту сущность.</p>}
      {outgoing.length > 0 && <div>
        <button type="button" className="entity-references__more" aria-expanded={expanded} onClick={() => setExpanded(current => !current)}>
          {expanded ? 'Скрыть' : 'Показать'} исходящие связи ({outgoing.length})
        </button>
        {missing.length > 0 && <span className="entity-references__missing">Не найдено связанных сущностей — {missing.length}</span>}
        {expanded && <ReferenceList items={outgoing} />}
      </div>}
      <p className="entity-references__scope">Показаны доступные вам связи сохранённой версии. Ссылки в описаниях не проверяются.
        {(sources > 0 || outgoing.length > 0) && ' Карточки открываются в новой вкладке.'}</p>
    </>}
    {deletion && <>
      {needsConfirmation && <label className="entity-references__ack">
        <input type="checkbox" checked={accepted===revision} disabled={deletion.busy}
          onChange={event => setAccepted(event.target.checked ? revision : null)} />
        {unlistedCard ? 'Удалить предмет без проверки зависимостей' : 'Я проверил зависимости и хочу удалить сущность'}
      </label>}
      <div className="entity-page__actions">
        <button type="button" disabled={deletion.busy} onClick={deletion.onCancel}>Отмена</button>
        <button type="button" disabled={disabled} className="entity-page__danger" onClick={deletion.onConfirm}>
          {deletion.busy ? 'Удаляем…' : 'Подтвердить удаление'}
        </button>
      </div>
    </>}
  </section>;
}

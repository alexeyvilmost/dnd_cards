import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Filter, Grid3X3, List, Plus, Printer, X } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import LibrarySidebar from '../components/library/LibrarySidebar';
import LibrarySectionHero from '../components/library/LibrarySectionHero';
import LibrarySearch from '../components/library/LibrarySearch';
import LibraryWorkspace, { LibraryBookmark } from '../components/library/LibraryWorkspace';
import SheetEntityRow from '../components/SheetEntityRow';
import { formatEntityEditorError } from '../utils/entityEditorError';
import HandoutThumbnail from './HandoutThumbnail';
import HandoutDetail from './HandoutDetail';
import HandoutExport from './HandoutExport';
import HandoutSetBar from './HandoutSetBar';
import HandoutPresentation, { PublicHandout } from './HandoutPresentation';
import { handoutsApi } from './api';
import { FORMAT_LABELS, handoutDisplayName as handoutName, type HandoutRecord } from './model';
import './handouts.css';

function preferredView() {
  try { return localStorage.getItem('handouts.library-view') === 'list' ? 'list' : 'grid'; } catch { return 'grid'; }
}
export default function HandoutLibrary() {
  const { user, isLoading } = useAuth();
  const [params, setParams] = useSearchParams();
  const show = params.get('show');
  if (show) return <PublicHandout key={show} id={show} onClose={() => setParams({}, { replace: true })} />;
  if (isLoading) return <div role="status">Загрузка библиотеки раздаток…</div>;
  return <LibraryContent key={user?.id ?? 'guest'} />;
}

function LibraryContent() {
  const { user } = useAuth();
  const [params, setParams] = useSearchParams();
  const query = params.get('q') || '', format = params.get('format') || '', source = params.get('source') || '';
  const visibility = params.get('visibility') || '', page = Math.max(1, Number(params.get('page')) || 1);
  const [fallbackView] = useState(preferredView);
  const mode = params.get('view') === 'list' ? 'list' : params.get('view') === 'grid' ? 'grid' : fallbackView;
  const [rows, setRows] = useState<HandoutRecord[]>([]), [total, setTotal] = useState(0), [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [error, setError] = useState(''), [retry, setRetry] = useState(0), [removing, setRemoving] = useState('');
  const [selected, setSelected] = useState<Record<string, HandoutRecord>>({});
  const [copies, setCopies] = useState<Record<string, number>>({});
  const [presentation, setPresentation] = useState<HandoutRecord[]>([]);
  const [loadingSet, setLoadingSet] = useState(false);
  const selection = useMemo(() => Object.values(selected), [selected]);
  const printCards = useMemo(() => selection.map(row => ({ id: row.id, document: row.document, name: handoutName(row) })), [selection]);
  const [view, setView] = useState<'library' | 'print'>('library');
  const [detail, setDetail] = useState<HandoutRecord | null>(null);
  const filterCount = [format, source, visibility].filter(Boolean).length;
  const [showFilters, setShowFilters] = useState(filterCount > 0);
  const patchParams = (values: Record<string, string>) => setParams(previous => {
    const next = new URLSearchParams(previous);
    if (!('view' in values)) next.delete('page');
    for (const [key, value] of Object.entries(values)) { if (value) next.set(key, value); else next.delete(key); }
    return next;
  });
  useEffect(() => {
    let active = true; setLoading(true); setLoadFailed(false); setError('');
    void handoutsApi.list({ search: query.trim(), format, source, visibility, page }).then(data => {
      if (active) { setRows(data.handouts); setTotal(data.total); }
    }).catch(cause => { if (active) { setLoadFailed(true); setError(formatEntityEditorError(cause, 'Не удалось загрузить раздатки. Попробуйте ещё раз.')); } })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [query, format, source, visibility, page, retry, user?.id]);
  const loadSelection = useCallback((records: HandoutRecord[], counts: Record<string, number>) => {
    setSelected(Object.fromEntries(records.map(row => [row.id, row])));
    setCopies(counts); setDetail(null); setView(records.length ? 'print' : 'library');
  }, []);
  useEffect(() => { try { localStorage.setItem('handouts.library-view', mode); } catch { /* The view still works without storage. */ } }, [mode]);
  const toggle = (row: HandoutRecord) => {
    const next = { ...selected };
    if (next[row.id]) {
      delete next[row.id];
      setCopies(counts => { const updated = { ...counts }; delete updated[row.id]; return updated; });
      if (!Object.keys(next).length) setView('library');
    } else next[row.id] = row;
    setSelected(next);
  };
  const remove = async (row: HandoutRecord) => {
    if (!confirm(`Удалить «${handoutName(row)}» из библиотеки?`)) return;
    setRemoving(row.id); setError('');
    try {
      await handoutsApi.remove(row.id); setSelected(items => Object.fromEntries(Object.entries(items).filter(([id]) => id !== row.id)));
      setDetail(null);
      if (rows.length === 1 && page > 1) patchParams({ page: String(page - 1) }); else setRetry(value => value + 1);
    } catch (cause) { setError(formatEntityEditorError(cause, 'Не удалось удалить раздатку')); }
    finally { setRemoving(''); }
  };
  const print = (row: HandoutRecord) => { setSelected(items => ({ ...items, [row.id]: row })); setDetail(null); setView('print'); };
  const selectedCount = Object.keys(selected).length;
  const countLabel = total % 100 >= 11 && total % 100 <= 14 ? 'раздаток' : total % 10 === 1 ? 'раздатка' : total % 10 >= 2 && total % 10 <= 4 ? 'раздатки' : 'раздаток';
  return <div className="library-shell h-library-shell"><LibrarySidebar active="handouts" /><div className="library-shell__content h-handout-library">
    <LibrarySectionHero type="handouts" heading="Раздатки" subtitle="Карточки для игрового стола" action={<Link to="/handouts/new" className="library-chrome-button library-chrome-button--primary"><Plus size={18} aria-hidden />Создать раздатку</Link>} />
    <HandoutSetBar userId={user?.id} rows={selection} copies={copies} onLoad={loadSelection} onBusy={setLoadingSet} onShow={() => setPresentation(selection)} />
    {loadingSet ? null : view === 'print' ? <div className="handouts h-library-export"><button type="button" onClick={() => setView('library')}>← Вернуться к выбору</button>
      <HandoutExport cards={printCards} copies={copies} setCopies={setCopies} onExclude={id => toggle(selected[id])} /></div> : <>
      <LibraryWorkspace userId={user?.id} kind="handouts" params={params}>
      <section className="library-chrome-panel h-library-tools" aria-label="Поиск и фильтры раздаток">
        <div className="h-library-searchbar"><LibrarySearch value={query} onSearch={value => patchParams({ q: value })} />
          <button type="button" className="library-chrome-button" aria-expanded={showFilters} aria-controls="handout-library-filters" onClick={() => setShowFilters(value => !value)}><Filter size={18} aria-hidden />Фильтры{filterCount > 0 && <span className="library-chrome-badge">{filterCount}</span>}</button>
          <div className="h-library-view" role="group" aria-label="Вид раздаток"><button type="button" className="library-chrome-button" aria-label="Карточки" aria-pressed={mode === 'grid'} onClick={() => patchParams({ view: 'grid' })}><Grid3X3 size={18} aria-hidden /></button><button type="button" className="library-chrome-button" aria-label="Строки" aria-pressed={mode === 'list'} onClick={() => patchParams({ view: 'list' })}><List size={18} aria-hidden /></button></div>
        </div>
        {showFilters && <div id="handout-library-filters" className="h-library-filters">
          <label>Формат<select value={format} onChange={event => patchParams({ format: event.target.value })}><option value="">Все форматы</option><option value="S">Малые</option><option value="M">Средние</option><option value="L">Большие · две стороны</option></select></label>
          <label>Доступ<select value={visibility} onChange={event => patchParams({ visibility: event.target.value })}><option value="">Общие и мои</option><option value="public">Общие</option>{user && <><option value="mine">Только мои</option><option value="private">Личные</option></>}</select></label>
          <label>Источник<select value={source} onChange={event => patchParams({ source: event.target.value })}><option value="">Все источники</option><option value="custom">Своя карточка</option><option value="actions">Действия</option><option value="spells">Заклинания</option><option value="effects">Эффекты</option></select></label>
          {filterCount > 0 && <button type="button" className="library-chrome-button" onClick={() => patchParams({ format: '', visibility: '', source: '' })}><X size={16} aria-hidden />Сбросить фильтры</button>}
        </div>}
      </section>
      <div className="h-library-selection"><span className="library-chrome-status" role="status">{loading ? 'Загрузка…' : `${total} ${countLabel}`}{selectedCount > 0 && ` · выбрано ${selectedCount}`}</span>
        <div><button type="button" className="library-chrome-button" disabled={!rows.length || loading} onClick={() => setSelected(items => ({ ...items, ...Object.fromEntries(rows.map(row => [row.id, row])) }))}>Выбрать страницу</button>
          {selectedCount > 0 && <><button type="button" className="library-chrome-button" onClick={() => loadSelection([], {})}>Снять выбор</button><button type="button" className="library-chrome-button library-chrome-button--primary" onClick={() => setView('print')}><Printer size={17} aria-hidden />Печать выбранных · {selectedCount}</button></>}
        </div>
      </div>
      {error && !detail && <div role="alert" className="h-message h-message--error">{error}<button type="button" className="library-chrome-button" onClick={() => setRetry(value => value + 1)}>Повторить</button></div>}
      {loading ? <div className="h-library-loading" role="status">Загрузка библиотеки раздаток…</div> : !loadFailed && (!rows.length ? <div className="h-empty"><h2>{query || filterCount ? 'Ничего не найдено' : 'Пока нет раздаток'}</h2><p>{query || filterCount ? 'Измените запрос или сбросьте фильтры.' : 'Создайте карточку или перенесите действие, эффект или заклинание в раздатку.'}</p><Link to="/handouts/new" className="library-chrome-button">Открыть конструктор</Link></div> : <div className={`h-handout-results h-handout-results--${mode}`}>
        {rows.map(row => <article key={row.id} className={`h-handout-result${row.document.format !== 'S' ? ' h-handout-result--wide' : ''}`} data-selected={!!selected[row.id]}>
          <LibraryBookmark id={row.id} name={handoutName(row)} />
          {mode === 'grid' ? <><HandoutThumbnail document={row.document} /><button type="button" className="h-handout-open" aria-label={`Просмотр: ${handoutName(row)}`} onClick={() => setDetail(row)} /></> : <SheetEntityRow name={handoutName(row)} imageUrl={row.document.imageUrl} detail={[row.document.category.replace(/\s+/g, ' '), FORMAT_LABELS[row.document.format], row.document.backFooter, row.public ? 'Общая' : 'Личная'].filter(Boolean).join(' · ')} onClick={() => setDetail(row)} />}
          <label className="h-handout-select"><input type="checkbox" aria-label={`В печать: ${handoutName(row)}`} checked={!!selected[row.id]} onChange={() => toggle(row)} /><span className="sr-only">В печать</span></label>
        </article>)}
      </div>)}
      {!loading && total > 24 && <nav className="h-library-pagination" aria-label="Страницы раздаток"><button type="button" className="library-chrome-button" disabled={page === 1} onClick={() => patchParams({ page: String(page - 1) })}>Назад</button><span>{page} / {Math.ceil(total / 24)}</span><button type="button" className="library-chrome-button" disabled={page * 24 >= total} onClick={() => patchParams({ page: String(page + 1) })}>Далее</button></nav>}
      </LibraryWorkspace>
    </>}
    {detail && <HandoutDetail row={detail} owned={detail.owner_id === user?.id} selected={!!selected[detail.id]} removing={removing === detail.id} error={error} onClose={() => setDetail(null)} onSelect={() => toggle(detail)} onPrint={() => print(detail)} onRemove={() => void remove(detail)}
      onShow={() => { setPresentation([detail]); setDetail(null); }} />}
    {!!presentation.length && <HandoutPresentation rows={presentation} onClose={() => setPresentation([])} />}
  </div></div>;
}

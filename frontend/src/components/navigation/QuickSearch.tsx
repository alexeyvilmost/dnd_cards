import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { ArrowUpRight, Search, X } from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import { fold, myCampaigns, recent, recordVisit, searchCatalog, shortcuts, type Destination } from './destinations';
import './navigation.css';

const OPEN = 'boh:open-search';
export function SearchButton() {
  return <button type="button" className="boh-search-button" aria-label="Поиск по сайту" aria-keyshortcuts="Control+k Meta+k"
    onClick={() => document.dispatchEvent(new Event(OPEN))}><Search size={17} aria-hidden/><kbd>Ctrl K</kbd></button>;
}

function SearchDialog({ signedIn, close }: { signedIn: boolean; close: () => void }) {
  const navigate = useNavigate();
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const [matches, setMatches] = useState<Destination[]>([]);
  const [campaigns, setCampaigns] = useState<Destination[]>([]);
  const [status, setStatus] = useState<'idle'|'pending'|'error'>('idle');
  const term = fold(query);
  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    input.current?.focus();
    return () => node.close();
  }, []);
  useEffect(() => {
    let alive = true;
    if (signedIn) void myCampaigns().then(rows => { if (alive) setCampaigns(rows); }).catch(() => undefined);
    return () => { alive = false; };
  }, [signedIn]);
  useEffect(() => {
    if (term.length < 2) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const results = await searchCatalog(term, controller.signal);
        if (!controller.signal.aborted) { setMatches(results); setStatus('idle'); }
      } catch {
        if (!controller.signal.aborted) setStatus('error');
      }
    }, 240);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [term]);
  const local = [...shortcuts(signedIn), ...campaigns].filter(row => fold(row.name).includes(term));
  const rows = [...matches, ...local].sort((a,b) => Number(fold(b.name) === term) - Number(fold(a.name) === term));
  const active = Math.min(index, Math.max(0,rows.length-1));
  useEffect(() => { dialog.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({block:'nearest'}); }, [active, matches, term]);
  return <dialog className="boh-search" ref={dialog} aria-label="Поиск по сайту"
    onCancel={event => {event.preventDefault(); close();}}
    onClick={event => { if (event.target === dialog.current) close(); }}>
    <div>
      <div className="boh-search-field">
        <Search size={20} aria-hidden/>
        <input ref={input} value={query} maxLength={100} role="combobox" aria-label="Что найти" autoComplete="off"
          aria-expanded={rows.length > 0} aria-controls="boh-results" aria-autocomplete="list"
          aria-activedescendant={rows.length ? 'boh-match-' + active : undefined}
          placeholder="Заклинание, герой, раздел…" onChange={event => {
            const value=event.currentTarget.value;
            if (fold(value) !== term) {
              setMatches([]); setIndex(0); setStatus(fold(value).length < 2 ? 'idle' : 'pending');
            }
            setQuery(value);
          }}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing || !rows.length) return;
            if (event.key === 'Enter') { event.preventDefault(); close(); navigate(rows[active].path); }
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault(); setIndex((active + (event.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length);
            }
          }}/>
        <button type="button" onClick={close} aria-label="Закрыть поиск"><X size={19}/></button>
      </div>
      <div className="boh-results" id="boh-results" role="listbox" aria-label="Результаты поиска">
        {rows.map((row, i) => <Link key={row.path} id={'boh-match-' + i} to={row.path} role="option"
          tabIndex={-1} aria-selected={active === i} onClick={close}>
          <span>{row.name}</span><small>{row.section}</small><ArrowUpRight size={15} aria-hidden/>
        </Link>)}
      </div>
      <div role="status">{status === 'error' ? 'Не удалось загрузить результаты. Повторите поиск.' :
        status === 'pending' ? 'Ищем…' : term.length < 2 ? 'Для поиска по названиям введите хотя бы две буквы' :
        !rows.length ? 'Ничего не найдено' : 'Стрелки для выбора · Enter для перехода · Esc для выхода'}</div>
    </div>
  </dialog>;
}

export function QuickSearch() {
  const { user } = useAuth();
  const { pathname, search, key } = useLocation();
  const [open, setOpen] = useState(false);
  useEffect(() => {
    setOpen(false);
    if (user?.id) recordVisit(user.id, pathname, search);
  }, [user?.id, pathname, search, key]);
  useEffect(() => {
    function show() { setOpen(true); }
    function shortcut(event: KeyboardEvent) {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey || event.defaultPrevented ||
        !(event.code === 'KeyK' || event.key.toLowerCase() === 'k')) return;
      event.preventDefault();
      if (!event.repeat) setOpen(value => !value);
    }
    document.addEventListener(OPEN, show);
    document.addEventListener('keydown', shortcut);
    return () => { document.removeEventListener(OPEN, show); document.removeEventListener('keydown', shortcut); };
  }, []);
  return open ? <SearchDialog key={user?.id} signedIn={Boolean(user)} close={() => setOpen(false)}/> : null;
}

export function ResumeLinks() {
  const { user } = useAuth();
  return user?.id ? <PersonalLinks key={user.id} userId={user.id}/> : null;
}

function PersonalLinks({ userId }: { userId: string }) {
  const [links, setLinks] = useState<Destination[]>([]);
  useEffect(() => {
    const controller = new AbortController();
    void recent(userId, controller.signal).then(result => { if (!controller.signal.aborted) setLinks(result); });
    return () => controller.abort();
  }, [userId]);
  if (!links.length) return null;
  return <nav className="boh-recent" aria-label="Продолжить">
    <h2>Продолжить</h2>
    <div>{links.map(link => <Link key={link.path} to={link.path}>
      <small>{link.section}</small><span>{link.name}</span><ArrowUpRight size={17} aria-hidden/>
    </Link>)}</div>
  </nav>;
}

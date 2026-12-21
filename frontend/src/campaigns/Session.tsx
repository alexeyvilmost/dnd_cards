import { useEffect, useState } from 'react';
import { ArrowUpRight, CalendarDays, Eye, EyeOff, FileText, LockKeyhole, Map as MapIcon, Plus, ScrollText, Swords, Users, X } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { campaignsApi } from './api';
import { charactersV3Api } from '../character/api';
import { encountersApi } from '../battle/encountersApi';
import { readHandoutSets } from '../handouts/sets';
import { CampaignIcon } from './Appearance';
import Markdown from './Markdown';
import SessionRolls from './SessionRolls';
import SessionEncounter, {pathToEncounter} from './SessionEncounter';
import SessionBoardInvitation, { GuestBoardLink } from './SessionBoardInvitation';
import type { SessionBoardInvite } from './sessionBoardInvite';
import type { CampaignFile, FileSummary, SessionContent, SessionInfo, SessionLink } from './types';
import './session.css';

const PHASE = { planned: 'Подготовка', live: 'Идёт игра', done: 'Завершена' };
const MATERIAL = { map: 'Карты', people: 'Персонажи мира и организации', places: 'Локации', loot: 'Таблицы добычи', treasury: 'Казна группы', material: 'Материалы' };
const dateLabel = (date: string) => date ? new Date(date + 'T12:00:00').toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' }) : 'Дата не выбрана';

export function SessionIndex({ files, onSelect, onCreate }: {
  files: FileSummary[]; onSelect: (id: string) => void; onCreate?: () => void;
}) {
  const priority = { live: 0, planned: 1, done: 2 };
  const sessions = files.filter(file => file.session).sort((a, b) => {
    const first = a.session!, second = b.session!;
    return priority[first.phase] - priority[second.phase] ||
      (first.phase === 'done' ? second.date.localeCompare(first.date) : (first.date || 'z').localeCompare(second.date || 'z'));
  });
  if (!sessions.length && !onCreate) return null;
  return <section className="campaign-session-index"><header><h2><CalendarDays size={21} />Игровые сессии</h2>
    {onCreate && <button className="campaign-primary" onClick={onCreate}><Plus size={16} />Новая сессия</button>}</header>
    {!sessions.length && <p className="campaign-muted">Соберите карту, заметки, персонажей и подготовленные бои к следующей игре.</p>}
    {sessions.map(file => <button key={file.id} onClick={() => onSelect(file.id)}>
      <span>{file.hidden && <EyeOff size={15} aria-label="Скрыта" />}{file.name}</span>
      <span>{dateLabel(file.session!.date)}</span><strong>{PHASE[file.session!.phase]}</strong>
    </button>)}
  </section>;
}

interface SessionProps {
  file: CampaignFile; files: FileSummary[]; scope: string; guest: boolean; editing: boolean;
  hidden: (file: FileSummary) => boolean; onNavigate: (id: string) => void;
  onChange: (file: CampaignFile) => void; onShare: () => void; dirty: boolean;
  boardInvite?: SessionBoardInvite;
}

export default function Session({ file, files, scope, guest, editing, hidden, onNavigate, onChange, onShare, dirty, boardInvite }: SessionProps) {
  const session: SessionContent = { date: '', phase: 'planned', links: [], markdown: '', ...file.content };
  const { date, phase, links, markdown, notes, branches } = session;
  const [role, setRole] = useState<SessionLink['role']>('map');
  const editable = editing && !guest;
  const patch = (change: Partial<SessionContent>) => onChange({ ...file, content: { ...session, ...change } });
  const render = (text: string) => <Markdown text={text} scope={scope} fileId={file.id} files={files} onNavigate={onNavigate} guest={guest} />;
  const available = files.filter(item => !['folder', 'template', 'session'].includes(item.kind)
    && (role === 'treasury') === (item.kind === 'treasury')
    && (role !== 'map' || item.kind === 'map') && !links.some(link => link.id === item.id));
  const visible = links.filter(link => !guest || (link.shared && files.some(item => item.id === link.id && !hidden(item))));
  const groups = (Object.keys(MATERIAL) as SessionLink['role'][]).filter(key => visible.some(link => link.role === key));
  return <div className="campaign-session">
    <header>
      {editable ? <>
        <label>Дата игры<input type="date" value={date} onChange={event => patch({ date: event.target.value })} /></label>
        <label>Этап<select value={phase} onChange={event => patch({ phase: event.target.value as SessionInfo['phase'] })}>
          {Object.entries(PHASE).map(([key, title]) => <option key={key} value={key}>{title}</option>)}</select></label>
        <label className="campaign-check"><input type="checkbox" checked={!file.hidden} onChange={event => onChange({ ...file, hidden: !event.target.checked })} />
          Открыть сессию игрокам</label>
      </> : <><strong>{PHASE[phase]}</strong><span>{dateLabel(date)}</span></>}
      {!guest && <button disabled={hidden(file) || dirty} onClick={onShare}><Eye size={16} />Показать игрокам</button>}
    </header>
    {!guest && <p className="campaign-muted">{hidden(file) ?
      file.hidden ? 'Сессия скрыта. В режиме редактирования откройте её игрокам и сохраните.' : 'Сессия находится в скрытой папке.' :
      'В общей кампании уже видны все открытые файлы. Ссылка на сессию показывает только вступление, отмеченные материалы и общие броски.'}</p>}
    <div className="campaign-session-grid">
      <div>
        <section className="campaign-session-block">
          <h2><ScrollText size={19} />Для игроков</h2>
          {editable ? <label>Вступление и итоги игры · Markdown<textarea rows={5} value={markdown} maxLength={100000}
            placeholder="На рассвете отряд вышел к порту…" onChange={event => patch({ markdown: event.target.value })} /></label>
            : markdown ? render(markdown) : <p className="campaign-muted">Здесь появится рассказ о встрече.</p>}
        </section>
        {!guest && <section className="campaign-session-block is-private">
          <h2><LockKeyhole size={19} />За ширмой мастера</h2>
          {editable ? <>
            <label>Заметки мастера<textarea rows={6} value={notes ?? ''} maxLength={100000}
              placeholder="Что знают свидетели, какие улики можно найти…" onChange={event => patch({ notes: event.target.value })} /></label>
            <label>Сюжетные развилки<textarea rows={4} value={branches ?? ''} maxLength={100000}
              placeholder="Если герои примут сделку…" onChange={event => patch({ branches: event.target.value })} /></label>
          </> : <>
            {notes && render(notes)}
            {branches && <><h3>Сюжетные развилки</h3>{render(branches)}</>}
            {!notes && !branches && <p className="campaign-muted">Заметки и сюжетные развилки видны только вам.</p>}
          </>}
        </section>}
        {(editable || groups.length > 0) && <section className="campaign-session-block">
          <h2><MapIcon size={19} />Мир и материалы</h2>
          {editable && <><div className="campaign-session-line">
            <label>Раздел<select value={role} onChange={event => setRole(event.target.value as SessionLink['role'])}>
              {Object.entries(MATERIAL).map(([key, title]) => <option key={key} value={key}>{title}</option>)}</select></label>
            <label>Добавить файл<select disabled={!available.length || links.length >= 100} value="" onChange={event => patch({ links: [...links, { id: event.target.value, role, shared: false }] })}>
              <option value="" disabled>{available.length ? 'Выберите из кампании' : 'Нет подходящих файлов'}</option>
              {available.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
          </div><p className="campaign-muted">Отметьте глазом файлы для показа по ссылке сессии. Скрытые файлы и папки остаются закрыты.</p></>}
          {groups.map(key => <div key={key}><h3>{MATERIAL[key]}</h3>
            {visible.filter(link => link.role === key).map(link => {
              const target = files.find(item => item.id === link.id);
              const closed = !target || hidden(target);
              return <div key={link.id} className="campaign-session-entry">
                <button disabled={!target} onClick={() => onNavigate(link.id)}>{target?.kind === 'map'
                  ? <img src={campaignsApi.media(scope, link.id, true)} alt="" /> : <CampaignIcon name={target?.icon} fallback={FileText} />}
                  {target?.name ?? 'Файл удалён'}</button>
                {!guest && (editable ? <>
                  <button disabled={closed && !link.shared} aria-pressed={link.shared}
                    aria-label={`${link.shared ? 'Убрать из показа' : 'Показать игрокам'} · ${target?.name ?? 'Файл'}`}
                    onClick={() => patch({ links: links.map(row => row.id === link.id ? { ...row, shared: !row.shared } : row) })}>
                    {link.shared && !closed ? <Eye size={16} /> : <EyeOff size={16} />}{closed && 'Скрыт'}</button>
                  <button aria-label={`Убрать из сессии · ${target?.name ?? 'Файл'}`} onClick={() => patch({ links: links.filter(row => row.id !== link.id) })}><X size={15} /></button>
                </> : link.shared && !closed ? <Eye size={16} aria-label="Виден игрокам" /> : <EyeOff size={16} aria-label="Вне показа" />)}
              </div>;
            })}</div>)}
        </section>}
      </div>
      <div>
        {guest && boardInvite && <GuestBoardLink board={boardInvite} />}
        {!guest && <PrivateResources session={session} editing={editable} patch={patch} scope={scope}
          shareableFile={hidden(file) ? undefined : file}
          allowEnrollment={!dirty && !editing && session.phase !== 'done'} />}
        <SessionRolls scope={scope} fileId={file.id} guest={guest} />
      </div>
    </div>
  </div>;
}

type Option = { id: string; label: string; owned?: boolean };
type Source = 'characters' | 'encounters' | 'handout_set';
const SOURCES = {
  characters: { title: 'Герои', url: '/characters-forge', icon: Users, limit: 100 },
  encounters: { title: 'Подготовленные бои', url: '/encounters', icon: Swords, limit: 50 },
  handout_set: { title: 'Комплект раздаток', url: '/handouts', icon: ScrollText, limit: 1 },
};
function path(source: Source, id: string) {
  const value = encodeURIComponent(id);
  return source === 'characters' ? '/characters-v3/' + value : source === 'encounters' ? pathToEncounter(id) : '/handouts?set=' + value;
}

function PrivateResources({ session, editing, patch, allowEnrollment, scope, shareableFile }: {
  session: SessionContent; editing: boolean; patch: (change: Partial<SessionContent>) => void; allowEnrollment: boolean;
  scope: string; shareableFile?: CampaignFile;
}) {
  const { user } = useAuth();
  const [catalog, setCatalog] = useState<Partial<Record<Source, Option[] | null>>>({});
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    if (!user?.id) return;
    let active = true;
    setCatalog({});
    const load = async (source: Source, read: () => Promise<Option[]>) => {
      try {
        const values = await read();
        if (active) setCatalog(previous => ({ ...previous, [source]: values }));
      } catch {
        if (active) setCatalog(previous => ({ ...previous, [source]: null }));
      }
    };
    void load('characters', async () => (await charactersV3Api.listPreviews()).filter(item => item.character_type !== 'dungeon_crawl')
      .map(item => ({ id: item.id, label: `${item.name} · ${item.level} ур.` })));
    void load('encounters', async () => (await encountersApi.list()).map(item => ({
      id: item.id, label: item.name, owned: item.owner_user_id === user.id,
    })));
    void load('handout_set', async () => readHandoutSets(user.id).map(item => ({ id: item.id, label: item.name })));
    const reload = () => setRefresh(previous => previous + 1);
    window.addEventListener('focus', reload);
    return () => { active = false; window.removeEventListener('focus', reload); };
  }, [user?.id, refresh]);
  return <section className="campaign-session-block">
    <h2><LockKeyhole size={19} />Подготовка игры</h2>
    {(Object.keys(SOURCES) as Source[]).map(source => {
      const { title, icon: Icon, url, limit } = SOURCES[source];
      const chosen = source === 'handout_set' ? (session.handout_set ? [session.handout_set] : []) : session[source] ?? [];
      const options = catalog[source];
      const choices = options?.filter(item => !chosen.includes(item.id));
      const change = (ids: string[]) => patch(source === 'handout_set' ? { handout_set: ids[0] ?? null } : { [source]: ids });
      return <div key={source}>
        <h3><a href={url} target="_blank" rel="noopener noreferrer"><Icon size={16} />{title}<ArrowUpRight size={14} /></a></h3>
        {chosen.map(id => {
          const item = options?.find(row => row.id === id);
          const entry = <div className="campaign-session-entry" key={id}>
            {item ? <a href={path(source, id)} target="_blank" rel="noopener noreferrer">{item.label}<ArrowUpRight size={15} /></a>
              : <span>{options === undefined ? 'Загрузка…' : 'Недоступно'}</span>}
            {editing && <button aria-label={`Убрать · ${item?.label ?? title}`} onClick={() => change(chosen.filter(entry => entry !== id))}><X size={15} /></button>}
          </div>;
          if (source !== 'encounters' || !allowEnrollment || !item?.owned || !user) return entry;
          return <div key={id}>
            {entry}
            {shareableFile && <SessionBoardInvitation key={JSON.stringify([shareableFile.id, shareableFile.revision, user.id])}
              scope={scope} file={shareableFile} ownerId={user.id} encounterId={id} name={item.label} />}
            {!!session.characters?.length && <SessionEncounter key={JSON.stringify([id, user.id, ...session.characters])}
              encounterId={id} ownerId={user.id} characterIds={session.characters} />}
          </div>;
        })}
        {options === null && <button onClick={() => setRefresh(value => value + 1)}>Повторить загрузку</button>}
        {!editing && !chosen.length && <p className="campaign-muted">Пока не выбрано</p>}
        {editing && chosen.length < limit && (!chosen.length || !!choices?.length) && <select aria-label={title} value="" disabled={!choices?.length}
          onChange={event => change([...chosen, event.target.value])}>
          <option value="" disabled>{choices?.length ? 'Добавить…' : options === undefined ? 'Загрузка…' : 'Нет доступных вариантов'}</option>
          {choices?.map(row => <option value={row.id} key={row.id}>{row.label}</option>)}
        </select>}
      </div>;
    })}
    <p className="campaign-muted">Комплекты доступны в этом браузере. Ссылка на сессию не открывает листы героев, бои и раздатки.</p>
  </section>;
}

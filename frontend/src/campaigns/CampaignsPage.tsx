import { lazy, Suspense, useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, Navigate, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ArrowLeft, ArrowUpRight, BookOpen, CalendarDays, ChevronDown, ChevronRight, Coins, Compass, Copy, Download, Eye, EyeOff, File as FileIcon, FileText, Folder, History, Image as ImageIcon, LayoutDashboard, Link2, Map as MapIcon, Menu, Plus, Save, Search, Settings2, Share2, Trash2, Upload, X } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { CampaignError, campaignsApi, exchangeInvitation, invitationURL } from './api';
import { KIND_LABEL, type Campaign, type CampaignFile, type CampaignView, type FileKind, type FileSummary } from './types';
import Modal from './Modal';
import Markdown from './Markdown';
import ReferencePicker from './ReferencePicker';
import MapCanvas from './MapCanvas';
import BoardCanvas from './BoardCanvas';
import { AppearanceDialog, CampaignIcon } from './Appearance';
import ContextMenu, { menuPosition, type MenuPosition } from './ContextMenu';
import { formatMarkdown, TEXT_FORMATS, type TextFormat } from './formatting';
import './campaigns.css';
import { parseSessionBoardInvite } from './sessionBoardInvite';
import InvitationFog, { type FogPlan } from './InvitationFog';
import Session, { SessionIndex } from './Session';
import Treasury from './Treasury';
import { acknowledgeSave, readDraft, writeDraft } from './drafts';

const PdfViewer = lazy(() => import('./PdfViewer'));

const ICONS = { folder: Folder, page: FileText, template: Copy, map: MapIcon, board: LayoutDashboard, asset: FileIcon, session: CalendarDays, treasury: Coins };
const errorText = (reason: unknown) => reason instanceof Error ? reason.message : 'Не удалось выполнить действие';
function downloadMarkdown(file: CampaignFile) {
  const url = URL.createObjectURL(new Blob([file.content.markdown || ''], { type: 'text/markdown;charset=utf-8' }));
  const link = document.createElement('a'); link.href = url; link.download = `${file.name}.md`; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function downloadDraft(file: CampaignFile) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(file, null, 2)], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url; link.download = `draft-${file.id}-v${file.revision}.json`; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function CampaignIndex() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [query, setQuery] = useState('');
  useEffect(() => { document.title = 'Кампании · Bag of Holding'; }, []);
  const load = useCallback(() => {
    if (!user) { setLoading(false); return; }
    setLoading(true); setError('');
    void campaignsApi.list().then(setCampaigns).catch(reason => setError(errorText(reason))).finally(() => setLoading(false));
  }, [user]);
  useEffect(load, [load]);
  async function create(event: FormEvent) {
    event.preventDefault(); setBusy(true); setError('');
    try { const campaign = await campaignsApi.create(name, description); navigate(`/campaigns/${campaign.id}`); }
    catch (reason) { setError(errorText(reason)); } finally { setBusy(false); }
  }
  const visible = campaigns.filter(campaign => `${campaign.name} ${campaign.description}`.toLowerCase().includes(query.toLowerCase()));
  return <div className="campaigns campaign-index">
    <section className="campaign-index-hero" aria-labelledby="campaign-index-title"><img src="/images/home/campaigns.jpg" alt="" /><div><Compass size={30} strokeWidth={1.3} aria-hidden="true" /><p className="campaign-eyebrow">ВАША КОЛЛЕКЦИЯ МИРОВ</p><h1 id="campaign-index-title">Кампании</h1><p>Карты, истории и тайны вашего мира.<br />Всё, что нужно мастеру перед следующей встречей.</p><div className="campaign-index-actions">{user ? <button className="campaign-primary" onClick={() => setCreating(true)}><Plus size={17} />Создать кампанию</button> : <Link className="campaign-primary" to="/login" state={{ from: { pathname: '/campaigns' } }}>Войти и создать кампанию<ArrowUpRight size={17} /></Link>}<a href="#campaign-collection">{user ? 'Мои кампании' : 'Как устроена кампания'} ↓</a></div></div></section>
    <div className="campaign-index-notes"><span><MapIcon size={18} />Карты с пинами</span><span><FileText size={18} />Вики и шаблоны</span><span><LayoutDashboard size={18} />Доски связей</span><span><EyeOff size={18} />Секреты мастера</span></div>
    <div className="campaign-collection-bar" id="campaign-collection"><h2>{user ? 'Мои кампании' : 'Каждому миру — своё место'}{user && !loading && <span>{campaigns.length}</span>}</h2>{user && <label className="campaign-search"><Search size={16} /><input aria-label="Поиск кампаний" value={query} onChange={event => setQuery(event.target.value)} placeholder="Найти кампанию…" /></label>}</div>
    {error && <div className="campaign-error" role="alert">{error} <button onClick={load}>Повторить</button></div>}
    {!user ? <div className="campaign-welcome"><Compass size={48} strokeWidth={1} /><h2>Место для вашего следующего приключения</h2><p>Соберите карты с пинами, заметки о мире, секреты и доски связей. Делитесь с игроками только тем, что им пора узнать.</p><Link className="campaign-primary" to="/login" state={{ from: { pathname: '/campaigns' } }}>Войти и создать кампанию</Link></div>
      : loading ? <p role="status">Загрузка кампаний…</p> : campaigns.length ? <div className="campaign-collection-grid">{visible.map(campaign => <Link to={`/campaigns/${campaign.id}`} className="campaign-world-card" key={campaign.id}><span className="campaign-world-emblem"><BookOpen size={30} strokeWidth={1.2} /></span><h3>{campaign.name}</h3><p>{campaign.description || 'Мир ждёт своей истории.'}</p><small>{campaign.updated_at && `Обновлено ${new Date(campaign.updated_at).toLocaleDateString('ru-RU')}`}</small><span className="campaign-world-open">Открыть кампанию<ArrowUpRight size={17} /></span></Link>)}{!visible.length && <p className="campaign-empty">Кампании не найдены. Попробуйте другое название.</p>}</div>
      : <div className="campaign-welcome"><Compass size={54} strokeWidth={1} /><h2>Начните с вашего мира</h2><p>Создайте кампанию, загрузите карту и отметьте первое место. Страницы и доски помогут подготовить всё остальное.</p><button onClick={() => setCreating(true)} className="campaign-primary"><Plus size={17} />Первая кампания</button></div>}
    {creating && <Modal title="Новая кампания" onClose={() => setCreating(false)}><form onSubmit={event => void create(event)}><label>Название<input autoFocus required maxLength={200} value={name} onChange={event => setName(event.target.value)} placeholder="Например, Хроники Туманного берега" /></label><label>О кампании<textarea rows={4} maxLength={4000} value={description} onChange={event => setDescription(event.target.value)} placeholder="О чём этот мир и предстоящее приключение" /></label>{error && <p role="alert">{error}</p>}<footer><button type="button" onClick={() => setCreating(false)}>Отмена</button><button className="campaign-primary" disabled={busy}>{busy ? 'Создание…' : 'Создать кампанию'}</button></footer></form></Modal>}
  </div>;
}

function FileTree({ files, current, select, query, templates }: { files: FileSummary[]; current?: string; select: (id: string) => void; query: string; templates: boolean }) {
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const visible = files.filter(file => templates ? file.kind === 'template' : file.kind !== 'template');
  const toggle = (id: string) => setClosed(previous => { const next = new Set(previous); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  const render = (rows: FileSummary[], level = 0): React.ReactNode => rows.map(file => {
    const Icon = ICONS[file.kind];
    return <div key={file.id}><div className={`campaign-tree-row ${current === file.id ? 'is-active' : ''}`} style={{ paddingLeft: 8 + level * 14 }}>
      {file.kind === 'folder' && !query ? <button className="campaign-tree-toggle" aria-label={`${closed.has(file.id) ? 'Развернуть' : 'Свернуть'} ${file.name}`} aria-expanded={!closed.has(file.id)} onClick={() => toggle(file.id)}>{closed.has(file.id) ? <ChevronRight size={14} /> : <ChevronDown size={14} />}</button> : <span className="campaign-tree-spacer" />}
      <button className="campaign-tree-file" aria-current={current === file.id ? 'page' : undefined} onClick={() => select(file.id)}><CampaignIcon name={file.icon} fallback={Icon} size={16} /><span>{file.name}</span>{file.hidden && <EyeOff size={13} aria-label="Скрыт" />}</button>
    </div>{file.kind === 'folder' && !closed.has(file.id) && !query && !templates && render(visible.filter(child => child.parent_id === file.id), level + 1)}</div>;
  });
  const matches = query ? visible.filter(file => file.name.toLowerCase().includes(query.toLowerCase())) : templates ? visible : visible.filter(file => !file.parent_id);
  return <nav aria-label={templates ? 'Шаблоны кампании' : 'Файлы кампании'} className="campaign-tree">{render(matches)}{!matches.length && <p className="campaign-tree-empty">{query ? 'Ничего не найдено' : templates ? 'Шаблоны появятся здесь' : 'Пока нет файлов'}</p>}</nav>;
}

function CreateFileModal({ scope, files, parent, upload, template, session, onCreated, onClose }: { scope: string; files: FileSummary[]; parent: string | null; upload?: boolean; template?: CampaignFile; session?: boolean; onCreated: (file: CampaignFile) => void; onClose: () => void }) {
  const [kind, setKind] = useState<FileKind>(upload ? 'map' : session ? 'session' : 'page');
  const [name, setName] = useState(template ? `${template.name} — копия` : '');
  const [folder, setFolder] = useState(parent || '');
  const [chosen, setChosen] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [progress, setProgress] = useState('');
  async function submit(event: FormEvent) {
    event.preventDefault(); setError(''); setBusy(true);
    try {
      if (upload) {
        if (!chosen.length) throw new Error('Выберите файл для загрузки');
        for (let i = 0; i < chosen.length; i++) {
          setProgress(`Загрузка ${i + 1} из ${chosen.length}: ${chosen[i].name}${kind === 'map' ? '. Подготовка тайлов…' : ''}`);
          const created = await campaignsApi.upload(scope, chosen[i], kind, folder || null); onCreated(created);
          setChosen(previous => previous.filter(file => file !== chosen[i]));
        }
      } else onCreated(await campaignsApi.createFile(scope, name, template ? 'page' : kind, folder || null, template?.content || {}, template?.icon));
      onClose();
    } catch (reason) { setError(errorText(reason)); } finally { setBusy(false); }
  }
  return <Modal title={upload ? 'Загрузить в кампанию' : template ? 'Страница из шаблона' : 'Новый файл'} onClose={() => { if (!busy) onClose(); }}><form onSubmit={event => void submit(event)}>
    {!template && <label>Тип<select value={kind} disabled={busy} onChange={event => setKind(event.target.value as FileKind)}>{(upload ? ['map', 'asset', 'page', 'template'] : ['page', 'session', 'treasury', 'folder', 'board', 'template']).map(value => <option value={value} key={value}>{KIND_LABEL[value as FileKind]}</option>)}</select></label>}
    {kind === 'session' && <p className="campaign-muted">Новая сессия скрыта от игроков. Её можно открыть после подготовки материалов.</p>}
    {kind === 'treasury' && <p className="campaign-muted">Общий запас монет и предметов. Чтобы показать его игрокам, снимите флажок «Скрытый файл» в настройках казны.</p>}
    {upload ? <><label>Файлы<input type="file" required multiple disabled={busy} accept={kind === 'map' ? '.png,.jpg,.jpeg' : kind === 'page' || kind === 'template' ? '.md' : '.png,.jpg,.jpeg,.webp,.gif,.pdf,.mp4,.mp3'} onChange={event => setChosen(Array.from(event.target.files || []))} /></label><p className="campaign-muted">{kind === 'map' ? 'PNG или JPG до 8192 × 8192. Карта будет подготовлена для плавного масштабирования.' : kind === 'page' || kind === 'template' ? 'Markdown (.md), UTF-8, до 1 МБ.' : 'PDF, GIF, MP4, MP3, PNG, JPG или WebP. До 128 МБ на файл.'}</p></>
      : <label>Название<input required autoFocus value={name} maxLength={200} onChange={event => setName(event.target.value)} /></label>}
    <label>Папка<select value={folder} onChange={event => setFolder(event.target.value)}><option value="">Корень кампании</option>{files.filter(file => file.kind === 'folder').map(file => <option key={file.id} value={file.id}>{file.name}</option>)}</select></label>
    {error && <p role="alert" className="campaign-error">{error}</p>}{busy && <p role="status">{progress || 'Создание…'}</p>}<footer><button type="button" disabled={busy} onClick={onClose}>Отмена</button><button className="campaign-primary" disabled={busy}>{upload ? 'Загрузить' : 'Создать'}</button></footer>
  </form></Modal>;
}

function ShareModal({ scope, file, dirty, onClose, sessionOnly, files }: { scope: string; files: FileSummary[]; file?: CampaignFile | null; dirty: boolean; onClose: () => void; sessionOnly?: boolean }) {
  const [target, setTarget] = useState(file && file.kind !== 'folder' && file.kind !== 'template' ? file.id : '');
  const [url, setUrl] = useState(''); const [error, setError] = useState(''); const [busy, setBusy] = useState(false); const [message, setMessage] = useState('');
  const [fog, setFog] = useState<FogPlan>();
  const changeFog = (plan?: FogPlan) => { setFog(plan); setUrl(''); setMessage(''); setError(''); };
  async function generate() {
    setBusy(true); setError(''); setMessage('');
    try { const { token } = fog && target
      ? await campaignsApi.shareFog(scope, target, fog.map, fog.revision, fog.cells)
      : await campaignsApi.share(scope, target || null); setUrl(invitationURL(window.location.origin, token)); }
    catch (reason) { setError(errorText(reason)); } finally { setBusy(false); }
  }
  async function revoke() {
    setBusy(true); setError('');
    try { await campaignsApi.revoke(scope, target || null); setUrl(''); setMessage(target ? 'Все ссылки на этот файл отозваны.' : 'Все ссылки кампании и отдельных файлов отозваны.'); }
    catch (reason) { setError(errorText(reason)); } finally { setBusy(false); }
  }
  return <Modal title={sessionOnly ? 'Показать игрокам' : 'Доступ по ссылке'} onClose={onClose}>
    {!sessionOnly && <label>Что открыть<select disabled={busy} value={target} onChange={event => { setTarget(event.target.value); changeFog(); }}><option value="">Всю кампанию</option>{file && !['folder', 'template'].includes(file.kind) && <option value={file.id}>Только «{file.name}»</option>}</select></label>}
    {target && file?.kind === 'session' ? <p>Любой человек со ссылкой увидит название сессии, дату, этап, текст для игроков, отмеченные материалы и общие броски. Скрытые файлы и заметки мастера останутся за ширмой.</p>
      : <><p>Любой человек со ссылкой сможет просматривать материалы. Скрытые файлы, скрытые папки, шаблоны и секреты мастера ему недоступны.</p><p className="campaign-muted">{target ? 'Ссылка на отдельный файл открывает только его и встроенные изображения.' : 'Ссылка на кампанию открывает все видимые файлы, включая материалы вне сессии.'}</p></>}
    {dirty && <p className="campaign-hint">Сначала сохраните изменения: ссылка показывает сохранённую версию.</p>}
    {target && file && !dirty && <InvitationFog key={target} scope={scope} file={file} files={files}
      disabled={busy} plan={fog} onChange={changeFog} />}
    <button className="campaign-primary" disabled={busy || dirty || (fog && !fog.cells.length)} onClick={() => void generate()}>Создать ссылку</button>
    {url && <label>Ссылка для просмотра<input value={url} readOnly onFocus={event => event.target.select()} /><button onClick={() => void navigator.clipboard.writeText(url).then(() => setMessage('Ссылка скопирована.')).catch(() => setMessage('Выделите и скопируйте ссылку из поля.'))}><Copy size={15} />Скопировать</button><a href={url} target="_blank" rel="noopener noreferrer">Проверить просмотр →</a></label>}
    {error && <p role="alert">{error}</p>}{message && <p role="status">{message}</p>}<footer><button disabled={busy} className="campaign-danger" onClick={() => void revoke()}>{target ? 'Отозвать ссылки файла' : 'Отозвать все ссылки кампании'}</button></footer>
  </Modal>;
}

function VersionsModal({ scope, file, onRestore, onClose }: { scope: string; file: CampaignFile; onRestore: (file: CampaignFile) => void; onClose: () => void }) {
  const [versions, setVersions] = useState<{ revision: number; created_at: string }[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { void campaignsApi.versions(scope, file.id).then(setVersions).catch(reason => setError(errorText(reason))); }, [scope, file.id]);
  async function restore(revision: number) {
    setBusy(true);
    try { const old = await campaignsApi.version(scope, file.id, revision); onRestore({ ...file, name: old.name, icon: old.icon || null, content: old.content }); onClose(); }
    catch (reason) { setError(errorText(reason)); } finally { setBusy(false); }
  }
  return <Modal title="История файла" onClose={onClose}><p>Текущая версия: {file.revision}. Восстановление открывает черновик; проверьте его и сохраните.</p>{versions.map(version => <div className="campaign-version" key={version.revision}><span>Версия {version.revision} · {new Date(version.created_at).toLocaleString('ru-RU')}</span><button disabled={busy} onClick={() => void restore(version.revision)}>Восстановить</button></div>)}{!versions.length && <p>Предыдущих версий пока нет.</p>}{error && <p role="alert">{error}</p>}</Modal>;
}

function CampaignWorkspace({ scope, guest = false, board }: { scope: string; guest?: boolean; board?: BoardInvite }) {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const { hash } = useLocation();
  const setParams = useCallback((values: { file?: string }, options?: { replace: boolean }) => {
    navigate({ search: values.file ? '?file=' + encodeURIComponent(values.file) : '', hash: guest ? hash : '' }, options);
  }, [guest, hash, navigate]);
  const requestedFile = params.get('file') || '';
  const selectedID = /^[a-zA-Z0-9_-]{1,80}$/.test(requestedFile) ? requestedFile : undefined;
  const [view, setView] = useState<CampaignView>();
  const [saved, setSaved] = useState<CampaignFile>();
  const [draft, setDraft] = useState<CampaignFile>();
  const [loading, setLoading] = useState(true);
  const [fileLoading, setFileLoading] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState('');
  const [templates, setTemplates] = useState(false);
  const [sidebar, setSidebar] = useState(false);
  const [modal, setModal] = useState<'create' | 'session' | 'present' | 'upload' | 'share' | 'settings' | 'delete' | 'references' | 'versions' | 'template' | 'appearance' | null>(null);
  const [textMenu, setTextMenu] = useState<MenuPosition>();
  const textRef = useRef<HTMLTextAreaElement>(null);
  const mainRef = useRef<HTMLElement>(null);
  const currentSelection = useRef(selectedID);
  const newDocument = useRef<string>();
  currentSelection.current = selectedID;
  const caret = useRef({ start: 0, end: 0 });
  const dirty = !!draft && !!saved && JSON.stringify(draft) !== JSON.stringify(saved);
  const draftKey = draft && !guest ? `campaign-draft:${draft.campaign_id}:${draft.id}` : null;
  const loadView = useCallback(async () => { const next = await campaignsApi.view(scope); setView(next); return next; }, [scope]);
  useEffect(() => {
    let live = true; setLoading(true); setView(undefined); setError('');
    void campaignsApi.view(scope).then(next => { if (live) setView(next); }).catch(reason => { if (live) setError(errorText(reason)); }).finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [scope]);
  useEffect(() => {
    if (!selectedID) { setSaved(undefined); setDraft(undefined); setFileLoading(false); return; }
    let live = true; setFileLoading(true); setSaved(undefined); setDraft(undefined); setError(''); setMessage(''); setEditing(false); setTextMenu(undefined); caret.current = { start: 0, end: 0 };
    void campaignsApi.file(scope, selectedID).then(file => {
      if (!live) return;
      setSaved(file); let local: CampaignFile | undefined;
      if (!guest) { try { local = readDraft(`campaign-draft:${file.campaign_id}:${file.id}`); } catch { /* Server file remains available. */ } }
      if (local && local.id === file.id && local.kind === file.kind) { setDraft(local); setEditing(true); if (local.revision === file.revision) setMessage('Восстановлен несохранённый черновик из этого браузера.'); }
      else { setDraft(file); if (file.id === newDocument.current) { setEditing(true); newDocument.current = undefined; } }
    }).catch(reason => { if (live) setError(errorText(reason)); }).finally(() => { if (live) setFileLoading(false); });
    return () => { live = false; };
  }, [scope, selectedID, guest]);
  // Keep the player screen current without ever reading owner drafts. A
  // withdrawn grant removes already open materials on the next refresh.
  useEffect(() => {
    if (!guest) return;
    let active = true;
    let pending = false;
    const refresh = async () => {
      if (pending || document.hidden) return;
      pending = true;
      try {
        const next = await campaignsApi.view(scope);
        if (!active) return;
        const current = next.files.find(item => item.id === selectedID);
        setView(next);
        if (selectedID && !current) {
          setDraft(undefined); setSaved(undefined);
          setParams(next.file_id ? { file: next.file_id } : {}, { replace: true });
        } else if (current && (saved?.revision !== current.revision || saved?.kind === 'session' || next.file_id)) {
          // A linked document can be hidden or removed without changing the
          // session revision. Recheck its projected content, including pins.
          const file = await campaignsApi.file(scope, current.id);
          if (!active) return;
          setSaved(file); setDraft(file);
        }
        setError('');
      } catch (reason) {
        if (!active) return;
        if (reason instanceof CampaignError && [401, 403, 404].includes(reason.status)) {
          setView(undefined); setDraft(undefined); setSaved(undefined);
        }
        setError(errorText(reason));
      } finally { pending = false; }
    };
    const timer = window.setInterval(() => void refresh(), 10000);
    window.addEventListener('online', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      active = false; clearInterval(timer);
      window.removeEventListener('online', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [scope, selectedID, guest, saved?.kind, saved?.revision, setParams]);
  useEffect(() => {
    if (!draftKey || !draft) return;
    try { writeDraft(draftKey, dirty ? draft : undefined); }
    catch { setMessage('Не удалось сохранить черновик в браузере. Сохраните файл на сервер.'); }
  }, [draftKey, draft, dirty]);
  useEffect(() => {
    if (!dirty) return;
    const handler = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', handler); return () => window.removeEventListener('beforeunload', handler);
  }, [dirty]);
  useEffect(() => { document.title = `${draft?.name || view?.campaign.name || 'Кампании'} · Bag of Holding`; }, [draft?.name, view?.campaign.name]);
  useEffect(() => { mainRef.current?.scrollTo({ top: 0 }); }, [selectedID]);
  useEffect(() => { if (view?.file_id && !selectedID) setParams({ file: view.file_id }, { replace: true }); }, [view?.file_id, selectedID, setParams]);
  const select = (id: string) => { setParams({ file: id }); setSidebar(false); };
  async function save() {
    if (!draft || busy) return;
    const submitted = draft;
    setBusy(true); setError('');
    try {
      const next = await campaignsApi.save(scope, submitted);
      // Typing or switching files while a request is in flight must not discard
      // the newer draft. Advance its base revision after the accepted save.
      if (draftKey) try { acknowledgeSave(draftKey, submitted, next); } catch { /* Keep in-memory draft. */ }
      if (currentSelection.current === next.id) {
        setSaved(next);
        setDraft(current => !current || current.id !== next.id ? current : JSON.stringify(current) === JSON.stringify(submitted) ? next : { ...current, revision: next.revision, updated_at: next.updated_at });
        setMessage('');
      }
      await loadView();
    }
    catch (reason) {
      if (reason instanceof CampaignError && reason.status === 409 && currentSelection.current === submitted.id) {
        try {
          const current = await campaignsApi.file(scope, submitted.id);
          if (currentSelection.current === submitted.id) { setSaved(current); setMessage(''); }
        } catch { setError(errorText(reason)); }
      } else setError(errorText(reason));
    } finally { setBusy(false); }
  }
  function created(file: CampaignFile) {
    if (file.kind === 'session' || file.kind === 'treasury') newDocument.current = file.id;
    void loadView().catch(reason => setError(errorText(reason))); setTemplates(file.kind === 'template'); select(file.id);
  }
  function insert(value: string) {
    if (!draft) return;
    const text = draft.content.markdown || '';
    const { start, end } = caret.current;
    setDraft({ ...draft, content: { markdown: text.slice(0, start) + value + text.slice(end) } });
    caret.current = { start: start + value.length, end: start + value.length };
    requestAnimationFrame(() => { textRef.current?.focus(); textRef.current?.setSelectionRange(start + value.length, start + value.length); });
  }
  function format(kind: TextFormat) {
    if (!draft || guest) return;
    const result = formatMarkdown(draft.content.markdown || '', caret.current, kind);
    setEditing(true); setDraft({ ...draft, content: { markdown: result.text } }); caret.current = { start: result.start, end: result.end };
    requestAnimationFrame(() => { textRef.current?.focus(); textRef.current?.setSelectionRange(result.start, result.end); });
  }
  const parent = draft?.kind === 'folder' ? draft.id : draft?.parent_id || null;
  const files = view?.files || [];
  const active = draft;
  const textual = active?.kind === 'page' || active?.kind === 'template';
  function effectiveHidden(file: FileSummary): boolean {
    const visited = new Set<string>(); let row: FileSummary | undefined = file;
    while (row && !visited.has(row.id)) { if (row.hidden) return true; visited.add(row.id); row = files.find(other => other.id === row?.parent_id); }
    return false;
  }
  if (loading) return <div className="campaigns campaign-loading" role="status">Открываю кампанию…</div>;
  if (!view) return <div className="campaigns campaign-loading"><h1>Кампания недоступна</h1><p role="alert">{error}</p><Link to="/campaigns">Мои кампании</Link><button onClick={() => window.location.reload()}>Повторить</button></div>;
  return <div className="campaigns campaign-workspace">
    <aside className={`campaign-sidebar ${sidebar ? 'is-open' : ''}`}><div className="campaign-sidebar-top"><Link to="/campaigns"><ArrowLeft size={15} />Кампании</Link><button className="campaign-mobile-only" aria-label="Закрыть дерево файлов" onClick={() => setSidebar(false)}><X size={18} /></button></div>
      <div className="campaign-world-name"><Compass size={24} strokeWidth={1.3} /><button onClick={() => { setParams({}); setSidebar(false); }}>{view.campaign.name}</button></div>
      {guest ? <div className="campaign-guest-badge"><Eye size={14} />Просмотр по ссылке</div> : <div className="campaign-sidebar-actions"><button className="campaign-primary" onClick={() => setModal('create')}><Plus size={16} />Создать</button><button onClick={() => setModal('upload')}><Upload size={16} />Загрузить</button></div>}
      <label className="campaign-search"><Search size={16} /><input aria-label="Поиск файлов" value={query} onChange={event => setQuery(event.target.value)} placeholder="Найти файл…" /></label>
      <div className="campaign-file-tabs"><button aria-pressed={!templates} className={!templates ? 'is-active' : ''} onClick={() => setTemplates(false)}>Файлы</button>{!guest && <button aria-pressed={templates} className={templates ? 'is-active' : ''} onClick={() => setTemplates(true)}>Шаблоны</button>}</div>
      <FileTree files={files} current={selectedID} select={select} query={query} templates={templates} />
      <div className="campaign-sidebar-footer"><span>{files.filter(file => file.kind !== 'folder').length} файлов</span>{!guest && <button onClick={() => setModal('share')}><Share2 size={15} />Поделиться</button>}</div>
    </aside>
    <section ref={mainRef} className="campaign-main" aria-label="Содержимое кампании">
      <div className="campaign-document-bar"><button className="campaign-mobile-only" aria-label="Открыть дерево файлов" onClick={() => setSidebar(true)}><Menu size={19} /></button><div className="campaign-breadcrumb"><button onClick={() => setParams({})}>{view.campaign.name}</button>{active && <><ChevronRight size={13} /><span>{active.name}</span></>}</div><span className="campaign-save-state" role="status">{guest ? 'Только просмотр' : busy ? 'Сохранение…' : dirty ? 'Есть изменения · черновик в браузере' : 'Сохранено'}</span></div>
      {error && <div className="campaign-error" role="alert">{error}<button aria-label="Закрыть сообщение об ошибке" onClick={() => setError('')}><X size={16} /></button></div>}
      {message && <div className="campaign-notice" role="status">{message}<button aria-label="Закрыть уведомление" onClick={() => setMessage('')}><X size={15} /></button></div>}
      {!guest && draft && saved && draft.revision !== saved.revision && <div className="campaign-error" role="alert">
        <span>На сервере версия {saved.revision}. Ваш черновик версии {draft.revision} остался в браузере.</span>
        <button onClick={() => downloadDraft(draft)}>Скачать черновик</button>
        <button onClick={() => { setDraft(saved); setEditing(false); }}>Сбросить черновик и открыть сохранённую версию</button>
      </div>}
      {fileLoading ? <p className="campaign-loading" role="status">Загрузка файла…</p> : !active ? <div className="campaign-overview"><p className="campaign-eyebrow">{guest ? 'МИР КАМПАНИИ' : 'РАБОЧЕЕ ПРОСТРАНСТВО МАСТЕРА'}</p><h1>{view.campaign.name}</h1><p className="campaign-overview-description">{view.campaign.description || 'В этом месте собираются истории вашего мира.'}</p>
        <SessionIndex files={files} onSelect={select} onCreate={guest ? undefined : () => setModal('session')} />
        {!files.length ? <div className="campaign-empty"><MapIcon size={38} strokeWidth={1} /><h2>Начните с карты или первой истории</h2><p>Загрузите мир, добавьте места и свяжите их со страницами. Секреты останутся за ширмой мастера.</p>{!guest && <div><button className="campaign-primary" onClick={() => setModal('upload')}><Upload size={16} />Загрузить карту</button><button onClick={() => setModal('create')}><Plus size={16} />Создать страницу</button></div>}</div>
          : <div className="campaign-file-grid">{files.filter(file => file.kind !== 'template' && file.kind !== 'session').slice(0, 18).map(file => { const Icon = ICONS[file.kind]; return <button key={file.id} onClick={() => select(file.id)}>{file.kind === 'map' ? <img src={campaignsApi.media(scope, file.id, true)} alt="" /> : <CampaignIcon name={file.icon} fallback={Icon} size={26} />}<span>{file.name}</span><small>{KIND_LABEL[file.kind]}{effectiveHidden(file) ? ' · Скрыт' : ''}</small></button>; })}</div>}
      </div> : <>
        <header className="campaign-file-heading"><div className="campaign-file-title">{guest ? <span className="campaign-file-symbol"><CampaignIcon name={active.icon} fallback={ICONS[active.kind]} size={28} /></span> : <button className="campaign-file-symbol" aria-label="Изменить иконку файла" onClick={() => setModal('appearance')}><CampaignIcon name={active.icon} fallback={ICONS[active.kind]} size={28} /></button>}<div><p className="campaign-eyebrow">{KIND_LABEL[active.kind]}{effectiveHidden(active) ? ' · СКРЫТО ОТ ИГРОКОВ' : ''}</p><h1>{active.name}</h1></div></div>
          <div className="campaign-file-actions">{!guest && <>{active.kind !== 'asset' && <button aria-pressed={editing} onClick={() => setEditing(!editing)}><Eye size={16} />{editing ? 'Просмотр' : 'Редактировать'}</button>}{dirty && <button className="campaign-primary" onClick={() => void save()} disabled={busy || draft?.revision !== saved?.revision}><Save size={16} />Сохранить</button>}<button aria-label="Настройки файла" onClick={() => setModal('settings')}><Settings2 size={18} /></button><button aria-label="Поделиться файлом" onClick={() => setModal('share')}><Share2 size={17} /></button></>}{textual && <button aria-label="Скачать Markdown" onClick={() => downloadMarkdown(active)}><Download size={17} /></button>}</div>
        </header>
        {active.kind === 'template' && <div className="campaign-template-banner"><Copy size={18} /><span>Шаблон для новых страниц. Изменения копии не затрагивают оригинал.</span><button onClick={() => setModal('template')} disabled={dirty}>Создать страницу</button></div>}
        {textual && <div className={`campaign-writing ${editing ? 'is-editing' : ''}`} onContextMenu={event => { if (guest || (event.target as Element).closest('button,a')) return; if (event.target === textRef.current) caret.current = { start: textRef.current.selectionStart, end: textRef.current.selectionEnd }; setTextMenu({ ...menuPosition(event), trigger: textRef.current || event.currentTarget }); }}>
          {editing && !guest && <div className="campaign-editor"><div className="campaign-editor-toolbar">{TEXT_FORMATS.filter(item => ['bold', 'italic', 'heading', 'quote', 'secret', 'dice'].includes(item.id)).map(item => <button key={item.id} onMouseDown={event => event.preventDefault()} onClick={() => format(item.id)}>{item.label}</button>)}<button onClick={event => { const rect = event.currentTarget.getBoundingClientRect(); setTextMenu({ x: rect.left, y: rect.bottom, trigger: event.currentTarget }); }}>Форматирование<ChevronDown size={14} /></button><button onClick={() => setModal('references')}><Link2 size={15} />Ссылка / изображение</button></div>
            <label className="campaign-sr-only" htmlFor="campaign-markdown">Текст страницы в Markdown</label><textarea id="campaign-markdown" ref={textRef} value={active.content.markdown || ''} placeholder="# История начинается здесь…" spellCheck onSelect={event => { const input = event.currentTarget; caret.current = { start: input.selectionStart, end: input.selectionEnd }; }} onKeyDown={event => { if ((event.ctrlKey || event.metaKey) && ['b', 'i'].includes(event.key.toLowerCase())) { event.preventDefault(); format(event.key.toLowerCase() === 'b' ? 'bold' : 'italic'); } }} onChange={event => setDraft({ ...active, content: { markdown: event.target.value } })} />
            <details className="campaign-markdown-help"><summary>Синтаксис страницы</summary><p>Markdown: заголовки, списки, таблицы, ссылки и цитаты. Секрет: отдельные строки <code>:::secret</code> и <code>:::</code>. Бросок: <code>{'{{roll:2d6 + 3}}'}</code>. Файлы и сущности вставляются через «Ссылка / изображение».</p></details>
          </div>}
          <article className="campaign-article">{editing && <p className="campaign-preview-label">ПРЕДПРОСМОТР</p>}{active.content.markdown ? <Markdown text={active.content.markdown} scope={scope} fileId={active.id} files={files} onNavigate={select} guest={guest} /> : <div className="campaign-empty"><FileText size={32} strokeWidth={1} /><p>{guest ? 'На этой странице пока нет текста.' : 'У каждой истории есть начало. Нажмите «Редактировать», чтобы написать своё.'}</p></div>}</article>
        </div>}
        {active.kind === 'session' && <Session key={active.id} boardInvite={guest && active.id === view.file_id ? board : undefined} file={active} files={files} scope={scope} guest={guest} editing={editing}
          hidden={effectiveHidden} onNavigate={select} onChange={setDraft} dirty={dirty} onShare={() => setModal('present')} />}
        {active.kind === 'treasury' && <Treasury key={active.id} file={active} editing={editing && !guest} onChange={setDraft} />}
        {active.kind === 'map' && <MapCanvas key={active.id} file={active} files={files} scope={scope} editing={editing && !guest} editable={!guest} onEdit={() => setEditing(true)} onNavigate={select} onChange={pins => setDraft({ ...active, content: { ...active.content, pins } })} onFog={fog => setDraft({ ...active, content: { ...active.content, fog } })} />}
        {active.kind === 'board' && <BoardCanvas key={active.id} file={active} files={files} scope={scope} editing={editing && !guest} editable={!guest} onEdit={() => setEditing(true)} onFilesChanged={loadView} onNavigate={select} onChange={content => setDraft({ ...active, content })} />}
        {active.kind === 'folder' && <div className="campaign-folder-content">{files.filter(file => file.parent_id === active.id).map(file => { const Icon = ICONS[file.kind]; return <button key={file.id} onClick={() => select(file.id)}><CampaignIcon name={file.icon} fallback={Icon} size={18} /><span>{file.name}</span><ChevronRight size={15} /></button>; })}{!guest && <button onClick={() => setModal('create')}><Plus size={18} />Добавить в папку</button>}</div>}
        {active.kind === 'asset' && <div className="campaign-media-viewer">{active.mime?.startsWith('image/') ? <img src={campaignsApi.media(scope, active.id)} alt={active.name} /> : active.mime === 'application/pdf' ? <Suspense fallback={<p role="status">Загрузка просмотрщика PDF…</p>}><PdfViewer key={active.id} url={campaignsApi.media(scope, active.id)} name={active.name} /></Suspense> : active.mime?.startsWith('video/') ? <video controls preload="metadata" src={campaignsApi.media(scope, active.id)} /> : active.mime?.startsWith('audio/') ? <div className="campaign-audio"><ImageIcon size={34} /><h2>{active.name}</h2><audio controls preload="metadata" src={campaignsApi.media(scope, active.id)} /></div> : <p>Просмотр этого формата недоступен.</p>}<p className="campaign-muted">Исходный файл · {((active.size || 0) / 1024 / 1024).toFixed(1)} МБ</p><a className="campaign-download" href={`${campaignsApi.media(scope, active.id)}?download=1`}><Download size={16} />Скачать оригинал</a></div>}
      </>}
    </section>
    {textMenu && active && <ContextMenu position={textMenu} label={editing ? 'Форматирование' : 'Страница'} onClose={() => setTextMenu(undefined)} actions={[
      ...(editing ? TEXT_FORMATS.map(item => ({ label: item.label, run: () => format(item.id) })) : [{ label: 'Редактировать текст', run: () => { setEditing(true); requestAnimationFrame(() => textRef.current?.focus()); } }]),
      ...(editing ? [{ label: 'Вставить ссылку или изображение', run: () => setModal('references') }] : []), { label: 'Иконка страницы', run: () => setModal('appearance') },
    ]} />}
    {modal === 'appearance' && active && !guest && <AppearanceDialog title="Иконка файла" icon={active.icon} onIcon={icon => setDraft({ ...active, icon })} onClose={() => setModal(null)} />}
    {(modal === 'create' || modal === 'session' || modal === 'upload' || modal === 'template') && <CreateFileModal scope={scope} files={files} parent={parent} upload={modal === 'upload'} session={modal === 'session'} template={modal === 'template' ? active : undefined} onCreated={created} onClose={() => setModal(null)} />}
    {modal === 'present' && !guest && active?.kind === 'session' && <ShareModal scope={scope} files={files} file={active} dirty={dirty} sessionOnly onClose={() => setModal(null)} />}
    {modal === 'share' && <ShareModal scope={scope} files={files} file={active} dirty={dirty} onClose={() => setModal(null)} />}
    {modal === 'references' && <ReferencePicker files={files} onInsert={insert} onClose={() => setModal(null)} />}
    {modal === 'versions' && active && <VersionsModal scope={scope} file={active} onRestore={file => { setDraft(file); setEditing(true); setMessage('Версия восстановлена в черновик. Проверьте и сохраните.'); }} onClose={() => setModal(null)} />}
    {modal === 'settings' && active && <Modal title="Настройки файла" onClose={() => setModal(null)}><label>Название<input maxLength={200} value={active.name} onChange={event => setDraft({ ...active, name: event.target.value })} /></label><label>Папка<select value={active.parent_id || ''} onChange={event => setDraft({ ...active, parent_id: event.target.value || null })}><option value="">Корень кампании</option>{files.filter(file => file.kind === 'folder' && file.id !== active.id).map(file => <option key={file.id} value={file.id}>{file.name}</option>)}</select></label><label className="campaign-check"><input type="checkbox" checked={active.hidden} onChange={event => setDraft({ ...active, hidden: event.target.checked })} />Скрытый файл</label><p className="campaign-muted">Скрытый файл недоступен по ссылкам. Скрытая папка закрывает всё своё содержимое.</p><div className="campaign-settings-actions"><button onClick={() => setModal('versions')}><History size={16} />История версий</button><button className="campaign-danger" onClick={() => setModal('delete')}><Trash2 size={16} />Удалить файл</button>{dirty && <button onClick={() => { setDraft(saved); setMessage('Черновик сброшен.'); setModal(null); }}>Сбросить черновик</button>}</div><footer><button className="campaign-primary" onClick={() => setModal(null)}>Готово</button></footer><p className="campaign-muted">После закрытия нажмите «Сохранить» в панели файла.</p></Modal>}
    {modal === 'delete' && active && <Modal title="Удалить файл?" onClose={() => setModal(null)}><p>«{active.name}» исчезнет из кампании и станет недоступен по ссылкам. Непустую папку удалить нельзя.</p>{error && <p role="alert">{error}</p>}<footer><button onClick={() => setModal(null)}>Отмена</button><button className="campaign-danger" disabled={busy} onClick={() => { setBusy(true); void campaignsApi.remove(scope, active).then(async () => { if (draftKey) writeDraft(draftKey); setModal(null); setParams({}); await loadView(); }).catch(reason => setError(errorText(reason))).finally(() => setBusy(false)); }}>Удалить</button></footer></Modal>}
  </div>;
}

type BoardInvite = { id: string; token: string };
function GuestWorkspace({ secret, board }: { secret: string; board?: BoardInvite }) {
  const [scope, setScope] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    let pending = false;
    const refresh = async () => {
      if (pending) return;
      pending = true;
      try {
        const path = await exchangeInvitation(secret);
        if (active) { setScope(path); setError(''); }
      } catch (reason) {
        if (active) {
          if (reason instanceof CampaignError && [401, 403, 404].includes(reason.status)) setScope('');
          setError(errorText(reason));
        }
      } finally { pending = false; }
    };
    void refresh();
    const timer = window.setInterval(() => { if (!document.hidden) void refresh(); }, 9 * 60 * 1000);
    return () => { active = false; clearInterval(timer); };
  }, [secret]);
  if (scope) return <CampaignWorkspace key={scope} scope={scope} guest board={board} />;
  return error ? <div className="campaigns campaign-loading"><h1>Кампания недоступна</h1><p role="alert">{error}</p>
    <button onClick={() => window.location.reload()}>Повторить</button></div>
    : <div className="campaigns campaign-loading" role="status">Проверяю приглашение…</div>;
}

export default function CampaignsPage() {
  const { campaignId, token } = useParams();
  const { pathname, search, hash } = useLocation();
  if (token && /^[\w-]{43}$/.test(token)) {
    return <Navigate replace to={{ pathname: '/campaigns/share', search, hash: '#' + token }} />;
  }
  if (token || /^\/campaigns\/share\/?$/.test(pathname)) {
    const invite = parseSessionBoardInvite(hash);
    return <GuestWorkspace key={hash} secret={invite?.secret ?? ''} board={invite?.board} />;
  }
  return campaignId ? <CampaignWorkspace key={campaignId} scope={`/c/${campaignId}`} /> : <CampaignIndex />;
}

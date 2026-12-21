import { useEffect, useRef, useState } from 'react';
import { Cloud, Download, Upload, RefreshCw, Trash2 } from 'lucide-react';
import { apiClient } from '../api/client';
import './PrivateCopy.css';

const labels = {
  lab: 'Сцена и сохранённые попытки',
  library: 'Избранное, коллекции и фильтры',
  handouts: 'Комплекты раздаток и тиражи',
  sheet: 'Расположение блоков и закреплённые действия',
};
type Props = {
  kind: keyof typeof labels;
  scope: string;
  ownerId: string;
  disabled?: boolean;
  canSave?: boolean;
  beforeRestore?: () => unknown;
  read: () => unknown | Promise<unknown>;
  restore: (document: unknown) => void | Promise<void>;
};
type Saved = { revision: number; document?: unknown; updatedAt?: string };
function summary({ revision, updatedAt, document }: Saved) {
  return { revision, updatedAt, hasCopy: document != null };
}
type Operation = 'save' | 'restore' | 'delete';

export default function PrivateCopy(props: Props) {
  if (!props.ownerId || !props.scope) return null;
  return <CopyControls key={JSON.stringify([props.kind, props.ownerId, props.scope])} {...props} />;
}

// Read and write only on explicit request. Loading a sheet or opening a dialog
// must never upload a local draft or replace newer work on either device.
function CopyControls({kind, scope, ownerId, disabled, read, restore, beforeRestore, canSave = true}: Props) {
  const [open, setOpen] = useState(false);
  const [saved, setSaved] = useState<ReturnType<typeof summary>>();
  const [confirm, setConfirm] = useState<Operation>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const pending = useRef<AbortController | null>(null);
  const expectedLocal = useRef<unknown>(undefined);
  const latest = useRef({restore, beforeRestore, disabled});
  latest.current = {restore, beforeRestore, disabled};
  useEffect(() => () => { pending.current?.abort(); pending.current = null; }, []);
  const path = '/api/private-copies/' + kind + '/' + encodeURIComponent(scope);
  const hasCopy = saved?.hasCopy;
  const title = labels[kind];
  const perform = async (action: Operation | 'refresh') => {
    if (pending.current || disabled) return;
    if (action !== 'refresh' && (!saved || (!hasCopy && action !== 'save'))) return;
    if (action !== 'refresh' && action !== confirm && hasCopy) {
      try { if (action === 'restore') expectedLocal.current = beforeRestore?.(); }
      catch { setMessage('Не удалось проверить данные этого браузера.'); return; }
      setMessage(''); setConfirm(action); return;
    }
    const controller = new AbortController();
    const config = { signal: controller.signal, headers: { 'X-Copy-Owner': ownerId } };
    pending.current = controller;
    setBusy(true); setMessage(''); setConfirm(undefined);
    try {
      if (action === 'refresh') {
        const { data } = await apiClient.get<Saved>(path, config);
        if (!Number.isSafeInteger(data.revision) || data.revision < 0) throw Error();
        setSaved(summary(data));
      } else if (action === 'save') {
        const document = await read();
        if (controller.signal.aborted) return;
        const {data} = await apiClient.put<Saved>(path, { revision: saved!.revision, document }, config);
        setSaved(summary({ ...data, document }));
        setMessage('Копия сохранена. На другом устройстве выберите «Загрузить».');
      } else if (action === 'restore') {
        const {data} = await apiClient.get<Saved>(path, config);
        if (controller.signal.aborted) return;
        if (data.revision !== saved!.revision || !data.document) {
          setSaved(summary(data));
          setMessage('Копия изменилась. Проверьте дату и повторите загрузку.');
          return;
        }
        if (latest.current.disabled || latest.current.beforeRestore?.() !== expectedLocal.current) {
          setMessage('Данные на этом устройстве изменились. Проверьте их перед заменой.');
          return;
        }
        await latest.current.restore(data.document);
        setMessage('Копия загружена на это устройство.');
      } else {
        const {data} = await apiClient.delete<Saved>(path, { ...config, params: { revision: saved!.revision } });
        setSaved(summary({revision: data.revision}));
        setMessage('Копия удалена из аккаунта. Данные в этом браузере сохранены.');
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      const status = (error as {status?: number})?.status;
      if (status === 409 || action !== 'restore') setSaved(undefined);
      setMessage(status === 409 ? 'Копия изменилась на другом устройстве. Обновите данные.'
        : status === 413 ? 'Слишком большой объём данных для копии.'
        : status === 403 || status === 401 ? 'Войдите в аккаунт владельца и обновите страницу.'
        : error instanceof Error && error.message && !(error instanceof TypeError) && !(error instanceof SyntaxError)
          ? error.message : 'Не удалось проверить копию. Обновите данные и повторите попытку.');
    } finally {
      if (pending.current === controller) { pending.current = null; setBusy(false); }
    }
  };
  return <div className="boh-copy">
    <button type="button" className="boh-copy-toggle" aria-expanded={open} disabled={disabled || busy}
      onClick={() => {setOpen(!open); setConfirm(undefined); if (!open) void perform('refresh');}}>
      <Cloud size={16} aria-hidden /> Копия в аккаунте
    </button>
    {open && <div className="boh-copy-panel" role="group" aria-label={title} aria-busy={busy}>
      <strong>{title}</strong>
      <span>{hasCopy ? 'Сохранено ' + new Date(saved!.updatedAt!).toLocaleString('ru-RU')
        : saved ? 'В аккаунте пока нет копии.' : ''}</span>
      <span role="status">{busy ? 'Подождите…' : message}</span>
      {confirm ? <>
        <span>{confirm === 'delete' ? 'Удалить только копию из аккаунта?'
          : confirm === 'save' ? 'Заменить копию в аккаунте данными этого устройства?'
          : 'Заменить данные этого браузера копией из аккаунта?'}</span>
        <div>
          <button type="button" disabled={disabled || busy} onClick={() => void perform(confirm)}>{confirm === 'delete' ? 'Удалить копию' : 'Заменить'}</button>
          <button type="button" onClick={() => setConfirm(undefined)}>Отмена</button>
        </div>
      </> : <div>
        {saved && canSave && <button type="button" disabled={disabled || busy} onClick={() => void perform('save')}><Upload size={15} aria-hidden />Сохранить в аккаунте</button>}
        {hasCopy && <button type="button" disabled={disabled || busy} onClick={() => void perform('restore')}><Download size={15} aria-hidden />Загрузить</button>}
        <button type="button" disabled={disabled || busy} aria-label="Обновить данные копии" onClick={() => void perform('refresh')}><RefreshCw size={15} aria-hidden /></button>
        {hasCopy && <button type="button" disabled={disabled || busy} aria-label="Удалить копию из аккаунта" onClick={() => void perform('delete')}><Trash2 size={15} aria-hidden /></button>}
      </div>}
    </div>}
  </div>;
}

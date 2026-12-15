import { useState } from 'react';
import { Upload } from 'lucide-react';
import Modal from './Modal';
import { campaignsApi } from './api';
import type { FileSummary } from './types';
export default function BoardImagePicker({ files, scope, onSelect, onUploaded, onClose }: { files: FileSummary[]; scope: string; onSelect: (file: FileSummary) => void; onUploaded: () => Promise<unknown>; onClose: () => void }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const images = files.filter(file => file.kind === 'asset' && file.mime?.startsWith('image/'));
  return <Modal title="Изображение на дашборде" onClose={() => { if (!busy) onClose(); }}><p>Выберите изображение кампании или загрузите новое.</p>
    <label><Upload size={16} />Загрузить изображение<input type="file" accept=".png,.jpg,.jpeg,.gif,.webp" disabled={busy} onChange={event => {
      const file = event.target.files?.[0]; if (!file) return;
      setBusy(true); setError(''); void campaignsApi.upload(scope, file, 'asset', null).then(async created => { await onUploaded(); onSelect(created); }).catch(reason => setError((reason as Error).message)).finally(() => setBusy(false));
    }} /></label>{busy && <p role="status">Загрузка изображения…</p>}{error && <p role="alert">{error}</p>}
    <div className="campaign-image-picker">{images.map(file => <button type="button" disabled={busy} key={file.id} onClick={() => onSelect(file)}><img src={campaignsApi.media(scope, file.id, true)} alt="" loading="lazy" /><span>{file.name}</span></button>)}</div>
    {!images.length && <p>В кампании пока нет загруженных изображений.</p>}
  </Modal>;
}

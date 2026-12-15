import { useEffect, useState } from 'react';
import { apiClient } from '../api/client';
import { ReferenceItem } from '../components/EntityReferences';
import { REFERENCE_KIND, REFERENCE_LABEL, type ReferenceEntityType } from '../api/entityReferences';
import Modal from './Modal';
import type { FileSummary } from './types';

export default function ReferencePicker({ files, onInsert, onClose }: { files: FileSummary[]; onInsert: (text: string) => void; onClose: () => void }) {
  const [type, setType] = useState('file');
  const [query, setQuery] = useState('');
  const [items, setItems] = useState<{ id: string; name: string }[]>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    setItems([]); setError('');
    if (type === 'file' || type === 'image') { setLoading(false); return; }
    let live = true;
    setLoading(true);
    const timer = window.setTimeout(() => {
      const kind = type === 'character' ? 'characters-v3' : REFERENCE_KIND[type as ReferenceEntityType];
      void apiClient.get(`/api/${kind}`, { params: { search: query, limit: 20, fields: 'list' } }).then(({ data }) => {
        const result = Array.isArray(data) ? data : data[kind] || data.characters || data.items || data.effects || [];
        if (live) setItems(result.filter((item: { name: string }) => item.name.toLowerCase().includes(query.toLowerCase())).slice(0, 20));
      }).catch(() => { if (live) setError('Библиотека недоступна. Повторите поиск.'); }).finally(() => { if (live) setLoading(false); });
    }, 250);
    return () => { live = false; clearTimeout(timer); };
  }, [type, query]);
  const visible = type === 'file' || type === 'image' ? files.filter(file => file.kind !== 'folder' && (type !== 'image' || file.mime?.startsWith('image/')) && file.name.toLowerCase().includes(query.toLowerCase())) : items;
  function insert(item: { id: string; name: string }) {
    const label = item.name.replace(/[[\]\n]/g, '');
    onInsert(type === 'file' ? `[${label}](file:${item.id})` : type === 'image' ? `![${label}](file:${item.id})` : type === 'character' ? `[${label}](character:${item.id})` : `[${label}](entity:${type}:${item.id})`);
    onClose();
  }
  return <Modal title="Вставить ссылку или изображение" onClose={onClose}>
    <label>Источник<select value={type} onChange={event => setType(event.target.value)}><option value="file">Файлы кампании</option><option value="image">Изображения кампании</option>{Object.entries(REFERENCE_LABEL).filter(([key]) => key !== 'passive').map(([key, label]) => <option key={key} value={key}>{label}</option>)}<option value="character">Персонажи</option></select></label>
    <label>Поиск<input value={query} onChange={event => setQuery(event.target.value)} placeholder="Название…" /></label>
    {loading && <p role="status">Поиск в библиотеке…</p>}{error && <p role="alert">{error}</p>}
    <div className="campaign-reference-results">{visible.map(item => <div key={item.id}>{type in REFERENCE_LABEL ? <ReferenceItem compact reference={{ entity_type: type as ReferenceEntityType, entity_id: item.id, paths: [] }} /> : <span>{item.name}</span>}<button type="button" onClick={() => insert(item)}>Вставить</button></div>)}</div>
    {!loading && !visible.length && <p>Ничего не найдено. Для изображения сначала загрузите файл в кампанию.</p>}
  </Modal>;
}

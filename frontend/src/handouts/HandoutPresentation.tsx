import { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { ArrowLeft, ArrowRight, FlipHorizontal, X } from 'lucide-react';
import DialogShell from '../components/DialogShell';
import HandoutThumbnail from './HandoutThumbnail';
import { handoutsApi } from './api';
import { CARD_HEIGHT, cardWidth, handoutDisplayName, type HandoutRecord } from './model';

export function PublicHandout({ id, onClose }: { id: string; onClose: () => void }) {
  const [row, setRow] = useState<HandoutRecord | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!/^[a-z0-9-]{1,64}$/i.test(id)) { setFailed(true); return; }
    let active = true;
    void handoutsApi.get(id).then(record => {
      if (!active) return;
      if (record.public && record.id === id) setRow(record);
      else setFailed(true);
    }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [id]);
  if (row) return <HandoutPresentation rows={[row]} onClose={onClose} />;
  return <div className="handouts h-empty">
    {failed ? <><p role="alert">Не удалось открыть общую раздатку. Проверьте ссылку и доступ.</p>
      <Link to="/handouts" className="h-button">К раздаткам</Link></> : <p role="status">Открываем раздатку…</p>}
  </div>;
}

export default function HandoutPresentation({ rows, onClose }: { rows: HandoutRecord[]; onClose: () => void }) {
  const [index, setIndex] = useState(0);
  const [side, setSide] = useState<'front' | 'back'>('back');
  const row = rows[index];
  const move = useCallback((offset: number) => {
    if (!rows[index + offset]) return;
    setIndex(index + offset);
    setSide('back');
  }, [index, rows]);
  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        event.preventDefault();
        move(event.key === 'ArrowLeft' ? -1 : 1);
      }
    };
    document.addEventListener('keydown', handleKey);
    return () => document.removeEventListener('keydown', handleKey);
  }, [move]);
  useEffect(() => {
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = previous; };
  }, []);
  return createPortal(<DialogShell className="h-presentation handouts" label="Показ игрокам" onCancel={onClose} initialFocus="dialog">
    <div className="h-presentation__layout">
      <div className="h-presentation__stage">
        <div style={{ width: `min(100%, ${100 * cardWidth(row.document.format) / CARD_HEIGHT}cqh)` }} role="img"
          aria-label={`${handoutDisplayName(row)} · ${side === 'back' ? 'Рубашка' : 'Лицевая сторона'}`}>
          <HandoutThumbnail document={row.document} side={side} />
        </div>
      </div>
      <div className="h-presentation__controls">
        {rows.length > 1 && <>
          <button aria-label="Предыдущая раздатка" disabled={!index} onClick={() => move(-1)}><ArrowLeft size={18} aria-hidden /></button>
          <span role="status">{index + 1} / {rows.length}</span>
          <button aria-label="Следующая раздатка" disabled={index === rows.length - 1} onClick={() => move(1)}><ArrowRight size={18} aria-hidden /></button>
        </>}
        <button onClick={() => setSide(side === 'back' ? 'front' : 'back')}><FlipHorizontal size={17} aria-hidden />Перевернуть</button>
        <button aria-label="Завершить показ" onClick={onClose}><X size={19} aria-hidden /></button>
      </div>
    </div>
  </DialogShell>, document.body);
}

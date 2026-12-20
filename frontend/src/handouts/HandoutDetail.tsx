import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { Copy, Download, Link2, Pencil, Presentation, Printer, Trash2, X } from 'lucide-react';
import DialogShell from '../components/DialogShell';
import '../contexts/DiceDialog.css';
import HandoutCard from './HandoutCard';
import { downloadHandoutJson } from './HandoutExport';
import { cardWidth, FORMAT_LABELS, handoutDisplayName, type HandoutRecord } from './model';

export default function HandoutDetail({ row, owned, selected, removing, error, onClose, onSelect, onPrint, onRemove, onShow }: {
  row: HandoutRecord; owned: boolean; selected: boolean; removing: boolean; error?: string;
  onClose: () => void; onSelect: () => void; onPrint: () => void; onRemove: () => void; onShow: () => void;
}) {
  const [linkStatus, setLinkStatus] = useState<'copied' | 'manual' | null>(null);
  const playerLink = new URL(`/handouts?show=${encodeURIComponent(row.id)}`, window.location.origin).href;
  const copyLink = async () => {
    try { await navigator.clipboard.writeText(playerLink); setLinkStatus('copied'); }
    catch { setLinkStatus('manual'); }
  };
  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = previousOverflow; };
  }, []);
  const name = handoutDisplayName(row), d = row.document;
  return createPortal(<DialogShell label={name} onCancel={onClose} className="h-handout-dialog handouts">
    <header className="h-detail-header"><div><p className="h-help">{d.category || 'Раздатка'}</p><h2>{name}</h2></div>
      <button type="button" aria-label="Закрыть просмотр раздатки" onClick={onClose}><X size={22} aria-hidden /></button></header>
    {error&&<p role="alert" className="h-message h-message--error">{error}</p>}
    <div className="h-detail-body"><div className="h-detail-cards">
      {(['front', 'back'] as const).map(side => <figure key={side}><figcaption>{side === 'front' ? 'Лицевая сторона' : 'Рубашка'}</figcaption><div className="h-detail-card-scroll"><HandoutCard document={d} side={side} /></div></figure>)}
    </div><aside className="h-detail-info"><dl><div><dt>Формат</dt><dd>{FORMAT_LABELS[d.format]}</dd></div><div><dt>Размер</dt><dd>{cardWidth(d.format).toFixed(2)} × 66 мм</dd></div>
      <div><dt>Доступ</dt><dd>{row.public ? 'Общая раздатка' : 'Личная раздатка'}</dd></div>{d.backFooter && <div><dt>Подпись</dt><dd>{d.backFooter}</dd></div>}
      {d.source && <div><dt>Источник</dt><dd><Link to={`/entity/${d.source.kind}/${d.source.id}`} onClick={onClose}>{d.source.name}</Link></dd></div>}</dl>
      <div className="h-detail-actions"><Link className="h-button h-primary" to={`/handouts/${row.id}`} onClick={onClose}>{owned ? <Pencil size={17} aria-hidden /> : <Copy size={17} aria-hidden />}{owned ? 'Редактировать' : 'Открыть и создать копию'}</Link>
        <button type="button" onClick={onShow}><Presentation size={17} aria-hidden />Показать игрокам</button>
        {row.public && <>
          <button type="button" onClick={() => void copyLink()}><Link2 size={17} aria-hidden />Ссылка для игроков</button>
          {linkStatus === 'copied' && <span role="status">Ссылка скопирована</span>}
          {linkStatus === 'manual' && <input readOnly aria-label="Ссылка для игроков" value={playerLink} onFocus={e => e.currentTarget.select()} />}
        </>}
        <button type="button" onClick={onPrint}><Printer size={17} aria-hidden />Печать и PDF</button>
        <button type="button" onClick={() => downloadHandoutJson(d)}><Download size={17} aria-hidden />Скачать JSON</button>
        <label className="h-checkline"><input type="checkbox" checked={selected} onChange={onSelect} />В общий лист печати</label>
        {owned && <button type="button" className="h-danger" disabled={removing} onClick={onRemove}><Trash2 size={17} aria-hidden />{removing ? 'Удаляем…' : 'Удалить раздатку'}</button>}
      </div></aside></div>
  </DialogShell>, document.body);
}

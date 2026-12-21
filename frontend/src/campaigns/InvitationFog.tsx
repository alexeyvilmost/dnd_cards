import { useEffect, useState } from 'react';
import { campaignsApi } from './api';
import { fogSide } from './appearanceCatalog.json';
import type { CampaignFile, FileSummary } from './types';
import './InvitationFog.css';

export type FogPlan = { map: string; revision: number; cells: number[] };

type Props = {
  scope: string; file: CampaignFile; files: FileSummary[]; disabled: boolean;
  plan?: FogPlan; onChange: (value?: FogPlan) => void;
};

export default function InvitationFog({scope, file, files, plan, disabled, onChange}: Props) {
  const [linked, setLinked] = useState<CampaignFile>();
  const [error, setError] = useState(false);
  const own = file.kind === 'map';
  const options = own ? [file] : file.kind === 'session'
    ? files.filter(row => row.kind === 'map' && !row.hidden && file.content.links?.some(
      item => item.shared && item.role === 'map' && item.id === row.id)) : [];
  const selected = plan?.map;
  const map = own ? file : linked?.id === selected ? linked : undefined;
  useEffect(() => {
    if (!selected || own) return;
    let active = true;
    setLinked(undefined); setError(false);
    void campaignsApi.file(scope, selected).then(row => {
      if (active && row.kind === 'map' && row.id === selected) setLinked(row);
      else if (active) setError(true);
    }).catch(() => { if (active) setError(true); });
    return () => {active = false;};
  }, [scope, own, selected]);

  if (!options.length && !plan) return null;
  const blocked = new Set(map?.content.fog);
  const aspectRatio = (map?.width || 1) / (map?.height || 1);
  const extra = new Set(plan?.cells);
  return <section className="campaign-invite-fog">
    <label>Видимость по ссылке
      <select value={selected ?? ''} disabled={disabled} onChange={event => {
        const id = event.target.value;
        setLinked(undefined); setError(false);
        onChange(id ? {map: id, revision: 0, cells: []} : undefined);
      }}>
        <option value="">Общий туман войны</option>
        {options.map(row => <option key={row.id} value={row.id}>Скрыть часть карты «{row.name}»</option>)}
      </select>
    </label>
    {plan && (error ? <p role="alert">Не удалось открыть карту. Выберите её заново.</p> : !map
      ? <p role="status">Загружаем карту…</p>
      : <>
        <p>Закройте клетки для этой ссылки. Тёмные клетки уже скрыты мастером для всех. Остальные карты сохранят общую видимость.</p>
        <div className="campaign-invite-fog__grid" style={{gridTemplateColumns: `repeat(${fogSide}, 1fr)`,
          aspectRatio, maxWidth: `${62 * aspectRatio}dvh`}}>
          <img alt="" src={campaignsApi.media(scope, map.id, true)} />
          {Array.from({ length: fogSide ** 2 }, (_, index) =>
            <button type="button" key={index} aria-label={`Клетка ${Math.floor(index / fogSide) + 1}, ${index % fogSide + 1}`}
              aria-pressed={extra.has(index) || blocked.has(index)} disabled={disabled || blocked.has(index)}
              onClick={() => onChange({map: map.id, revision: map.revision, cells: extra.has(index)
                ? plan.cells.filter(cell => cell !== index) : [...plan.cells, index]})} />)}
        </div>
        <div className="campaign-invite-fog__status">
          <span role="status">Дополнительно скрыто {extra.size} из {fogSide ** 2 - blocked.size}</span>
          <button type="button" disabled={disabled || !extra.size} onClick={() => onChange({...plan, cells: []})}>Очистить</button>
        </div>
        <small>Новая ссылка сохраняет выбранную маску. Если у игрока есть другая ссылка с более широким доступом, отзовите её.</small>
      </>)}
  </section>;
}

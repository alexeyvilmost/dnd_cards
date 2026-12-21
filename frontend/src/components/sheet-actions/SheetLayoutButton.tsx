import { useContext, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, ChevronUp, LayoutDashboard, RotateCcw } from 'lucide-react';
import DialogShell from '../DialogShell';
import PrivateCopy from '../PrivateCopy';
import {
  sheetBlockLabels, sheetLayout, SheetPreferencesContext, type SheetBlockGroup, type SheetLayout,
} from './sheetPreferences';
import './sheetPreferences.css';

const groupTitles: Record<SheetBlockGroup, string> = {
  columns: 'Порядок колонок',
  ...sheetBlockLabels.columns,
  tabs: 'Вкладки нижнего меню',
};

function LayoutDialog({ layout, classic, hasSpells, close, apply }: {
  layout: SheetLayout; classic: boolean; hasSpells: boolean;
  close: () => void; apply: (layout: SheetLayout) => void;
}) {
  const [draft, setDraft] = useState(layout);
  const preferences = useContext(SheetPreferencesContext);
  const groups: SheetBlockGroup[] = classic ? ['tabs'] : ['columns', ...draft.columns as (keyof typeof sheetBlockLabels.columns)[]];
  const reset = () => {
    const defaults = sheetLayout();
    const next = { ...draft };
    for (const group of groups) next[group] = defaults[group];
    setDraft(next);
  };
  const visible = (group: SheetBlockGroup) => draft[group].filter(key => hasSpells || key !== 'spells');

  return createPortal(<DialogShell wrap label="Расположение блоков" className="sheet-layout-dialog" onCancel={close}>
    <h2>Расположение блоков</h2>
    <p>{classic ? 'Измените порядок вкладок в нижнем меню.' :
      'Перемещайте колонки и разделы внутри них. На телефоне колонки идут сверху вниз.'}
      {' '}Для переноса на другое устройство сохраните копию в аккаунте.</p>
    {preferences && <PrivateCopy ownerId={preferences.ownerId} kind="sheet" scope={preferences.characterId}
      read={() => ({layout: draft, favorites: preferences.favorites})}
      beforeRestore={() => JSON.stringify([draft, localStorage.getItem(preferences.key)])}
      restore={doc => {setDraft(preferences.restore(doc)); close();}} />}
    <div className="sheet-layout-lists">
      {groups.map(group => {
        const keys = visible(group);
        if (keys.length < 2) return null;
        const labels: Record<string, string> = sheetBlockLabels[group];
        const move = (index: number, step: number) => {
          const order = [...draft[group]];
          const from = order.indexOf(keys[index]);
          const to = order.indexOf(keys[index + step]);
          [order[from], order[to]] = [order[to], order[from]];
          setDraft({ ...draft, [group]: order });
        };
        return <section key={group} aria-label={groupTitles[group]}>
          <h3>{groupTitles[group]}</h3>
          <ol>{keys.map((key, index) => <li key={key}>
            <span>{labels[key]}</span>
            <button type="button" disabled={!index} aria-label={`Поднять «${labels[key]}»`} onClick={() => move(index, -1)}>
              <ChevronUp size={17} />
            </button>
            <button type="button" disabled={index === keys.length - 1} aria-label={`Опустить «${labels[key]}»`} onClick={() => move(index, 1)}>
              <ChevronDown size={17} />
            </button>
          </li>)}</ol>
        </section>;
      })}
    </div>
    <div className="dice-dialog-actions">
      <button type="button" className="dice-dialog-btn sheet-layout-reset" onClick={reset}><RotateCcw size={14} /> По умолчанию</button>
      <button type="button" className="dice-dialog-btn" onClick={close}>Отмена</button>
      <button type="button" className="dice-dialog-btn primary" onClick={() => apply(draft)}>Сохранить</button>
    </div>
  </DialogShell>, document.body);
}

export default function SheetLayoutButton({ classic, hasSpells }: { classic: boolean; hasSpells: boolean }) {
  const preferences = useContext(SheetPreferencesContext);
  const [open, setOpen] = useState(false);
  if (!preferences) return null;
  return <>
    <button type="button" className="sheet-header-btn" aria-label="Расположение блоков" aria-haspopup="dialog" onClick={() => setOpen(true)}>
      <LayoutDashboard size={16} /><span className="sheet-header-btn-label">Блоки</span>
    </button>
    {open && <LayoutDialog key={preferences.key} layout={preferences.layout} classic={classic} hasSpells={hasSpells}
      close={() => setOpen(false)} apply={layout => { preferences.save({ layout }); setOpen(false); }} />}
  </>;
}

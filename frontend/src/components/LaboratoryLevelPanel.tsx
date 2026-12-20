import {useEffect, useRef, useState, type ReactNode} from 'react';
import {changeLaboratoryLevel} from '../solo-combat/laboratoryLevel';
import type {SoloCombatState} from '../solo-combat/types';
import './LaboratoryLevelPanel.css';

const tiers = [1, 5, 11, 17];

export function LaboratoryLevelPicker({level, onChange, locked, children}: {
  level: number;
  onChange: (level: number) => void;
  locked?: boolean;
  children?: ReactNode;
}) {
  return <div className="lab-level">
    <div className="lab-level__controls">
      <label>Тестовый уровень
        <select aria-label="Тестовый уровень" value={level} disabled={locked} onChange={event => onChange(Number(event.target.value))}>
          {Array.from({length:20}, (_, i) => <option key={i+1} value={i+1}>{i+1}</option>)}
        </select>
      </label>
      <div role="group" aria-label="Ступени усиления заговоров">
        {tiers.map(value => <button type="button" key={value} aria-label={`Уровень ${value}`}
          disabled={locked} aria-pressed={level === value} onClick={() => onChange(value)}>{value}</button>)}
      </div>
      {children}
    </div>
    <p>Меняются хиты, ресурсы, способности и сила заговоров. Новые выборы кузницы остаются открытыми.</p>
  </div>;
}

export default function LaboratoryLevelPanel({state, locked, onRestore, setBusy}: {
  state: SoloCombatState;
  locked: boolean;
  onRestore: () => void;
  setBusy: (busy: boolean) => void;
}) {
  const actor = state.world.actors[state.characterId];
  const current = actor.character.level;
  const [level, setLevel] = useState(current);
  const [error, setError] = useState('');
  const active = useRef(true);
  const changing = useRef(false);
  useEffect(() => {
    active.current = true;
    setLevel(current);
    setError('');
    return () => {active.current = false;};
  }, [state.characterId, current]);
  if (state.outcome !== 'active') return null;
  const apply = async () => {
    if (changing.current || locked || level === current) return;
    changing.current = true;
    setBusy(true);
    setError('');
    try {
      await changeLaboratoryLevel(state, level, () => active.current);
      if (active.current) onRestore();
    } catch (reason) {
      if (active.current) setError(reason instanceof Error ? reason.message : 'Не удалось изменить уровень.');
    } finally {
      changing.current = false;
      if (active.current) setBusy(false);
    }
  };
  return <section className="lab-level-panel" aria-label="Уровень персонажа">
    <h3>{actor.name} · уровень {current}</h3>
    <LaboratoryLevelPicker level={level} locked={locked} onChange={value => {setError(''); setLevel(value);}}>
      <button type="button" className="lab-level__apply" disabled={locked || level === current} onClick={() => void apply()}>
        Применить уровень
      </button>
    </LaboratoryLevelPicker>
    {error && <p role="alert">{error}</p>}
  </section>;
}

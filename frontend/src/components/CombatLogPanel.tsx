import { combatLogDetails, combatLogRecords, combatLogTone } from '../solo-combat/combatLog';
import {combatLogExplanation} from '../solo-combat/combatLogExplanation';
import type { SoloCombatState } from '../solo-combat/types';
import {armorClassTerminology} from '../utils/armorClassTerminology';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { withoutLegacyRunSuffix } from '../character/familiarLabels';
import './CombatLogPanel.css';

const label = (text: string) => armorClassTerminology(withoutLegacyRunSuffix(text));

export default function CombatLogPanel({ state, onCollapse }: { state: SoloCombatState; onCollapse?: () => void }) {
  return (
    <aside className="combat-log" aria-label="Журнал боя">
      <div className="combat-log__heading"><h2>Журнал боя</h2>{onCollapse && <button type="button" className="combat-log-toggle" onClick={onCollapse} aria-label="Скрыть журнал боя"><ChevronRight size={18} /></button>}</div>
      {[...state.log].reverse().map((entry) => {
        const entryActor = state.world.actors[entry.actorId];
        const loggedName = (actorId: string) => (
          withoutLegacyRunSuffix(entry.actorNames?.[actorId] ?? state.world.actors[actorId]?.name ?? actorId)
        );
        const records = combatLogRecords(entry);
        const tone = combatLogTone(entry, state);
        // Old saves do not have a name snapshot. Keep the legacy display
        // fallback for those entries only, never for a recorded actor name.
        const actors = entry.actorNames ? Object.fromEntries([...new Set(records.flatMap(row =>
          [row.actorId,row.sourceActorId,...row.targetIds]))].map(id=>[id,{...state.world.actors[id],name:loggedName(id)}]))
          : state.world.actors;
        return (
          <article key={entry.id} className={`combat-log-entry combat-log-entry--${tone}`} data-tone={tone}>
            <header>Раунд {entry.round} · {withoutLegacyRunSuffix(entry.actorNames?.[entry.actorId] ?? entryActor?.name ?? 'Участник')}</header>
            <p className="combat-log-entry__summary">{armorClassTerminology(entry.text.replaceAll(' · Забег', ''))}</p>
            {records.length > 0 && (
              <div className="combat-log-entry__events">
                {records.map((record, recordIndex) => {
                  const rows = combatLogDetails(record, {world:{...state.world,actors}});
                  if (!rows.length) return null;
                  const targets = record.targetIds.map(loggedName);
                  const source = loggedName(record.sourceActorId);
                  const facts = combatLogExplanation(entry, record);
                  const key = `${recordIndex}:${record.ordinal}`;
                  const summary = rows.map((detail, index) => (
                    <span key={index} className={`combat-log-detail combat-log-detail--${detail.kind}`}>
                      <b>{label(detail.label)}</b>
                      <span>{record.event?.type === 'roll' && record.event.label === 'Атака — до реакции'
                        ? `${record.event.roll.total} · до реакции` : label(detail.text)}</span>
                      {(targets.length > 0 || record.sourceActorId !== entry.actorId) && (
                        <small>{source}{targets.length ? ` → ${targets.join(', ')}` : ''}</small>
                      )}
                      {detail.roll?.dice.length ? (
                        <span className="combat-log-dice" role="list" aria-label="Кости броска">
                          {detail.roll.dice.map((die, dieIndex) => (
                            <span role="listitem" key={dieIndex} className={die.discarded ? 'is-discarded' : ''}>
                              к{die.sides}: {die.sign === -1 ? '−' : ''}{die.result}{die.source ? ` · ${label(die.source)}` : ''}{die.discarded ? ' · отброшено' : ''}
                            </span>
                          ))}
                        </span>
                      ) : null}
                    </span>
                  ));
                  return facts.length ? <details key={key} className="combat-log-explanation">
                    <summary>{summary}<ChevronDown size={14} aria-hidden /></summary>
                    <dl aria-label="Подробный расчёт">
                      {facts.map((fact,index)=><div key={index}>
                        <dt>{label(fact.label)}</dt><dd>{label(fact.value)}</dd>
                      </div>)}
                    </dl>
                  </details> : <div key={key}>{summary}</div>;
                })}
              </div>
            )}
          </article>
        );
      })}
    </aside>
  );
}

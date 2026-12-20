import {withoutLegacyRunSuffix} from '../character/familiarLabels';
import type {RoguelikeReward, RoguelikeRun} from '../roguelike/api';
import {runCharacters} from '../roguelike/navigation';
import './RunCombatStats.css';

export default function RunCombatStats({run,stats=run.last_reward?.combat}:{run:RoguelikeRun;stats?:RoguelikeReward['combat']}) {
  if(!stats)return null;
  const rows=runCharacters(run).flatMap(actor=>{
    const row=stats.by_member?.[actor.id];
    return row?[{name:withoutLegacyRunSuffix(actor.name),id:actor.id,...row}]:[];
  });
  return <div className="run-combat-stats">
    <b>{stats.opponents??'Итоги боя'}{stats.round? ` · раундов ${stats.round}`:''}</b>
    {rows.length>0?<><table aria-label="Статистика боя по участникам">
      <thead><tr><th>Герой</th><th>Урон</th><th>Лечение</th></tr></thead>
      <tbody>{rows.map(row=><tr key={row.id}><th scope="row">{row.name}</th><td>{row.damage}</td><td>{row.healing}</td></tr>)}</tbody>
    </table><small>Нанесённый урон и лечение по журналу, включая восстановление в конце боя.</small></>
      :<small>Журнал неполный, итоговые значения урона и лечения недоступны.</small>}
  </div>;
}

export function RunCombatHistory({run}:{run:RoguelikeRun}){
  const battles=run.journey?.nodes?.flatMap(node=>node.result?.combat?[{id:node.id,stage:node.row+1,stats:node.result.combat}]:[])??[];
  if(!battles.length)return <RunCombatStats run={run}/>;
  return <div className="run-combat-history">
    {run.status==='defeat'&&<RunCombatStats run={run}/>}
    <details>
      <summary>Выигранные сражения · {battles.length}</summary>
      {battles.map(battle=><div key={battle.id}>
        <strong>Этап {battle.stage}</strong>
        <RunCombatStats run={run} stats={battle.stats}/>
      </div>)}
    </details>
  </div>;
}

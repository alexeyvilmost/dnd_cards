import {useState} from 'react';
import {History, Trash2} from 'lucide-react';
import {Link} from 'react-router-dom';
import RunCharacterIdentity from '../components/RunCharacterIdentity';
import type {RoguelikeRun} from '../roguelike/api';
import {runCharacters} from '../roguelike/navigation';
import {runClock} from '../roguelike/runHistory';
import {UrvinConditions} from '../components/UrvinChallenge';
import UrvinRepeatStart from './UrvinRepeatStart';

const results = {victory: 'Победа', defeat: 'Поражение', abandoned: 'Прерван'};
const pageSize = 5;

export function RunStartDate({run}: {run: RoguelikeRun}) {
  const date = new Date(run.created_at);
  if (!Number.isFinite(date.getTime())) return null;
  return <time dateTime={run.created_at}>Старт {date.toLocaleDateString('ru-RU', {day:'numeric', month:'short', year:'numeric'})}</time>;
}

interface ListProps {
  runs: RoguelikeRun[];
  busy: boolean;
  onBusy: (busy: boolean) => void;
  onRemove: (id: string) => void;
  onRepeat: (run: RoguelikeRun) => string | undefined;
  onChallenge: (code:string)=>void;
}

function RunEntry({run, busy, onRemove, onRepeat, onChallenge, onBusy}: Omit<ListProps, 'runs'> & {run: RoguelikeRun}) {
  const [confirming, setConfirming] = useState(false);
  const [reason, setReason] = useState('');
  const members = runCharacters(run);
  const status = run.status === 'active' ? run.phase === 'combat' ? 'В бою' : 'В лагере' : results[run.status];
  return <div className="roguelike-run-entry">
    <Link className="roguelike-run-row" to={`/roguelike/${run.id}`}>
      <div className="run-row-heading">
        <strong>{run.mode === 'urvin' ? 'Урвинский · ' : ''}{members.length > 1 ? `Группа · участников: ${members.length}` : 'Одиночный забег'}</strong>
        <em data-status={run.status}>{status}</em>
      </div>
      <span className="run-row-members">{members.map(member => <RunCharacterIdentity key={member.id} character={member}/>)}</span>
      <span className="run-row-progress">{run.experience.toLocaleString('ru-RU')} XP · выиграно боёв {run.encounters_won} · попытка {run.attempt}</span>
      {run.status !== 'active' && <div className="run-row-dates">
        <RunStartDate run={run}/>
        {Number.isInteger(run.game_clock_hours) && <span>В игре {runClock(run)}</span>}
      </div>}
    </Link>
    {run.mode==='urvin'&&run.journey&&<UrvinConditions journey={run.journey}/>}
    {confirming ? <div className="roguelike-run-delete-confirm">
      <p>Удалить забег и все его игровые листы? Исходные персонажи сохранятся.</p>
      <button className="roguelike-secondary" disabled={busy} onClick={() => setConfirming(false)}>Отмена</button>
      <button className="roguelike-secondary" disabled={busy} onClick={() => onRemove(run.id)}>Удалить забег</button>
    </div> : <div className="run-entry-actions">
      <UrvinRepeatStart run={run} busy={busy} onBusy={onBusy}/>
      {run.journey?.challenge_code&&<button className="roguelike-secondary" disabled={busy} onClick={()=>onChallenge(run.journey!.challenge_code!)}>Пройти по коду</button>}
      {run.status !== 'active' && <button className="roguelike-secondary" disabled={busy}
        onClick={() => setReason(onRepeat(run) ?? '')}>{run.can_repeat_start ? 'Выбрать текущие листы' : 'Повторить состав'}</button>}
      <button className="roguelike-secondary roguelike-run-delete" aria-label={`Удалить забег: ${members.map(member => member.name).join(', ')}`}
        disabled={busy} onClick={() => setConfirming(true)}><Trash2 size={16} aria-hidden="true"/>Удалить</button>
    </div>}
    {reason && <p className="run-entry-message" role="status">{reason}</p>}
  </div>;
}

export default function RoguelikeHistory({runs, ...actions}: ListProps) {
  const [mode, setMode] = useState('all');
  const [status, setStatus] = useState('all');
  const [limit, setLimit] = useState(pageSize);
  const active = runs.filter(run => run.status === 'active');
  const history = runs.filter(run => run.status !== 'active');
  const selectedMode = history.filter(run => mode === 'all' || (run.mode ?? 'classic') === mode);
  const entries = selectedMode.filter(run => status === 'all' || run.status === status);
  return <section className="roguelike-card roguelike-runs">
    <h2>Продолжить забег</h2>
    {active.length ? active.map(run => <RunEntry key={run.id} run={run} {...actions}/>) : <p>Нет активных забегов.</p>}
    <section className="run-history" aria-label="История забегов">
      <h2><History size={21} aria-hidden="true"/>История забегов</h2>
      {!history.length ? <p>Здесь появятся результаты завершённых забегов.</p> : <>
        <div className="run-history-filters">
          <select aria-label="Режим в истории" value={mode} onChange={event => {setMode(event.target.value); setLimit(pageSize);}}>
            <option value="all">Все режимы</option><option value="classic">Классический</option><option value="urvin">Урвинский</option>
          </select>
          <select aria-label="Исход забега" value={status} onChange={event => {setStatus(event.target.value); setLimit(pageSize);}}>
            <option value="all">Все исходы</option><option value="victory">Победы</option><option value="defeat">Поражения</option>
            <option value="abandoned">Прерванные</option>
          </select>
        </div>
        <div className="run-history-totals" role="status">
          <span>Забегов <strong>{entries.length}</strong></span>
          <span>Побед <strong>{entries.filter(run => run.status === 'victory').length}</strong></span>
          <span>Поражений <strong>{entries.filter(run => run.status === 'defeat').length}</strong></span>
          <span>Выиграно боёв <strong>{entries.reduce((sum, run) => sum + run.encounters_won, 0)}</strong></span>
        </div>
        {entries.slice(0, limit).map(run => <RunEntry key={run.id} run={run} {...actions}/>)}
        {!entries.length && <p>Для этих условий пока нет забегов.</p>}
        {entries.length > limit && <button className="roguelike-secondary" onClick={() => setLimit(limit + pageSize)}>Показать ещё</button>}
      </>}
    </section>
  </section>;
}

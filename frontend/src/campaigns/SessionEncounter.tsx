import { newRequestId } from '../api/requestId';
import {useRef, useState} from 'react';
import {Check, Users} from 'lucide-react';
import {encountersApi, type PartyEnrollment} from '../battle/encountersApi';
import {charactersV3Api} from '../character/api';
import {isCharacterReadOnly} from '../character/types';

type Props = {encounterId: string; ownerId: string; characterIds: string[]};
type Plan = {seq: number; candidates: {id: string; name: string}[]; existing: number};

/** Re-read both sides on opening. Never include a guest's private sheet,
 * pre-fill stats from the campaign, or silently start a partial party. */
async function prepare({encounterId, ownerId, characterIds}: Props): Promise<Plan> {
  const [board, previews] = await Promise.all([encountersApi.get(encounterId), charactersV3Api.listPreviews()]);
  if (board.owner_user_id !== ownerId || board.id !== encounterId) throw Error('Подготовка доступна только мастеру этого боя.');
  const inRoom = new Set(board.state.combatants.map(c => c.characterId));
  const candidates: Plan['candidates'] = [];
  let existing = 0;
  for (const id of new Set(characterIds)) {
    if (inRoom.has(id)) { existing++; continue; }
    const sheet = previews.find(item => item.id === id);
    if (!sheet || isCharacterReadOnly(sheet) || sheet.character_type === 'dungeon_crawl') {
      throw Error('В группе есть недоступный лист. Проверьте героев сессии. Игроки могут добавить своих героев по приглашению в бой.');
    }
    if (sheet.current_encounter_id) throw Error(`У героя «${sheet.name}» уже есть активный бой. Проверьте его лист.`);
    candidates.push({id, name: sheet.name});
  }
  return {seq: board.seq, candidates, existing};
}

export default function SessionEncounter(props: Props) {
  const [plan, setPlan] = useState<Plan>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const pending = useRef<PartyEnrollment | undefined>(undefined);
  const locked = useRef(false);
  const act = async () => {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    setError('');
    try {
      if (!plan) {
        const next = await prepare(props);
        setPlan(next);
        setDone(!next.candidates.length);
        return;
      }
      pending.current ??= {
        command_id: newRequestId(),
        add: plan.candidates.map(c => ({actorId: newRequestId(), characterId: c.id})),
        log: [{message: `Мастер добавил героев из сессии. Участников добавлено — ${plan.candidates.length}.`}],
      };
      const {state} = await encountersApi.apply(props.encounterId, plan.seq, pending.current);
      pending.current = undefined;
      if (props.characterIds.every(id => state.combatants.some(row => row.characterId === id))) setDone(true);
      else {
        setPlan(undefined);
        setError('Состав боя уже изменился. Проверьте группу ещё раз.');
      }
    } catch (reason) {
      const status = (reason as {status?: number})?.status;
      if (status && status >= 400 && status < 500 && ![408, 429].includes(status)) {
        pending.current = undefined;
        setPlan(undefined);
      }
      setError(pending.current ? 'Ответ сервера не получен. Повторите проверку той же команды.'
        : status === 409 ? 'Состояние боя изменилось. Проверьте героев перед повтором.'
        : reason instanceof Error ? reason.message : 'Не удалось проверить состав группы.');
    } finally { locked.current = false; setBusy(false); }
  };
  if (done) return <a className="session-party-ready" href={pathToEncounter(props.encounterId)}
    target="_blank" rel="noopener noreferrer"><Check size={16}/>Группа на доске · Открыть бой</a>;
  return <div className="session-party">
    {plan && <>
      <p>Добавить в бой</p>
      <ul>{plan.candidates.map(hero => <li key={hero.id}>{hero.name}</li>)}</ul>
      {plan.existing > 0 && <p>Уже на доске — {plan.existing}</p>}
      <p className="campaign-muted">Хиты и состояния будут синхронизироваться с листами. Игроков можно пригласить с доски боя.</p>
    </>}
    {error && <p role="alert">{error}</p>}
    <button type="button" disabled={busy} onClick={act}><Users size={15}/>
      {busy ? 'Проверяем…' : pending.current ? 'Проверить результат' : plan ? 'Добавить группу' : 'Подготовить группу'}</button>
    {plan && !pending.current && <button type="button" disabled={busy} onClick={() => {setPlan(undefined); setError('');}}>Отмена</button>}
  </div>;
}

export const pathToEncounter = (id: string) => '/encounter/' + encodeURIComponent(id);

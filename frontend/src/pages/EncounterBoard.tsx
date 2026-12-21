/**
 * Доска онлайн-боя (/encounter/:id) — общее состояние в реальном времени между всеми
 * подключёнными клиентами (разные устройства/аккаунты) через SSE. Действия (урон/лечение/
 * состояния/ход) отправляются как op на сервер (client-authoritative-relay), сервер бампит seq,
 * персистит и рассылает всем; изменения приходят обратно потоком и применяются локально.
 * Этот legacy relay не является семантическим authority нового rules-core: сырые
 * кнопки ниже — явно помеченный GM override, а не исполнение Action/Spell mechanics.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useParams } from 'react-router-dom';
import { ApiRequestError, formatRequestError } from '../api/client';
import { newRequestId } from '../api/requestId';
import { EncounterInteraction } from '../battle/EncounterInteraction';
import { charactersV3Api, characterV3ErrorMessage } from '../character/api';
import { isCharacterReadOnly, type ForgeCharacter } from '../character/types';
import { isEncounterConflict, isUnconfirmedCommand, useEncounterStream } from '../battle/useEncounterStream';
import {
  encounterInviteTokenFromHash,
  encounterInviteUrl,
  encountersApi,
  type ApplyOp,
} from '../battle/encountersApi';
import { canPatchCombatant, type Combatant, type BattleLogEntry } from '../battle/encounterTypes';
import {
  ENCOUNTER_GM_OVERRIDE_PROVENANCE,
  explicitEncounterArmorClass,
  manualGmOverrideCombatant,
} from '../battle/encounterOverrides';
import type { ActiveEffectEntry, EngineEvent } from '../mvp/contracts';
import { conditionOptions } from '../engine/conditions';
import { certifiedConditionEffectEntity } from '../api/conditionsApi';
import { groupActiveEffectsForDisplay } from '../engine/effects';
import ActiveEffectCard from '../components/ActiveEffectCard';
import { useAuth } from '../contexts/AuthContext';

// Состояния берём из реестра движка (канонические id + метки), чтобы наложенное с доски
// состояние было валидно и на листе персонажа (mechanics.value = id из реестра).
const CONDITIONS = conditionOptions();

const uid = () => (crypto.randomUUID ? crypto.randomUUID() : `id-${Math.random().toString(36).slice(2)}`);

export default function EncounterBoard() {
  const { id } = useParams<{ id: string }>();
  const { user } = useAuth();
  return <EncounterSession key={JSON.stringify([id, user?.id])} id={id} />;
}

function EncounterSession({ id }: { id?: string }) {
  const location = useLocation();
  const { user } = useAuth();
  const initialInviteToken = encounterInviteTokenFromHash(location.hash);
  const [inviteAccess, setInviteAccess] = useState<'joining' | 'ready' | 'error'>(initialInviteToken ? 'joining' : 'ready');
  const [inviteError, setInviteError] = useState<string | null>(null);
  const { meta, state, connected, error, streamError, logError, log, seq, reload, reloadLog, apply: applyEncounter } =
    useEncounterStream(inviteAccess === 'ready' ? id : undefined);
  const [chars, setChars] = useState<ForgeCharacter[] | null>(null);
  const [charError, setCharError] = useState<string | null>(null);
  const [addingChar, setAddingChar] = useState(false);
  const [manualName, setManualName] = useState('');
  const [manualHp, setManualHp] = useState('');
  const [manualAc, setManualAc] = useState('');
  const [notice, setNotice] = useState<{ message: string; success?: boolean } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const pending = useRef(false);
  const commandsDisabled = submitting || !meta || Boolean(error || streamError);
  const [showLog, setShowLog] = useState(false);
  const [inviteBusy, setInviteBusy] = useState(false);
  const [revoking, setRevoking] = useState<string | null>(null);
  const isEncounterOwner = Boolean(meta && user && meta.owner_user_id === user.id);
  const players = [...new Set(meta?.member_user_ids ?? [])].filter((member) => member !== meta?.owner_user_id);
  const playerName = (member: string) => {
    const names = state.combatants.filter(c => c.characterId && c.ownerUserId === member).map(c => c.name);
    return `${names.join(', ') || 'Игрок'} · ${member.slice(0, 8)}`;
  };

  useEffect(() => {
    const inviteToken = encounterInviteTokenFromHash(location.hash);
    if (!inviteToken) {
      setInviteAccess('ready');
      setInviteError(null);
      return;
    }
    // Fragment never reaches the server, and is removed from the visible URL
    // before the capability is submitted in the authenticated POST body.
    window.history.replaceState(window.history.state, '', `${location.pathname}${location.search}`);
    if (!id) {
      setInviteAccess('error');
      setInviteError('Некорректная ссылка-приглашение');
      return;
    }
    let cancelled = false;
    setInviteAccess('joining');
    setInviteError(null);
    encountersApi.join(id, inviteToken).then(() => {
      if (!cancelled) setInviteAccess('ready');
    }).catch((joinError) => {
      if (cancelled) return;
      setInviteAccess('error');
      setInviteError(formatRequestError(joinError instanceof ApiRequestError ? joinError.message : 'Приглашение недействительно или истекло', joinError));
    });
    return () => { cancelled = true; };
  }, [id, location.hash, location.pathname, location.search]);

  const apply = useCallback(async (op: ApplyOp) => {
    if (commandsDisabled || pending.current) return false;
    pending.current = true;
    setSubmitting(true);
    setNotice(null);
    try {
      await applyEncounter({ ...op, command_id: newRequestId() }, seq);
      if (op.revoke_user_id) await reload();
      return true;
    } catch (reason) {
      let message = 'Не удалось применить действие.';
      if (isEncounterConflict(reason)) {
        message = 'Состояние боя изменилось. Действие не применено. Проверьте доску перед повтором.';
      } else if (isUnconfirmedCommand(reason)) {
        message = 'Не удалось подтвердить действие. Проверьте доску и журнал перед повтором.';
      } else if (reason instanceof ApiRequestError) {
        message = reason.message;
      }
      setNotice({ message: formatRequestError(message, reason) });
      return false;
    } finally {
      pending.current = false;
      setSubmitting(false);
    }
  }, [commandsDisabled, applyEncounter, seq, reload]);

  const editSource = isEncounterOwner ? '[GM override]' : '[Игрок]';
  const provenance = isEncounterOwner ? ENCOUNTER_GM_OVERRIDE_PROVENANCE : 'player:encounter_board';

  // Запись журнала боя: message → общий журнал; для персонажа (characterId) — ещё и в его лист.
  const logEntry = (c: Combatant, ev: EngineEvent, message: string): BattleLogEntry => ({
    message, type: ev.type, payload: ev, ...(c.characterId ? { targetCharacterId: c.characterId } : {}),
  });

  const damage = (c: Combatant, amt: number) => {
    const temp = c.temp ?? 0;
    const absorbed = Math.min(temp, amt);
    const hp = Math.max(0, c.hp - (amt - absorbed));
    apply({
      patches: [{ actor_id: c.actorId, set: { hp, temp: temp - absorbed } }],
      log: [logEntry(c, { type: 'damage', amount: amt, damageType: 'прямой' }, `${editSource} Урон ${amt} → ${c.name}`)],
    });
  };
  const heal = (c: Combatant, amt: number) => {
    const hp = Math.min(c.maxHp, c.hp + amt);
    apply({
      patches: [{ actor_id: c.actorId, set: { hp } }],
      log: [logEntry(c, { type: 'healing', amount: amt }, `${editSource} Лечение ${amt} → ${c.name}`)],
    });
  };
  const addCondition = async (c: Combatant, opt: { id: string; label: string }) => {
    const eff = [...(c.activeEffects ?? [])];
    if (eff.some((e) => (e as { mechanics?: { kind?: string; value?: string } }).mechanics?.kind === 'condition'
      && (e as { mechanics?: { value?: string } }).mechanics?.value === opt.id)) return true;
    // Богатая запись — валидна и как combatant.activeEffect, и как состояние листа (SheetConditionsPanel).
    const entity = certifiedConditionEffectEntity(opt.id);
    if (!entity) {
      setNotice({ message: `Состояние «${opt.label}» не загружено из библиотеки.` });
      return false;
    }
    const entry = {
      id: uid(),
      name: entity.name,
      mechanics: {
        ...entity.mechanics,
        provenance,
      },
      entityRef: { kind: 'effect' as const, id: entity.id, cardNumber: entity.card_number },
      expiry: 'manual',
      source: provenance,
    };
    return apply({
      patches: [{ actor_id: c.actorId, set: { activeEffects: [...eff, entry] } }],
      log: [logEntry(c, { type: 'condition_applied', condition: opt.id }, `${editSource} Состояние «${opt.label}» → ${c.name}`)],
    });
  };
  const removeConditions = (c: Combatant, effectIds: readonly string[]) => {
    const ids = new Set(effectIds);
    const names = (c.activeEffects ?? [])
      .filter((effect) => ids.has(effect.id))
      .map((effect) => effect.name);
    apply({
      patches: [{ actor_id: c.actorId, set: { activeEffects: (c.activeEffects ?? []).filter((effect) => !ids.has(effect.id)) } }],
      log: names.map((name) => logEntry(
        c, { type: 'effect_expired', name }, `${editSource} Снято «${name}» с ${c.name}`,
      )),
    });
  };
  const removeCombatant = (combatant: Combatant) => apply({
    remove: [combatant.actorId],
    log: [{ message: `${editSource} Участник «${combatant.name}» удалён с доски` }],
  });

  const nextTurn = () => {
    const n = state.combatants.length;
    if (!n) return;
    const next = (state.activeIndex + 1) % n;
    const round = next === 0 ? state.round + 1 : state.round;
    const msg = next === 0
      ? `[GM override] — Раунд ${round} —`
      : `[GM override] Ход: ${state.combatants[next]?.name ?? ''}`;
    apply({ active_index: next, round, log: [{ message: msg }] });
  };

  const addManual = async () => {
    try {
      const combatant = manualGmOverrideCombatant({
        actorId: uid(), name: manualName, hp: manualHp, ac: manualAc,
      });
      const applied = await apply({
        add: [combatant],
        log: [{ message: `[GM override] Существо «${combatant.name}» добавлено вручную` }],
      });
      if (!applied) return;
      setManualName('');
      setManualHp('');
      setManualAc('');
    } catch (reason) {
      setNotice({ message: reason instanceof Error ? reason.message : 'Проверьте явные HP и КД существа' });
    }
  };
  const addFromCharacter = async (ch: ForgeCharacter) => {
    if (!id) return;
    // Правило «один бой на персонажа»: сервер вернёт 409, если персонаж уже в другом бою.
    try {
      const c: Combatant = {
        actorId: uid(), name: ch.name, characterId: ch.id,
        hp: ch.current_hp ?? 0, maxHp: ch.max_hp ?? 0,
        ac: explicitEncounterArmorClass(ch),
        temp: (ch.turn_state?.temp_hp as number) ?? 0,
        activeEffects: (ch.active_effects as Combatant['activeEffects']) ?? [],
        avatarUrl: ch.avatar_url,
        provenance: `${provenance}:character_enrollment`,
      };
      const applied = await apply({
        add: [c],
        log: [{ message: `${editSource} Персонаж «${c.name}» добавлен на доску` }],
      });
      if (applied) setAddingChar(false);
    } catch (e) {
      setNotice({ message: e instanceof Error ? e.message : 'Не удалось добавить персонажа в бой' });
    }
  };
  useEffect(() => {
    if (!addingChar || chars || charError) return;
    let active = true;
    charactersV3Api.list().then((items) => {
      if (active) setChars(items.filter(ch => !isCharacterReadOnly(ch) && ch.character_type !== 'dungeon_crawl'));
    }).catch((reason) => {
      if (active) setCharError(characterV3ErrorMessage(reason, 'Не удалось загрузить список персонажей.'));
    });
    return () => { active = false; };
  }, [addingChar, chars, charError]);

  const copyInvite = async () => {
    if (!id || !isEncounterOwner || inviteBusy) return;
    setInviteBusy(true);
    try {
      const invite = await encountersApi.issueInvite(id);
      if (!navigator.clipboard) throw new Error('Буфер обмена недоступен в этом браузере');
      await navigator.clipboard.writeText(encounterInviteUrl(id, invite.token, window.location.origin));
      const expiresAt = new Date(invite.expires_at);
      const expiresLabel = Number.isNaN(expiresAt.getTime()) ? 'через 15 минут' : `до ${expiresAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
      setNotice({ message: `Приглашение скопировано и действует ${expiresLabel}`, success: true });
    } catch (inviteIssueError) {
      setNotice({ message: formatRequestError(inviteIssueError instanceof Error ? inviteIssueError.message : 'Не удалось создать приглашение', inviteIssueError) });
    } finally {
      setInviteBusy(false);
    }
  };

  if (inviteAccess === 'joining') return <div role="status" style={{ padding: 24, color: '#d8b978' }}>Присоединяем к бою…</div>;
  if (inviteAccess === 'error') return <div role="alert" style={{ padding: 24, color: '#c0392b' }}>{inviteError ?? 'Приглашение недействительно или истекло'}</div>;
  if (!meta) return error
    ? <ReadError message={error} retry={reload} />
    : <div role="status" style={{ padding: 24, color: '#d8b978' }}>Загрузка боя…</div>;

  return (
    <div style={{ maxWidth: 960, margin: '0 auto', color: 'var(--site-text)' }}>
      <div className="site-page-head" style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 12, marginBottom: 20 }}>
        <h1 className="site-heading" style={{ fontSize: 30, margin: 0 }}>{meta?.name ?? 'Бой'}</h1>
        <span aria-description={connected ? 'подключено (realtime)' : 'переподключение…'} style={{
          width: 10, height: 10, borderRadius: '50%', background: connected ? '#3fb950' : '#c9a227',
        }} />
        <span style={{ fontSize: 13, color: '#a99f8b' }}>Раунд {state.round}</span>
        {isEncounterOwner && <button onClick={nextTurn} disabled={commandsDisabled} style={btn}>Следующий ход →</button>}
        {isEncounterOwner && <button
          onClick={() => { void copyInvite(); }}
          disabled={inviteBusy || commandsDisabled}
          aria-description="Создать подписанное приглашение на 15 минут"
          style={{ ...btnGhost, marginLeft: 'auto' }}
        >{inviteBusy ? 'Создаём…' : 'Скопировать приглашение'}</button>}
      </div>

      {error && <ReadError message={error} retry={reload} />}
      {streamError && <ReadError message={streamError} retry={reload} />}
      {logError && <ReadError message={logError} retry={reloadLog} />}
      {isEncounterOwner && <details style={{ marginBottom: 16, padding: '10px 12px', border: '1px solid #55462e', borderRadius: 8 }}>
        <summary style={{ cursor: 'pointer', color: '#d8b978' }}>Игроки · {players.length}</summary>
        <p style={{ fontSize: 13, color: '#c9b98a' }}>
          {players.length ? 'Призывы появляются вместе с героем. На карточке существа можно передать управление другому игроку. Он сможет менять хиты и эффекты.' : 'Скопируйте приглашение, чтобы добавить игроков.'}
        </p>
        {players.map(member => (
          <div key={member} style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, marginBottom: 8 }}>
            <b style={{ flex: 1 }}>{playerName(member)}</b>
            {revoking === member ? <>
              <span style={{ flexBasis: '100%', color: '#e8b98a' }}>
                С доски исчезнут герои игрока и их призывы. Управление остальными порученными существами вернётся мастеру.
                Листы сохранятся. Все выданные ссылки-приглашения перестанут действовать.
              </span>
              <button type="button" disabled={commandsDisabled} style={btn} onClick={async () => {
                if (await apply({ revoke_user_id: member })) setRevoking(null);
              }}>Подтвердить отзыв доступа</button>
              <button type="button" style={btnGhost} onClick={() => setRevoking(null)}>Отмена</button>
            </> : <button type="button" disabled={commandsDisabled} style={btnGhost}
              onClick={() => setRevoking(member)}>Отозвать доступ</button>}
          </div>
        ))}
        <button type="button" disabled={submitting} style={btnGhost} onClick={() => void reload()}>Обновить список</button>
      </details>}
      {notice && (
        <div role={notice.success ? 'status' : 'alert'} style={noticeStyle}>
          <span style={{ flex: 1 }}>{notice.message}</span>
          <button onClick={() => setNotice(null)} aria-label="Закрыть уведомление" style={btnGhost}>✕</button>
        </div>
      )}

      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        {state.combatants.map((c, i) => {
          const pct = c.maxHp > 0 ? Math.round((c.hp / c.maxHp) * 100) : 0;
          const active = i === state.activeIndex;
          const canRemove = isEncounterOwner || Boolean(user && c.characterId && c.ownerUserId === user.id);
          const canPatch = canPatchCombatant(c, user?.id, isEncounterOwner);
          const delegated = canPatch && !isEncounterOwner && !c.characterId;
          const summoner=c.summon && state.combatants.find(row=>row.actorId===c.summon?.ownerActorId);
          return (
            <div key={c.actorId} style={{
              border: `1px solid ${active ? '#8a7320' : '#3a332a'}`, borderRadius: 10, padding: 10,
              background: active ? '#241f16' : '#1c1813',
            }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 10 }}>
                <b style={{ fontSize: 15 }}>{c.name}</b>
                {c.summon ? <span style={{...tag,color:'#e9cd92'}}>{c.summon.kind==='familiar'?'Фамильяр':'Призыв'} · {summoner?.name}</span>
                  : c.isMonster && <span style={tag}>монстр</span>}
                {delegated && <span style={tag}>Под вашим управлением</span>}
                {isEncounterOwner && !c.characterId && players.length > 0 && (
                  <label style={{ fontSize: 13 }}>Ведёт{' '}
                    <select aria-label={`Управление существом «${c.name}»`} disabled={commandsDisabled}
                      style={{ ...input, maxWidth: 180 }} value={c.controllerUserId ?? ''}
                      onChange={(e) => void apply({ assign_creature: { actor_id: c.actorId, controller_user_id: e.currentTarget.value || null } })}>
                      <option value="">Мастер</option>
                      {players.map(member => <option key={member} value={member}>{playerName(member)}</option>)}
                    </select>
                  </label>
                )}
                {typeof c.ac === 'number' && <span style={{ ...tag, background: '#2b3a2b' }}>КД {c.ac}</span>}
                <span style={{ marginLeft: 'auto', fontSize: 14, color: c.hp <= 0 ? '#c0392b' : '#d8b978' }}>
                  {c.hp}/{c.maxHp}{c.temp ? ` (+${c.temp})` : ''}
                </span>
                {canRemove && (!c.summon ? <button onClick={() => removeCombatant(c)} disabled={commandsDisabled} aria-description="Убрать из боя" style={btnGhost}>✕</button>
                  : <button style={btnGhost} disabled={commandsDisabled} onClick={()=>{
                    if(window.confirm(`Завершить призыв «${c.name}»? Существо исчезнет с доски и из активных призывов листа.`))void removeCombatant(c);
                  }}>Завершить призыв</button>)}
              </div>
              {c.summon && <p style={{margin:'6px 0',color:'#b8b2a1',fontSize:13,lineHeight:1.55}}>
                {c.summon.kind==='familiar'
                  ? `Своя инициатива · ${c.initiative} (к20 ${(c.initiative??0)-(c.summon.modifier??0)} ${(c.summon.modifier??0)<0?'−':'+'} ${Math.abs(c.summon.modifier??0)})`
                  : 'Ход сразу после призывателя'}
                {' · '}{c.summon.duration==='concentration'?'Пока сохраняется концентрация'
                  :c.summon.duration==='rounds'?`Осталось раундов — ${c.summon.rounds}`
                  :c.summon.kind==='familiar'?'До отзыва или потери всех хитов':'До потери всех хитов'}
              </p>}
              <div style={{ height: 8, borderRadius: 5, background: '#3a332a', overflow: 'hidden', margin: '6px 0' }}>
                <div style={{ height: '100%', width: `${pct}%`, background: pct > 50 ? '#3fb950' : pct > 20 ? '#c9a227' : '#c0392b', transition: 'width .2s' }} />
              </div>
              {c.characterId && user && c.ownerUserId === user.id && <>
                <a style={{ color: '#dbc381', fontSize: 13 }} href={'/characters-v3/' + encodeURIComponent(c.characterId)}>Открыть лист для действий</a>
                {c.pendingInteraction && <EncounterInteraction key={c.pendingInteraction.id} prompt={c.pendingInteraction}
                  seq={seq} apply={applyEncounter} disabled={commandsDisabled} />}
              </>}
              {!!c.activeEffects?.length && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginBottom: 6 }}>
                  {groupActiveEffectsForDisplay(c.activeEffects as unknown as ActiveEffectEntry[]).map((group) => (
                    <ActiveEffectCard
                      key={group.key}
                      group={group}
                      actions={canPatch ? <button
                        type="button"
                        style={btnGhost}
                        disabled={commandsDisabled}
                        onClick={() => removeConditions(c, group.effects.map((effect) => effect.id))}
                        aria-description="Снять"
                      >✕</button> : undefined}
                    />
                  ))}
                </div>
              )}
              {canPatch && <RowActions
                owner={isEncounterOwner}
                disabled={commandsDisabled}
                onDamage={(n) => damage(c, n)}
                onHeal={(n) => heal(c, n)}
                onCondition={(opt) => addCondition(c, opt)}
              />}
            </div>
          );
        })}
        {!state.combatants.length && <p style={{ color: '#a99f8b' }}>В бою пока никого. Добавьте участников ниже.</p>}
      </div>

      <div style={{ marginTop: 16, display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <button onClick={() => setAddingChar((v) => !v)} style={btn}>+ Персонаж</button>
        {isEncounterOwner && <>
          <strong style={{ width: '100%', color: '#e8b98a', fontSize: 12 }}>
            Мастер вручную задаёт хиты и КД. Правки на доске попадают в журнал боя.
          </strong>
          <input disabled={submitting} value={manualName} onChange={(e) => setManualName(e.target.value)} placeholder="Имя существа" style={input} />
          <input disabled={submitting} value={manualHp} onChange={(e) => setManualHp(e.target.value)} type="number" style={{ ...input, width: 70 }} aria-label="HP" />
          <input disabled={submitting} value={manualAc} onChange={(e) => setManualAc(e.target.value)} type="number" style={{ ...input, width: 60 }} aria-label="КД" />
          <button disabled={commandsDisabled} onClick={addManual} style={btn}>+ Существо</button>
        </>}
      </div>

      {addingChar && (
        <div style={{ marginTop: 8, border: '1px solid #3a332a', borderRadius: 8, padding: 8, background: '#1c1813', maxHeight: 220, overflowY: 'auto' }}>
          {charError && <ReadError message={charError} retry={() => setCharError(null)} />}
          {!charError && chars === null && <p style={{ color: '#a99f8b' }}>Загрузка…</p>}
          {chars?.map((ch) => (
            <button key={ch.id} disabled={commandsDisabled} onClick={() => addFromCharacter(ch)} style={{ ...btnGhost, display: 'block', width: '100%', textAlign: 'left', margin: '2px 0' }}>
              {ch.name} · {ch.current_hp ?? 0}/{ch.max_hp ?? 0} HP
            </button>
          ))}
          {chars?.length === 0 && <p style={{ color: '#a99f8b' }}>Нет собственных персонажей вне забегов.</p>}
        </div>
      )}

      {/* Общий журнал боя — все события этого боя (урон/лечение/состояния/ход), live из SSE. */}
      <div style={{ marginTop: 16 }}>
        <button onClick={() => setShowLog((v) => !v)} style={{ ...btnGhost, width: '100%', textAlign: 'left' }}>
          {showLog ? '▾' : '▸'} Журнал боя{log.length ? ` (${log.length})` : ''}
        </button>
        {showLog && (
          <div style={{ marginTop: 6, border: '1px solid #3a332a', borderRadius: 8, padding: 8, background: '#161210', maxHeight: 240, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 3 }}>
            {log.length ? log.map((l, i) => (
              <div key={`${l.seq}-${i}`} style={{ fontSize: 12.5, color: '#c9b98a', lineHeight: 1.5 }}>
                <span style={{ color: '#6b5f4a', marginRight: 6 }}>#{l.seq}</span>{l.text}
              </div>
            )) : <span style={{ color: '#a99f8b', fontSize: 13 }}>Событий пока нет.</span>}
          </div>
        )}
      </div>
    </div>
  );
}

function ReadError({ message, retry }: { message: string; retry: () => void }) {
  return (
    <div role="alert" style={noticeStyle}>
      <span style={{ flex: 1 }}>{message}</span>
      <button onClick={retry} style={btnGhost}>Повторить загрузку</button>
    </div>
  );
}

function RowActions({ disabled, owner, onDamage, onHeal, onCondition }: {
  owner: boolean;
  disabled: boolean;
  onDamage: (n: number) => void;
  onHeal: (n: number) => void;
  onCondition: (opt: { id: string; label: string }) => Promise<boolean>;
}) {
  const [amt, setAmt] = useState('');
  const [condition, setCondition] = useState('');
  const n = Math.max(0, parseInt(amt, 10) || 0);
  const selectCondition = async (value: string) => {
    setCondition(value);
    const opt = CONDITIONS.find((c) => c.id === value);
    if (opt && await onCondition(opt)) setCondition('');
  };
  return (
    <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
      <span style={{ color: '#e8b98a', fontSize: 11 }}>{owner ? 'Правка мастера' : 'Ручная правка'}</span>
      <input value={amt} onChange={(e) => setAmt(e.target.value)} type="number" placeholder="кол-во" style={{ ...input, width: 70 }} />
      <button disabled={disabled} onClick={() => n && onDamage(n)} style={{ ...btn, background: '#5a2b2b' }}>Урон</button>
      <button disabled={disabled} onClick={() => n && onHeal(n)} style={{ ...btn, background: '#2b4a2b' }}>Лечение</button>
      <select disabled={disabled} onChange={(e) => void selectCondition(e.target.value)} value={condition} style={{ ...input, width: 150 }}>
        <option value="">+ состояние…</option>
        {CONDITIONS.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
      </select>
    </div>
  );
}

const btn: React.CSSProperties = { padding: '5px 10px', borderRadius: 6, border: '1px solid var(--site-line)', background: 'var(--site-panel-raised)', color: 'var(--site-text)', fontSize: 13, cursor: 'pointer' };
const noticeStyle: React.CSSProperties = { margin: '0 0 12px', padding: '8px 12px', borderRadius: 8, border: '1px solid #7a4a2b', background: '#2b1f16', color: '#e8b98a', display: 'flex', gap: 10, alignItems: 'center', fontSize: 13 };
const btnGhost: React.CSSProperties = { padding: '4px 8px', borderRadius: 6, border: '1px solid var(--site-line)', background: 'transparent', color: 'var(--site-muted)', fontSize: 12, cursor: 'pointer' };
const input: React.CSSProperties = { padding: '5px 8px', borderRadius: 6, border: '1px solid var(--site-line)', background: 'var(--site-panel)', color: 'var(--site-text)', fontSize: 13 };
const tag: React.CSSProperties = { fontSize: 11, padding: '1px 6px', borderRadius: 4, background: '#2b2520', color: '#c9b98a' };

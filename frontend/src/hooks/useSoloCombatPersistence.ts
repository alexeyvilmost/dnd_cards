import type { MutableRefObject } from 'react';
import { useCallback, useEffect, useRef } from 'react';
import type { NavigateFunction } from 'react-router-dom';
import { ApiRequestError } from '../api/client';
import { charactersV3Api, characterV3ErrorMessage, type CharacterRuntimeCommandRequest } from '../character/api';
import { acceptedRuntimeCommandReceipt } from '../character/sheetRuntimeCommand';
import { runtimeInventoryPayload, writeRulesEngineRuntimeTurnState } from '../character/runtime';
import { newSheetRuntimeCommandId } from '../character/sheetCombatSession';
import type { ForgeCharacter } from '../character/types';
import { finalizeCombatOutcome } from '../solo-combat/engine';
import { clearIncompatibleCombatSnapshot } from '../solo-combat/rulesUpgrade';
import { writeDedicatedCombatTurnState } from '../solo-combat/turnState';
import { controlledCharacterIds, type SoloCombatState } from '../solo-combat/types';
import {changeLaboratoryScene, clearLaboratorySession, saveLaboratoryAction, saveLaboratorySession,
  type LaboratoryRecording} from '../solo-combat/laboratorySession';

interface SoloCombatPersistenceOptions {
  laboratory?: boolean;
  id: string | undefined;
  roguelikeRunId: string | null;
  characterRef: MutableRefObject<ForgeCharacter | null>;
  participantCharactersRef: MutableRefObject<Record<string, ForgeCharacter>>;
  setCharacter: (character: ForgeCharacter | null) => void;
  setParticipantCharacters: (characters: Record<string, ForgeCharacter>) => void;
  setState: (state: SoloCombatState | null) => void;
  setBusy: (busy: boolean) => void;
  setError: (message: string | null, recovery?: 'reload') => void;
  navigate: NavigateFunction;
}

/** Owns legacy local saves; canonical serialization, revisions and command IDs stay unchanged. */
export function useSoloCombatPersistence({id, laboratory = false, roguelikeRunId, characterRef, participantCharactersRef, setCharacter, setParticipantCharacters, setState, setBusy, setError, navigate}: SoloCombatPersistenceOptions) {
  const sessionKey = `${id ?? ''}:${roguelikeRunId ?? ''}:${laboratory}`;
  const sessionRef = useRef({key: sessionKey, active: true, inFlight: false, needsReload: false});
  if (sessionRef.current.key !== sessionKey) sessionRef.current = {key: sessionKey, active: true, inFlight: false, needsReload: false};
  const session = sessionRef.current;
  const ownsSession = useCallback(() => sessionRef.current === session && session.active, [session]);
  useEffect(() => {
    session.active = true;
    return () => { session.active = false; };
  }, [session]);
  const save = useCallback(async (next: SoloCombatState, newLaboratory: boolean, recording?: LaboratoryRecording | null) => {
    next = finalizeCombatOutcome(next);
    const currentCharacter = characterRef.current;
    if (!currentCharacter || !id) throw new Error('Лист персонажа не загружен');
    if (laboratory) {
      const rows = recording
        ? await saveLaboratoryAction(id, next, participantCharactersRef.current, recording, ownsSession, setError)
        : saveLaboratorySession(id, next, participantCharactersRef.current, newLaboratory, recording);
      if (!ownsSession()) return;
      if (newLaboratory) {
        try { await changeLaboratoryScene(id, 'remember'); }
        catch (reason) {
          if (ownsSession()) setError(reason instanceof Error ? reason.message : 'Не удалось сохранить начало боя.');
        }
        if (!ownsSession()) return;
      }
      participantCharactersRef.current = rows; characterRef.current = rows[id];
      setParticipantCharacters(rows); setCharacter(rows[id]); setState(next);
      return;
    }
    const actor = next.world.actors[id];
    const participantIds = controlledCharacterIds(next).sort();
    if (participantIds.length > 1) {
      const rows = participantCharactersRef.current;
      const expectedRevisions = Object.fromEntries(participantIds.map((actorId) => {
        const row = rows[actorId];
        if (!row) throw new Error(`Лист участника ${actorId} не загружен`);
        return [actorId, Number(next.participantRuntimeRevisions?.[actorId] ?? row.runtime_revision ?? 0)];
      }));
      const nextRevisions = Object.fromEntries(participantIds.map((actorId) => [
        actorId,
        expectedRevisions[actorId] + 1,
      ]));
      const predicted = {
        ...next,
        runtimeRevision: nextRevisions[id],
        participantRuntimeRevisions: nextRevisions,
      };
      const ruleset = next.world.ruleset;
      const request: CharacterRuntimeCommandRequest = {
        command_id: newSheetRuntimeCommandId(),
        roguelike_run_id: roguelikeRunId ?? undefined,
        ruleset_ref: {
          system_id: ruleset.systemId,
          release_id: ruleset.releaseId,
          content_hash: ruleset.contentHash,
          errata_version: ruleset.errataVersion,
        },
        participants: participantIds.map((actorId) => {
          const row = rows[actorId];
          const participantActor = next.world.actors[actorId];
          return {
            character_id: actorId,
            expected_runtime_revision: expectedRevisions[actorId],
            patch: {
              current_hp: participantActor.runtime.hp.current,
              resources: participantActor.runtime.resources,
              max_resources: participantActor.runtime.maxResources,
              active_effects: participantActor.runtime.activeEffects,
              inventory_items: runtimeInventoryPayload(participantActor.runtime),
              turn_state: actorId === id
                ? writeDedicatedCombatTurnState(row.turn_state, participantActor.runtime, predicted)
                : writeRulesEngineRuntimeTurnState(row.turn_state, participantActor.runtime),
            },
          };
        }),
        events: [],
      };
      session.needsReload = true;
      const response = await charactersV3Api.postRuntimeCommand(request);
      if (!ownsSession()) return;
      const acceptedRows = acceptedRuntimeCommandReceipt(request, response);
      // These commands always have a fresh ID. A replay only proves an
      // earlier commit, not that our predicted world is still current.
      if (response.replayed) throw new Error('Требуется обновить состояние боя.');
      const mergedRows = { ...rows, ...acceptedRows };
      participantCharactersRef.current = mergedRows;
      setParticipantCharacters(mergedRows);
      characterRef.current = mergedRows[id];
      setCharacter(mergedRows[id]);
      setState(predicted);
      return;
    }
    const nextRevision = next.runtimeRevision + 1;
    const predicted = {
      ...next,
      runtimeRevision: nextRevision,
      participantRuntimeRevisions: {
        ...(next.participantRuntimeRevisions ?? {}),
        [id]: nextRevision,
      },
    };
    const turnState = writeDedicatedCombatTurnState(
      currentCharacter.turn_state,
      actor.runtime,
      predicted,
    );
    session.needsReload = true;
    const saved = await charactersV3Api.patchRuntime(id, {
      expected_runtime_revision: next.runtimeRevision,
      current_hp: actor.runtime.hp.current,
      resources: actor.runtime.resources,
      max_resources: actor.runtime.maxResources,
      active_effects: actor.runtime.activeEffects,
      inventory_items: runtimeInventoryPayload(actor.runtime),
      turn_state: turnState,
    }, roguelikeRunId ? { runId: roguelikeRunId, intent: 'combat' } : undefined);
    if (!ownsSession()) return;
    if (saved.id !== id || !Number.isSafeInteger(saved.runtime_revision) || Number(saved.runtime_revision) < nextRevision) {
      throw new Error('Сервер не подтвердил изменение листа.');
    }
    const acceptedRevision = Number(saved.runtime_revision);
    characterRef.current = saved;
    setCharacter(saved);
    const mergedRows = { ...participantCharactersRef.current, [saved.id]: saved };
    participantCharactersRef.current = mergedRows;
    setParticipantCharacters(mergedRows);
    setState({
      ...predicted,
      runtimeRevision: acceptedRevision,
      participantRuntimeRevisions: {...predicted.participantRuntimeRevisions, [id]: acceptedRevision},
    });
  }, [id, laboratory, roguelikeRunId, ownsSession, session]);

  const persist = useCallback(async (next: SoloCombatState, newLaboratory = false, recording?: LaboratoryRecording | null) => {
    if (!ownsSession() || session.inFlight || session.needsReload) return;
    session.inFlight = true;
    if (!laboratory || recording) setBusy(true);
    try {
      await save(next, newLaboratory, recording);
      session.needsReload = false;
    } finally {
      session.inFlight = false;
      if (ownsSession()) setBusy(false);
    }
  }, [ownsSession, session, laboratory, save]);

  const resetStaleCombat = useCallback(async () => {
    if (!ownsSession() || session.inFlight || session.needsReload) return;
    if(laboratory && id) {clearLaboratorySession(id); navigate('/combat-lab', {replace:true}); return;}
    const current = characterRef.current;
    if (!current || !id) return;
    session.inFlight = true;
    setBusy(true);
    try {
      const saved = await charactersV3Api.patchRuntime(id, {
        expected_runtime_revision: Number(current.runtime_revision ?? 0),
        turn_state: clearIncompatibleCombatSnapshot(current.turn_state),
	  }, roguelikeRunId ? { runId: roguelikeRunId, intent: 'combat' } : undefined);
      if (!ownsSession()) return;
      characterRef.current = saved;
      setCharacter(saved);
      navigate(`/characters-v3/${id}`);
    } catch (reason) {
      if (!ownsSession()) return;
      session.needsReload = true;
      setError(reason instanceof ApiRequestError
        ? characterV3ErrorMessage(reason, 'Не удалось сбросить устаревший бой.')
        : reason instanceof Error ? reason.message : 'Не удалось сбросить устаревший бой.', 'reload');
      setBusy(false);
    } finally {
      session.inFlight = false;
    }
  }, [id, laboratory, navigate, roguelikeRunId, ownsSession, session]);

  const apply = useCallback((next: SoloCombatState, recording?: LaboratoryRecording | null) => {
    if (!ownsSession() || session.inFlight || session.needsReload) return;
    setError(null);
    void persist(next, false, recording).catch((reason) => {
      if (!ownsSession()) return;
      if (session.needsReload) {
        setError(characterV3ErrorMessage(reason, 'Сохранение хода не подтверждено. Обновите страницу перед следующим действием.'), 'reload');
      } else setError(reason instanceof Error ? reason.message : 'Не удалось сохранить ход.');
    });
  }, [persist, ownsSession, session]);

  return {persist, apply, resetStaleCombat};
}

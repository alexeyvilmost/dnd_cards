import {useCallback, useEffect, useRef, type RefObject} from 'react';
import {ApiRequestError, formatRequestError} from '../api/client';
import {playerFacingSheetActionError} from '../character/sheetActionError';
import {roguelikeApi, type RoguelikeRun} from '../roguelike/api';
import {commandCombatInteraction} from '../roguelike/combatInteraction';
import {commandCombatRulesUpgrade} from '../roguelike/combatRulesUpgrade';
import type {RoguelikeCombatIntent} from '../roguelike/combatWorker';
import {resumePendingMovement} from '../solo-combat/engine';
import type {SoloCombatState} from '../solo-combat/types';
import type {SelectedAction} from '../solo-combat/selectedAction';

export type CombatRecovery = 'upgrade' | 'refresh' | 'reload';
const staleCodes = new Set([
  'run_revision_conflict', 'party_revision_conflict', 'runtime_revision_conflict',
  'combat_revision_stale', 'combat_decision_stale', 'roguelike_phase_conflict', 'combat_required', 'trusted_combat_missing',
]);

interface CommandSession {
  key: string;
  active: boolean;
  inFlight: boolean;
  pending?: {minRevision: number; message: string};
}

interface CombatCommandDispatchOptions {
  sessionKey: string;
  runRef: RefObject<RoguelikeRun | null>;
  presentationBlockedRef: RefObject<boolean>;
  applyLocal: (state: SoloCombatState) => void;
  applyLaboratory?: (command: SelectedAction) => void;
  onAccepted: (run: RoguelikeRun) => void;
  setBusy: (busy: boolean) => void;
  setError: (message: string | null, recovery?: CombatRecovery) => void;
}

function validateCombatRun(run: RoguelikeRun, current: RoguelikeRun, minRevision: number) {
  if (current.id !== run.id || !Number.isSafeInteger(current.revision) || current.revision < minRevision
    || current.phase !== run.phase || current.character_id !== run.character_id || !current.character
    || current.character.id !== run.character?.id || !current.combat_state?.world
    || current.combat_state.world.id !== run.combat_state?.world.id) {
    throw new Error('Сервер не вернул актуальное состояние боя');
  }
}

/** Owns request lifecycle only. Intent execution, durable command IDs and
 * compatibility with pinned artifacts remain in the canonical engine/transport. */
export function useCombatCommandDispatch({sessionKey, runRef, presentationBlockedRef, applyLocal, applyLaboratory, onAccepted, setBusy, setError}: CombatCommandDispatchOptions) {
  const sessionRef = useRef<CommandSession>({key: sessionKey, active: true, inFlight: false});
  if (sessionRef.current.key !== sessionKey) sessionRef.current = {key: sessionKey, active: true, inFlight: false};
  const session = sessionRef.current;
  useEffect(() => {
    session.active = true;
    return () => { session.active = false; };
  }, [session]);
  const execute = useCallback(async (operation: RoguelikeCombatIntent | 'upgrade' | 'refresh') => {
    const run = runRef.current;
    if (!run || !session.active || sessionRef.current !== session || session.inFlight) return;
    if (Boolean(session.pending) !== (operation === 'refresh')) return;
    session.inFlight = true;
    const isCurrent = () => session.active && sessionRef.current === session && runRef.current?.id === run.id;
    // Keep only the minimum accepted revision and support message. A retry of
    // reconciliation must never issue a command, even after a partial move.
    const reconcile = async () => {
      const pending = session.pending;
      if (!pending) return;
      try {
        const current = await roguelikeApi.get(run.id);
        if (!isCurrent()) return;
        validateCombatRun(run, current, pending.minRevision);
        onAccepted(current);
        session.pending = undefined;
        setError(`${pending.message} Состояние боя обновлено. Проверьте результат.`);
      } catch (reason) {
        const detail = formatRequestError('Не удалось обновить состояние боя. Действия приостановлены.', reason);
        if (isCurrent()) setError(`${pending.message} ${detail}`, 'refresh');
      }
    };
    setBusy(true);
    let sent = operation === 'upgrade';
    let minRevision = run.revision;
    try {
      if (operation === 'refresh') return await reconcile();
      setError(null);
      const accepted = operation === 'upgrade' ? await commandCombatRulesUpgrade(run)
        : await commandCombatInteraction(run, operation, async (current, command) => {
          if (!isCurrent()) throw new Error('Бой закрыт.');
          sent = true;
          const next = await roguelikeApi.command(current.id, current.revision, 'combat_intent', {intent: command});
          // A legacy route can issue another step immediately. Never chain it
          // to a receipt for a different battle or to a stale postimage.
          validateCombatRun(run, next, current.revision + 1);
          minRevision = next.revision;
          return next;
        });
      if (operation === 'upgrade') validateCombatRun(run, accepted, run.revision + 1);
      if (isCurrent()) onAccepted(accepted);
    } catch (reason) {
      if (!isCurrent()) return;
      const cause = reason instanceof Error && reason.cause instanceof ApiRequestError ? reason.cause : reason;
      const apiError = cause instanceof ApiRequestError ? cause : undefined;
      const stale = staleCodes.has(apiError?.code ?? '');
      const status = apiError?.status;
      const uncertain = !status || status === 408 || status >= 500;
      const message = formatRequestError(stale ? 'Состояние боя изменилось.'
        : apiError && uncertain && cause === reason ? 'Сервер не подтвердил выполнение команды.'
        : playerFacingSheetActionError(reason), cause);
      if (sent && (stale || uncertain || minRevision > run.revision)) {
        session.pending = {minRevision, message};
        await reconcile();
      } else if (operation !== 'upgrade' && apiError?.code === 'combat_rules_version' && status === 409) {
        setError(message, 'upgrade');
      } else setError(message);
    } finally {
      session.inFlight = false;
      if (isCurrent()) setBusy(false);
    }
  }, [session, runRef, onAccepted, setBusy, setError]);
  const dispatch = useCallback((intent: RoguelikeCombatIntent, local: () => SoloCombatState, command?: SelectedAction) => {
    if (!session.active || sessionRef.current !== session || session.inFlight || session.pending) return;
    // Held-roll dialogs own their continuation even while cosmetic feedback is
    // playing. The authoritative engine still validates the pending decision.
    if (presentationBlockedRef.current && intent.type !== 'd20_interrupt' && intent.type !== 'death_save') return;
    if (runRef.current) return void execute(intent);
    try {
      if (command && applyLaboratory) return applyLaboratory(command);
      applyLocal(resumePendingMovement(local()));
    }
    catch (reason) { setError(playerFacingSheetActionError(reason)); }
  }, [session, runRef, presentationBlockedRef, applyLocal, applyLaboratory, execute, setError]);
  return Object.assign(dispatch, {upgrade: () => execute('upgrade'), refresh: () => execute('refresh')});
}

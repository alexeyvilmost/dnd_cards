import { useEffect, useRef, useState } from 'react';
import { ApiRequestError, formatRequestError } from '../api/client';
import type { EncounterApply } from './encountersApi';
import type { Combatant, PendingAttack, PendingSave } from './encounterTypes';
import {
  cacheDecision, matchingPrompt, prepareEncounterDecision, readDecision, rebaseDecision,
  type EncounterDecisionDraft,
} from './encounterDecision';

interface Options {
  enabled: boolean;
  scope?: string;
  own?: Combatant;
  seq: number;
  apply: EncounterApply;
  refresh: () => Promise<void>;
  save: (pending: PendingSave) => Promise<EncounterDecisionDraft | undefined>;
  attack: (pending: PendingAttack) => Promise<EncounterDecisionDraft | undefined>;
}

interface Issue {
  scope: string;
  message: string;
  action: 'confirm' | 'rebase' | 'refresh' | 'reopen';
  draft?: EncounterDecisionDraft;
  decline?: PendingAttack;
}

/** One queue for both dialogs. Resolving a prompt in a second tab or losing
 * membership invalidates its local continuation. Never automatically resend
 * a POST, even if a draft survives a full page reload. */
export function useEncounterDecisions(options: Options) {
  const latest = useRef(options);
  latest.current = options;
  const busy = useRef(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const [issue, setIssue] = useState<Issue | null>(null);
  const [cycle, setCycle] = useState(0);
  const { own, enabled, scope, seq } = options;
  const current = issue?.scope === scope ? issue : null;
  const working = () => mounted.current && scope && latest.current.scope === scope && latest.current.own?.actorId === own?.actorId;

  const run = async (operation: () => Promise<void>) => {
    if (busy.current) return;
    busy.current = true;
    try { await operation(); }
    finally {
      busy.current = false;
      setCycle(v => v + 1);
    }
  };
  const refresh = async () => {
    if (!scope || !working()) return;
    setIssue(null);
    try { await latest.current.refresh(); }
    catch (e) {
      if (working()) setIssue({ scope, action: 'refresh', message: formatRequestError('Решение принято. Обновите лист, чтобы увидеть результат.', e) });
    }
  };
  const confirm = async (draft: EncounterDecisionDraft) => {
    if (!scope || !working()) return;
    const stored = cacheDecision(scope, draft);
    setIssue(null);
    try {
      await latest.current.apply(draft.op, draft.seq);
    } catch (reason) {
      if (!working()) return;
      const currentOwn = latest.current.own;
      if (!currentOwn || !matchingPrompt(draft, currentOwn)) {
        cacheDecision(scope, null);
        await refresh();
        return;
      }
      const conflict = reason instanceof ApiRequestError && reason.status === 409;
      const prompt = matchingPrompt(draft, currentOwn);
      const rejected = reason instanceof ApiRequestError && [400, 403, 409, 422].includes(reason.status ?? 0);
      setIssue({
        scope, draft, action: conflict ? 'rebase' : 'confirm',
        decline: rejected && prompt && 'attackTotal' in prompt ? prompt : undefined,
        message: formatRequestError((conflict ? 'Бой изменился. Проверьте лист перед повторным подтверждением.'
          : rejected ? reason.message : 'Ответ сервера не получен. Повторите подтверждение без нового броска.')
          + (stored ? '' : ' Браузер не смог сохранить решение до перезагрузки.'), reason),
      });
      return;
    }
    cacheDecision(scope, null);
    await refresh();
  };

  useEffect(() => {
    if (!enabled || !scope || !own || busy.current) return;
    if (current) {
      if (current.draft && !matchingPrompt(current.draft, own)) {
        cacheDecision(scope, null);
        void run(refresh);
      }
      return;
    }
    const draft = readDecision(scope, own);
    if (draft) {
      setIssue({ scope, action: 'confirm', draft, message: 'Осталось неподтверждённое решение. Повторите отправку без нового броска.' });
      return;
    }
    const save = own.pendingSaves?.[0];
    const attack = own.pendingAttacks?.[0];
    if (!save && !attack) return;
    void run(async () => {
      try {
        const command = await (save ? options.save(save) : options.attack(attack!));
        const actor = latest.current.own;
        if (command && working() && actor && matchingPrompt(command, actor)) await confirm(command);
      } catch (e) {
        if (working()) setIssue({
          scope, action: 'reopen', message: formatRequestError(e instanceof Error ? e.message : 'Не удалось подготовить решение.', e),
          decline: save ? undefined : attack,
        });
      }
    });
  }, [scope, enabled, own, seq, cycle, current]);

  const retry = () => {
    if (!enabled || !current || !own || !scope) return;
    const { action, draft } = current;
    if (action === 'refresh') return void run(refresh);
    if (!draft) return setIssue(null);
    const command = action === 'rebase' ? rebaseDecision(draft, own, seq) : draft;
    if (!command) return setIssue({ ...current, message: 'Эффекты цели изменились. Пропустите реакцию или обсудите её с мастером.' });
    void run(() => confirm(command));
  };
  const decline = current?.decline && own ? () => {
    if (!enabled || !current.decline) return;
    const pending = own.pendingAttacks?.find(p => p.id === current.decline!.id);
    if (!pending) return setIssue(null);
    const draft = prepareEncounterDecision({ field: 'pendingAttacks', pending, own, seq });
    void run(() => confirm(draft));
  } : undefined;
  return current ? { ...current, retry, decline, enabled } : null;
}

import { useState } from 'react';
import { newRequestId } from '../api/requestId';
import { formatRequestError } from '../api/client';
import { ReferenceItem } from '../components/EntityReferences';
import { isUnconfirmedCommand } from './useEncounterStream';
import type { ApplyOp, EncounterApply } from './encountersApi';
import type { PendingInteraction } from './encounterTypes';

export const relationName = { ally: 'Союзник', enemy: 'Противник', neutral: 'Нейтральная цель' } as const;

export function EncounterInteraction({ prompt, apply, seq, disabled }: {
  prompt: PendingInteraction; apply: EncounterApply; seq: number; disabled: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState<{ op: ApplyOp; seq: number }>();
  async function send(command: { op: ApplyOp; seq: number }) {
    if (busy || disabled) return;
    setBusy(true);
    setError('');
    try {
      await apply(command.op, command.seq);
      setRetry(undefined);
    } catch (reason) {
      const unknown = isUnconfirmedCommand(reason);
      setRetry(unknown ? command : undefined);
      setError(unknown ? 'Нет подтверждения от сервера. Повторите тот же запрос без нового броска.'
        : formatRequestError('Действие не применено.', reason));
    } finally { setBusy(false); }
  }
  const reply = (kind: 'accept' | 'cancel' | 'decline') => void send({
    op: { command_id: newRequestId(), interaction: { kind, id: prompt.id } }, seq,
  });
  return (
    <section aria-label="Совместное действие" aria-live="polite" className="forge-note"
      style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 12, margin: '10px 0', padding: '12px 16px', background: '#a3823420', borderInlineStart: '3px solid #c09b50', borderRadius: 6 }}>
      {prompt.entityType && prompt.entityId && <ReferenceItem compact newTab reference={{
        entity_type: prompt.entityType, entity_id: prompt.entityId, name: prompt.actionName, paths: [],
      }} />}
      <div style={{ flex: '1 1 270px' }}>
        <strong>{prompt.sourceName} → {prompt.targetName} · {prompt.actionName}</strong>
        <div>{relationName[prompt.relation]} · 5 футов · прямая видимость · без укрытия</div>
        <div>{prompt.outgoing ? 'Ожидаем ответа цели. Ресурсы пока не потрачены.'
          : 'При согласии сервер сделает броски и применит результат к обоим листам.'}</div>
      </div>
      {retry ? <button type="button" className="forge-btn" disabled={busy || disabled}
        onClick={() => void send(retry)}>Повторить запрос</button> : <>
        {!prompt.outgoing && <button type="button" className="forge-btn" disabled={busy || disabled}
          onClick={() => reply('accept')}>{prompt.save ? 'Сделать спасбросок' : 'Принять действие'}</button>}
        <button type="button" className="forge-btn ghost" disabled={busy || disabled}
          onClick={() => reply(prompt.outgoing ? 'cancel' : 'decline')}>{prompt.outgoing ? 'Отозвать действие' : 'Отклонить'}</button>
      </>}
      {error && <div role="alert">{error}</div>}
    </section>
  );
}

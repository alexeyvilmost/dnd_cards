import { useCallback, useEffect, useRef, useState } from 'react';
import {measureClientPhase} from '../api/performanceTelemetry';
import { ApiRequestError } from '../api/client';
import { characterV3ErrorMessage, type CharacterRuntimeCommandResponse, type SheetEquipmentPendingRequest } from './api';
import { commitSheetEquipmentRequest } from './sheetEquipmentCommit';
import type { ForgeCharacter } from './types';

export type SheetEquipmentOperation = { equip: string } | { unequip: string };

export const pendingEquipmentKey = (characterId: string) => `dnd:pending-equipment:v1:${characterId}`;

function readPending<T extends SheetEquipmentPendingRequest>(key: string): T | null {
  const raw = localStorage.getItem(key);
  if (!raw) return null;
  try {
    const request = JSON.parse(raw) as T;
    if (!request || typeof request !== 'object' || !request.command_id) return null;
    // Both the legacy single-participant command and an equipment intent
    // must belong to this character before any automatic reconciliation.
    const characterId = 'kind' in request
      ? request.kind === 'equipment_intent' && request.character_id
      : request.participants?.length === 1 && request.participants[0]?.character_id;
    return characterId && pendingEquipmentKey(characterId) === key ? request : null;
  } catch { return null; }
}

/** Mounted once per character. Retries persist and resend the original transition,
 * never rerun its rules, random choices or resource payments. */
export interface SheetEquipmentSaveInput<T extends SheetEquipmentPendingRequest> {
  characterId: string;
  disabled: boolean;
  prepare: (operation: SheetEquipmentOperation) => Promise<T>;
  commit: (request: T) => Promise<CharacterRuntimeCommandResponse>;
  loadCurrent: (characterId: string) => Promise<ForgeCharacter>;
  onUpdated: (character: ForgeCharacter) => void;
}
export function useSheetEquipmentSave<T extends SheetEquipmentPendingRequest>(input: SheetEquipmentSaveInput<T>) {
  const key = pendingEquipmentKey(input.characterId);
  const [pending, setPending] = useState(() => readPending<T>(key));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pendingRef = useRef(pending);
  const savingRef = useRef(false);
  const mounted = useRef(true);
  const latest = useRef(input);
  latest.current = input;

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const save = useCallback(async (operation?: SheetEquipmentOperation) => {
    const current = latest.current;
    if (!mounted.current || current.disabled || savingRef.current) return false;
    const hasPending = () => {
      if (pendingRef.current) return true;
      const stored = readPending<T>(key);
      if (!stored) return false;
      pendingRef.current = stored;
      setPending(stored);
      return true;
    };
    const unconfirmed = 'Предыдущее изменение ещё не подтверждено. Повторите сохранение перед новым выбором.';
    if (operation && hasPending()) {
      setError(unconfirmed);
      return false;
    }
    if (!operation && !pendingRef.current) return false;
    savingRef.current = true;
    setSaving(true); setError(null);
    let definitelyRejected = false;
    let commandId: string | undefined;
    const clear = () => {
      // Another tab may have stored a different transition while this POST
      // was in flight. Its uncertain outcome does not belong to this receipt.
      const stored = readPending<T>(key);
      const next = stored?.command_id === commandId ? null : stored;
      if (stored?.command_id === commandId) localStorage.removeItem(key);
      pendingRef.current = next;
      if (mounted.current) setPending(next);
    };
    try {
      let request = pendingRef.current;
      if (!request) {
        request = await measureClientPhase('equipment_prepare', () => current.prepare(operation!));
        if (!mounted.current || latest.current.disabled) return false;
        // Preparation can span several reads. A pending ID written by a
        // different tab in the meantime must survive this selection.
        if (hasPending()) { setError(unconfirmed); return false; }
        localStorage.setItem(key, JSON.stringify(request));
        pendingRef.current = request;
        if (mounted.current) setPending(request);
      }
      const immutable = request;
      commandId = immutable.command_id;
      const result = await commitSheetEquipmentRequest({
        request: immutable,
        commit: () => measureClientPhase('equipment_commit', () => current.commit(immutable)),
        loadCurrent: current.loadCurrent,
        viewingCharacterId: current.characterId,
        onDefinitiveRejection: () => { definitelyRejected = true; clear(); },
      });
      clear();
      if (mounted.current) current.onUpdated(result.characters[current.characterId]);
      return true;
    } catch (cause) {
      if (definitelyRejected) {
        try {
          const character = await current.loadCurrent(current.characterId);
          if (mounted.current) current.onUpdated(character);
        } catch { /* Preserve the original command error. */ }
      }
      if (mounted.current) {
        const fallback = pendingRef.current
          ? 'Сохранение экипировки не подтверждено. Можно повторить сохранение того же изменения.'
          : cause instanceof Error && !(cause instanceof ApiRequestError)
            ? cause.message : 'Не удалось изменить экипировку.';
        setError(characterV3ErrorMessage(cause, fallback));
      }
      return false;
    } finally {
      savingRef.current = false;
      if (mounted.current) setSaving(false);
    }
  }, [key]);

  // A lost response must not leave a permanent UI lock after a reload. One
  // idempotent reconciliation attempt is sufficient; persistent failures retain
  // the request and the explicit retry control rather than loop indefinitely.
  const reconciled = useRef(false);
  useEffect(() => {
    if (input.disabled || reconciled.current) return;
    reconciled.current = true;
    if (pendingRef.current) void save();
  }, [input.disabled, save]);

  useEffect(() => {
    const online = () => { if (pendingRef.current) void save(); };
    window.addEventListener('online', online);
    return () => window.removeEventListener('online', online);
  }, [save]);

  return { pending, saving, error, save };
}

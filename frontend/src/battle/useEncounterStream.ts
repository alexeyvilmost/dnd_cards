/**
 * Подписка на онлайн-бой в реальном времени. Грузит текущее состояние (GET) + историю журнала
 * (getEvents), затем открывает SSE-поток и применяет входящие события к локальному состоянию
 * (дедуп по seq), дозаписывая строки в общий журнал боя. Fetch-stream передаёт Bearer JWT;
 * reconnect открывает новый поток с последним непрерывным seq журнала.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiRequestError, formatRequestError } from '../api/client';
import {
  EncounterStreamError,
  encountersApi,
  type ApplyOp,
  type EncounterApply,
  type EncounterApplyResult,
} from './encountersApi';
import {
  applyEncounterEvent, emptyEncounterState, normalizeState,
  type Encounter, type EncounterEvent,
} from './encounterTypes';

export interface BattleLogLine { seq: number; text: string }

/** Строки журнала боя из одного события (структурный log приоритетнее legacy-строк events). */
function logLinesOf(ev: Pick<EncounterEvent, 'seq' | 'log' | 'events'>): BattleLogLine[] {
  const out: BattleLogLine[] = [];
  if (Array.isArray(ev.log) && ev.log.length) {
    for (const e of ev.log) if (e?.message) out.push({ seq: ev.seq, text: e.message });
  } else if (Array.isArray(ev.events)) {
    for (const s of ev.events) if (typeof s === 'string' && s) out.push({ seq: ev.seq, text: s });
  }
  return out;
}

const LOG_CAP = 300;
const EMPTY_STATE = emptyEncounterState();

export function isEncounterConflict(error: unknown): boolean {
  return error instanceof ApiRequestError && error.status === 409 && error.code === 'encounter_revision_conflict';
}

export function isUnconfirmedCommand(error: unknown): boolean {
  return error instanceof ApiRequestError && (!error.status || error.status === 408 || error.status >= 500);
}

interface EncounterSession {
  id: string;
  seq: number;
  journalSeq: number;
  queue: Promise<void>;
  controller: AbortController;
}

function waitForReconnect(ms: number, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false);
  return new Promise((resolve) => {
    const timer = window.setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve(true);
    }, ms);
    const onAbort = () => {
      window.clearTimeout(timer);
      resolve(false);
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

export function useEncounterStream(id: string | undefined) {
  const [snapshot, setSnapshot] = useState<Encounter | null>(null);
  const meta = snapshot?.id === id ? snapshot : null;
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [streamError, setStreamError] = useState<string | null>(null);
  const [logError, setLogError] = useState<string | null>(null);
  const [log, setLog] = useState<BattleLogLine[]>([]);
  const [attempt, setAttempt] = useState(0);
  const sessionRef = useRef<EncounterSession | null>(null);
  const [accessLost, setAccessLost] = useState(false);

  const stopIfDenied = useCallback((session: EncounterSession, reason: unknown) => {
    if (!(reason instanceof ApiRequestError) || ![401, 403, 404].includes(reason.status ?? 0)) return false;
    if (sessionRef.current !== session) return true;
    // Drop the board, history and pending reads together. An outstanding
    // response must not bring a removed player back into the room.
    sessionRef.current = null;
    session.controller.abort();
    setSnapshot(null);
    setLog([]);
    setLogError(null);
    setConnected(false);
    setStreamError(null);
    setAccessLost(true);
    setError(formatRequestError(reason.message, reason));
    return true;
  }, []);

  const readSnapshot = useCallback(async (session: EncounterSession) => {
    try {
      const enc = await encountersApi.get(session.id);
      if (sessionRef.current !== session) return false;
      if (enc.seq >= session.seq) {
        session.seq = enc.seq;
        setSnapshot({ ...enc, state: normalizeState(enc.state) });
      }
      setError(null);
      return true;
    } catch (reason) {
      if (stopIfDenied(session, reason)) return false;
      if (sessionRef.current === session) {
        const message = reason instanceof ApiRequestError && (reason.status === 403 || reason.status === 404)
          ? reason.message : 'Не удалось загрузить состояние боя.';
        setError(formatRequestError(message, reason));
      }
      return false;
    }
  }, [stopIfDenied]);

  const reload = useCallback(async () => {
    const session = sessionRef.current;
    if (!session && id) { setAttempt((n) => n + 1); return; }
    if (!session || session.id !== id) return;
    if (!meta || streamError) setAttempt((n) => n + 1);
    else await readSnapshot(session);
  }, [id, meta, streamError, readSnapshot]);

  const readLog = useCallback(async (session: EncounterSession) => {
    const throughSeq = session.journalSeq;
    try {
      const events = await encountersApi.getEvents(session.id);
      if (sessionRef.current !== session) return;
      const lines = events.filter((ev) => ev.seq <= throughSeq).flatMap(logLinesOf);
      setLog((prev) => [...lines, ...prev.filter((line) => line.seq > throughSeq)].slice(-LOG_CAP));
      setLogError(null);
    } catch (reason) {
      if (stopIfDenied(session, reason)) return;
      if (sessionRef.current === session) setLogError(formatRequestError('Не удалось загрузить журнал боя.', reason));
    }
  }, [stopIfDenied]);

  // GET может сразу вернуть несколько новых ходов. Дочитываем их журнал отдельно
  // от состояния, чтобы не потерять строки при опережающем ответе GET или POST.
  const appendEvent = useCallback((session: EncounterSession, ev: Pick<EncounterEvent, 'seq' | 'log' | 'events'>) => {
    if (ev.seq <= session.journalSeq) return;
    if (ev.seq !== session.journalSeq + 1) throw new EncounterStreamError('Пропущено событие боя. Восстанавливаем журнал…');
    session.journalSeq = ev.seq;
    const lines = logLinesOf(ev);
    if (lines.length) setLog((prev) => [...prev, ...lines].slice(-LOG_CAP));
  }, []);

  // Сохраняем версию, на которой собрана команда. После отказа перечитываем
  // подтверждённое состояние, не переотправляя потенциально исполненный POST.
  const apply: EncounterApply = useCallback((op: ApplyOp, expectedSeq: number): Promise<EncounterApplyResult> => {
    const session = sessionRef.current;
    if (!id || !session || session.id !== id) return Promise.reject(new Error('Бой не выбран'));
    const run = async (): Promise<EncounterApplyResult> => {
      if (sessionRef.current !== session) throw new Error('Бой изменился');
      try {
        const result = await encountersApi.apply(id, expectedSeq, op);
        if (sessionRef.current !== session) return result;
        if (result.seq > session.seq) {
          session.seq = result.seq;
          setSnapshot((prev) => prev && { ...prev, seq: result.seq, state: normalizeState(result.state) });
        }
        const committed = result.committed_seq ?? result.seq;
        // The worker writes the outcome only after target consent. Never
        // advance past that server-authored entry with an empty client log.
        if (!op.interaction && committed === session.journalSeq + 1) appendEvent(session, { ...op, seq: committed });
        return result;
      } catch (reason) {
        if (sessionRef.current === session && (isEncounterConflict(reason) || isUnconfirmedCommand(reason)
          || (reason instanceof ApiRequestError && (reason.status === 403 || reason.code === 'runtime_revision_conflict')))) {
          await readSnapshot(session);
        }
        throw reason;
      }
    };
    const command = session.queue.then(run);
    session.queue = command.then(() => undefined, () => undefined);
    return command;
  }, [id, readSnapshot, appendEvent]);

  useEffect(() => {
    setAccessLost(false);
    setSnapshot(null);
    setLog([]);
    setError(null);
    setStreamError(null);
    setLogError(null);
    setConnected(false);
    if (!id) return;
    const controller = new AbortController();
    const session: EncounterSession = { id, seq: -1, journalSeq: -1, queue: Promise.resolve(), controller };
    sessionRef.current = session;
    const { signal } = controller;
    (async () => {
      if (!await readSnapshot(session) || signal.aborted) return;
      session.journalSeq = session.seq;
      void readLog(session);

      let backoffMs = 500;
      while (!signal.aborted) {
        try {
          await encountersApi.stream(id, session.journalSeq, {
            signal,
            onOpen: () => {
              if (signal.aborted) return;
              backoffMs = 500;
              setConnected(true);
              setStreamError(null);
            },
            onEvent: (ev) => {
              if (signal.aborted || !Number.isSafeInteger(ev.seq)) return;
              appendEvent(session, ev);
              if (ev.seq <= session.seq) return;
              session.seq = ev.seq;
              setSnapshot((prev) => prev && { ...prev, seq: ev.seq, state: applyEncounterEvent(prev.state, ev) });
            },
          });
          if (signal.aborted) return;
          setStreamError('Соединение с боем прервано. Восстанавливаем связь…');
        } catch (reason) {
          if (signal.aborted) return;
          if (stopIfDenied(session, reason)) return;
          const message = reason instanceof EncounterStreamError ? reason.message : 'Не удалось подключиться к потоку боя.';
          setStreamError(formatRequestError(message, reason));
        }
        setConnected(false);
        if (!(await waitForReconnect(backoffMs, signal))) return;
        // Membership changes can leave seq unchanged. Refresh metadata on
        // reconnect without advancing the contiguous event cursor.
        await readSnapshot(session);
        backoffMs = Math.min(backoffMs * 2, 10_000);
      }
    })();
    return () => {
      sessionRef.current = null;
      controller.abort();
    };
  }, [id, attempt, readSnapshot, readLog, appendEvent, stopIfDenied]);

  const reloadLog = useCallback(() => {
    const session = sessionRef.current;
    if (session && session.id === id) return readLog(session);
  }, [id, readLog]);

  return {
    meta, state: meta?.state ?? EMPTY_STATE, connected, error, streamError, logError, accessLost,
    log, seq: meta?.seq ?? 0, reload, reloadLog, apply,
  };
}

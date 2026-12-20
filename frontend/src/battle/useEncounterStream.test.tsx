// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiRequestError } from '../api/client';
import { encountersApi, type EncounterStreamOptions } from './encountersApi';
import type { Encounter, EncounterEvent } from './encounterTypes';
import { useEncounterStream } from './useEncounterStream';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function encounter(seq: number, id = 'a'): Encounter {
  return { id, seq, name: id, owner_user_id: 'owner', state: { round: seq, activeIndex: 0, combatants: [] } };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

describe('useEncounterStream', () => {
  let root: Root;
  let room: ReturnType<typeof useEncounterStream>;
  let stream: EncounterStreamOptions;
  function Harness({ id }: { id: string }) {
    room = useEncounterStream(id);
    return null;
  }
  const render = (id = 'a') => act(async () => { root.render(<Harness id={id} />); });

  beforeEach(() => {
    root = createRoot(document.createElement('div'));
    vi.spyOn(encountersApi, 'get').mockImplementation(async (id) => encounter(4, id));
    vi.spyOn(encountersApi, 'getEvents').mockResolvedValue([]);
    vi.spyOn(encountersApi, 'stream').mockImplementation(async (_id, _seq, options) => {
      stream = options;
      options.onOpen?.();
      await new Promise<void>((end) => options.signal.addEventListener('abort', () => end(), { once: true }));
    });
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('keeps the latest SSE state when an older GET and POST complete after it', async () => {
    const read = deferred<Encounter>(), write = deferred<Encounter>();
    vi.spyOn(encountersApi, 'apply').mockReturnValueOnce(write.promise);
    await render();
    vi.mocked(encountersApi.get).mockReturnValueOnce(read.promise);
    const post = room.apply({ round: 5 }, room.seq);
    const get = room.reload();
    await act(async () => {
      stream.onEvent({ seq: 5, round: 5, events: ['первое'] });
      stream.onEvent({ seq: 6, round: 6, events: ['второе'] });
    });
    await act(async () => {
      read.resolve(encounter(4));
      write.resolve(encounter(5));
      await Promise.all([post, get]);
    });
    expect(room.seq).toBe(6);
    expect(room.meta?.state.round).toBe(6);
    expect(room.state.round).toBe(6);
    expect(room.log.map((row) => row.text)).toEqual(['первое', 'второе']);
  });

  it('records an acknowledged command once when POST wins the race against SSE and history', async () => {
    const history = deferred<EncounterEvent[]>();
    vi.mocked(encountersApi.getEvents).mockReturnValueOnce(history.promise);
    vi.spyOn(encountersApi, 'apply').mockResolvedValueOnce(encounter(5));
    await render();
    const op = { round: 5, log: [{ message: 'первое' }, { message: 'второе' }] };
    await act(async () => { await room.apply(op, room.seq); });
    expect(room.log.map((line) => line.text)).toEqual(['первое', 'второе']);
    await act(async () => {
      stream.onEvent({ ...op, seq: 5 });
      history.resolve([{ seq: 4, events: ['старое'] }, { ...op, seq: 5 }]);
    });
    expect(room.log.map((line) => line.text)).toEqual(['старое', 'первое', 'второе']);
  });

  it('never labels a newer event with the log from a previously confirmed command', async () => {
    vi.spyOn(encountersApi, 'apply').mockResolvedValueOnce({ ...encounter(5), committed_seq: 3, replayed: true });
    await render();
    await act(async () => { await room.apply({ round: 3, log: [{ message: 'старое решение' }] }, 2); });
    expect(room.seq).toBe(5);
    expect(room.log).toHaveLength(0);
    await act(async () => { stream.onEvent({ seq: 5, events: ['новый ход'] }); });
    expect(room.log.map(line => line.text)).toEqual(['новый ход']);
  });

  it('replays from the journal cursor after a lost response and reconnects without skipping a gap', async () => {
    vi.useFakeTimers();
    const disconnect = deferred<void>();
    vi.mocked(encountersApi.stream).mockImplementationOnce(async (_id, _seq, options) => {
      options.onOpen?.();
      await disconnect.promise;
      options.onEvent({ seq: 7, events: ['разрыв'], round: 99 });
    });
    const lost = new ApiRequestError('Сеть недоступна');
    vi.spyOn(encountersApi, 'apply').mockRejectedValueOnce(lost);
    await render();
    vi.mocked(encountersApi.get).mockResolvedValueOnce(encounter(6));
    await act(async () => { await expect(room.apply({ round: 5 }, 4)).rejects.toBe(lost); });
    expect(room.seq).toBe(6);
    expect(encountersApi.apply).toHaveBeenCalledTimes(1);
    await act(async () => disconnect.resolve());
    expect(room.streamError).toContain('Пропущено событие');
    expect(room.seq).toBe(6);
    await act(async () => { await vi.advanceTimersByTimeAsync(500); });
    expect(encountersApi.stream).toHaveBeenLastCalledWith('a', 4, expect.anything());
    await act(async () => {
      stream.onEvent({ seq: 5, events: ['первое'], round: 99 });
      stream.onEvent({ seq: 6, events: ['второе'], round: 99 });
      stream.onEvent({ seq: 7, events: ['третье'] });
    });
    expect(room.seq).toBe(7);
    expect(room.state.round).toBe(6);
    expect(room.streamError).toBeNull();
    expect(room.log.map((line) => line.text)).toEqual(['первое', 'второе', 'третье']);
  });

  it('isolates pending requests and queued commands when navigating to another encounter', async () => {
    const read = deferred<Encounter>(), write = deferred<Encounter>();
    vi.spyOn(encountersApi, 'apply').mockReturnValueOnce(write.promise);
    await render();
    const oldStream = stream;
    vi.mocked(encountersApi.get).mockReturnValueOnce(read.promise).mockResolvedValueOnce(encounter(1, 'b'));
    const get = room.reload();
    const post = room.apply({ round: 5 }, room.seq);
    const queued = room.apply({ round: 6 }, room.seq);
    await render('b');
    expect(oldStream.signal.aborted).toBe(true);
    await act(async () => {
      oldStream.onEvent({ seq: 5, events: ['старое'] });
      read.resolve(encounter(7));
      write.resolve(encounter(5));
      await Promise.all([get, post, expect(queued).rejects.toThrow('Бой изменился')]);
    });
    expect(encountersApi.apply).toHaveBeenCalledTimes(1);
    expect(room.meta).toEqual(encounter(1, 'b'));
    expect(room.log).toEqual([]);
  });
});

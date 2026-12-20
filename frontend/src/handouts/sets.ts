import { handoutsApi } from './api';
import type { HandoutRecord } from './model';

export interface HandoutSet {
  id: string;
  name: string;
  items: { id: string; copies: number }[];
}

function storageKey(userId: string) {
  if (!userId) throw new Error('Войдите в аккаунт, чтобы сохранять комплекты.');
  return `handouts.sets.v1.${userId}`;
}

function checkedSets(input: unknown): HandoutSet[] {
  const invalid = new Error('Не удалось прочитать комплекты. Сохранённые данные оставлены без изменений.');
  if (!Array.isArray(input)) throw invalid;
  const ids = new Set<string>();
  const names = new Set<string>();
  const validId = (id: unknown): id is string => typeof id === 'string' && /^[a-z0-9-]{1,64}$/i.test(id);
  return input.map(set => {
    if (!validId(set?.id) || ids.has(set.id) || typeof set.name !== 'string' || !set.name.trim()
      || set.name.length > 100 || !Array.isArray(set.items) || !set.items.length) throw invalid;
    ids.add(set.id);
    const name = set.name.trim();
    if (names.has(name.toLowerCase())) throw new Error('Комплект с таким названием уже есть.');
    names.add(name.toLowerCase());
    const seen = new Set<string>();
    const items = (set.items as HandoutSet['items']).map(item => {
      if (!validId(item?.id) || seen.has(item.id)) throw invalid;
      seen.add(item.id);
      if (!Number.isInteger(item.copies) || item.copies < 1 || item.copies > 50) throw new Error('Укажите от 1 до 50 копий каждой раздатки.');
      return { id: item.id, copies: item.copies };
    });
    return { id: set.id, name, items };
  });
}

export function readHandoutSets(userId: string): HandoutSet[] {
  try {
    return checkedSets(JSON.parse(localStorage.getItem(storageKey(userId)) ?? '[]'));
  } catch {
    throw new Error('Комплекты недоступны. Проверьте хранилище браузера. Выбор раздаток и печать по-прежнему работают.');
  }
}

// Keep only references. A fresh API lookup rechecks permissions and picks up edits.
export function writeHandoutSets(userId: string, previous: HandoutSet[], next: HandoutSet[]) {
  if (JSON.stringify(readHandoutSets(userId)) !== JSON.stringify(previous)) {
    throw new Error('Комплекты изменились в другой вкладке. Обновите страницу перед сохранением.');
  }
  const sets = checkedSets(next);
  try {
    localStorage.setItem(storageKey(userId), JSON.stringify(sets));
  } catch {
    throw new Error('Не удалось сохранить комплект. Проверьте свободное место и доступ к хранилищу браузера.');
  }
  return sets;
}

export async function loadHandoutSet(set: HandoutSet, userId: string, signal: AbortSignal) {
  const rows: HandoutRecord[] = [];
  const copies: Record<string, number> = {};
  for (let offset = 0; offset < set.items.length; offset += 4) {
    signal.throwIfAborted();
    const batch = set.items.slice(offset, offset + 4);
    const results = await Promise.all(batch.map(async ({ id }) => {
      try {
        const row = await handoutsApi.get(id);
        return row.id === id && (row.public || row.owner_id === userId) ? row : null;
      } catch (error) {
        const status = (error as { response?: { status?: number } })?.response?.status;
        if (status === 404 || status === 403) return null;
        throw new Error('Не удалось загрузить комплект. Проверьте соединение и попробуйте ещё раз.');
      }
    }));
    results.forEach((row, i) => {
      if (!row) return;
      rows.push(row);
      copies[row.id] = batch[i].copies;
    });
  }
  return { rows, copies, missing: set.items.length - rows.length };
}

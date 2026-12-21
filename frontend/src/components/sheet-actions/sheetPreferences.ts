import { createContext, useEffect, useState } from 'react';

// The keys also define the original order. Keep this independent of the global
// site settings and of the existing desktop/classic layout selector.
export const sheetBlockLabels = {
  columns: { stats: 'Показатели', controls: 'Действия и магия', gear: 'Снаряжение' },
  stats: { abilities: 'Характеристики', skills: 'Навыки', senses: 'Чувства', conditions: 'Состояния' },
  controls: { actions: 'Действия', spells: 'Заклинания' },
  gear: { inventory: 'Инвентарь и экипировка', features: 'Черты и способности' },
  tabs: { combat: 'Бой', stats: 'Статы', spells: 'Заклинания', inventory: 'Инвентарь', features: 'Способности' },
};

export type SheetBlockGroup = keyof typeof sheetBlockLabels;
export type SheetLayout = Record<SheetBlockGroup, string[]>;
type Preferences = { layout: SheetLayout; favorites: string[] };

export function sheetLayout(input: Partial<SheetLayout> = {}): SheetLayout {
  const result = {} as SheetLayout;
  for (const group of Object.keys(sheetBlockLabels) as SheetBlockGroup[]) {
    const keys = Object.keys(sheetBlockLabels[group]);
    const saved = input[group];
    // Unknown, duplicate or missing keys must never hide a section.
    const known = Array.isArray(saved) ? saved.filter(key => keys.includes(key)) : [];
    result[group] = [...new Set([...known, ...keys])];
  }
  return result;
}

function read(key: string) {
  const defaults = { key, layout: sheetLayout(), favorites: [] as string[], temporary: false };
  if (!key) return defaults;
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return defaults;
    const value = JSON.parse(raw);
    return {
      ...defaults,
      layout: sheetLayout(value?.layout ?? {}),
      favorites: Array.isArray(value?.favorites)
        ? [...new Set<string>(value.favorites.filter((entry: unknown) => typeof entry === 'string'))]
        : [],
    };
  } catch {
    return { ...defaults, temporary: true };
  }
}

export function useSheetPreferences(ownerId?: string, characterId?: string) {
  const key = ownerId && characterId
    ? 'boh.sheet.preferences.v1:' + encodeURIComponent(ownerId) + ':' + encodeURIComponent(characterId)
    : '';
  const [current, setCurrent] = useState(() => read(key));
  // React can reuse the same page when navigating between two sheets.
  if (current.key !== key) setCurrent(read(key));
  useEffect(() => {
    if (!key) return;
    const refresh = (event: StorageEvent) => {
      if (event.key === key || event.key === null) setCurrent(read(key));
    };
    window.addEventListener('storage', refresh);
    return () => window.removeEventListener('storage', refresh);
  }, [key]);

  if (!key || current.key !== key || !ownerId || !characterId) return null;
  const save = (patch: Partial<Preferences>) => {
    const next = { ...current, ...patch, temporary: false };
    try {
      localStorage.setItem(key, JSON.stringify({ layout: next.layout, favorites: next.favorites }));
    } catch {
      next.temporary = true;
    }
    setCurrent(next);
  };
  const restore = (value: unknown) => {
    const data = value as Preferences;
    if (!data?.layout || !Array.isArray(data.favorites) || data.favorites.some(id => typeof id !== 'string')) {
      throw new Error('В копии нет настроек листа.');
    }
    const next = {layout: sheetLayout(data.layout), favorites: [...new Set(data.favorites)]};
    // A restore must be durable. Do not silently downgrade it to memory-only.
    localStorage.setItem(key, JSON.stringify(next));
    setCurrent({...next, key, temporary: false});
    return next.layout;
  };
  return { ...current, save, ownerId, characterId, restore };
}

export const SheetPreferencesContext = createContext<ReturnType<typeof useSheetPreferences>>(null);

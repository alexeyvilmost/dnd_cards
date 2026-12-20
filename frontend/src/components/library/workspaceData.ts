import { LIBRARY_CATALOG, type LibrarySection } from './libraryCatalog';
import { buildLibrarySearchParams, parseLibrarySearchParams } from './libraryNavigation';

export type LibraryRef = { kind: LibrarySection; id: string };
export type Collection = { id: string; name: string; entries: LibraryRef[] };
export type SavedFilter = { id: string; name: string; kind: LibrarySection; query: string };
export type Workspace = { favorites: LibraryRef[]; collections: Collection[]; filters: SavedFilter[] };
export const workspaceKey = (userId: string) => `library.personal.v1.${userId}`;
export const refKey = (entry: LibraryRef) => `${entry.kind}:${entry.id}`;

// Keep only known library filters. Arbitrary URL parameters, selected records and tokens are never persisted.
export function filterQuery(kind: LibrarySection, params: URLSearchParams) {
  if (kind === 'monsters' || kind === 'handouts') {
    const keys = kind === 'monsters' ? ['q', 'tag', 'status'] : ['q', 'format', 'visibility', 'source', 'view'];
    const safe = new URLSearchParams();
    for (const key of keys) for (const value of params.getAll(key)) if (value) safe.append(key, value);
    return safe.toString();
  }
  const scoped = new URLSearchParams(params);
  scoped.set('type', kind);
  return buildLibrarySearchParams(parseLibrarySearchParams(scoped)).toString();
}

export function libraryFilterPath(filter: SavedFilter) {
  const { kind } = filter;
  const path = kind === 'monsters' ? '/monsters' : kind === 'handouts' ? '/handouts' : '/library';
  return { pathname: path, search: filterQuery(kind, new URLSearchParams(filter.query)) };
}

function parseWorkspace(raw: unknown): Workspace {
  const invalid = new Error('Не удалось прочитать личные подборки. Данные в браузере оставлены без изменений.');
  const validKind = (kind: unknown): kind is LibrarySection => LIBRARY_CATALOG.some(item => item.id === kind);
  const validID = (id: unknown) => typeof id === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_:.-]{0,255}$/.test(id);
  const named = (row: Collection | SavedFilter) => {
    if (!validID(row?.id) || typeof row.name !== 'string' || !row.name.trim() || row.name.length > 100) throw invalid;
    return { id: row.id, name: row.name.trim() };
  };
  const refs = (entries: LibraryRef[]) => {
    if (!Array.isArray(entries)) throw invalid;
    return entries.map(item => {
      if (!validKind(item?.kind) || !validID(item.id)) throw invalid;
      return { kind: item.kind, id: item.id };
    });
  };
  const data = raw as Workspace;
  if (!Array.isArray(data?.collections) || !Array.isArray(data.filters)) throw invalid;
  return {
    favorites: refs(data.favorites),
    collections: data.collections.map(item => ({ ...named(item), entries: refs(item.entries) })),
    filters: data.filters.map(item => {
      if (!validKind(item?.kind) || typeof item.query !== 'string') throw invalid;
      return { ...named(item), kind: item.kind, query: filterQuery(item.kind, new URLSearchParams(item.query)) };
    }),
  };
}

export function readWorkspace(userId: string): Workspace {
  if (!userId) throw new Error('Войдите в аккаунт для доступа к личным подборкам.');
  const raw = localStorage.getItem(workspaceKey(userId));
  return raw === null ? { favorites: [], collections: [], filters: [] } : parseWorkspace(JSON.parse(raw));
}

export function writeWorkspace(userId: string, previous: Workspace, data: Workspace) {
  if (JSON.stringify(readWorkspace(userId)) !== JSON.stringify(previous)) {
    throw new Error('Подборки изменились в другой вкладке. Обновите страницу.');
  }
  const next = parseWorkspace(data);
  localStorage.setItem(workspaceKey(userId), JSON.stringify(next));
  return next;
}

export function toggleRef(current: LibraryRef[], entry: LibraryRef) {
  const exists = current.some(item => refKey(item) === refKey(entry));
  return exists ? current.filter(item => refKey(item) !== refKey(entry)) : [...current, entry];
}

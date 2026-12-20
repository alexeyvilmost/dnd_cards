import { apiClient } from '../../api/client';
import { campaignsEnabled } from '../../campaigns/availability';
import { campaignsApi } from '../../campaigns/api';
import { hasLaboratorySession } from '../../solo-combat/laboratoryStorage';

export const librarySections = [
  { label: 'Предметы', path: '/library' },
  { label: 'Заклинания', path: '/library?type=spells' },
  { label: 'Действия', path: '/library?type=actions' },
  { label: 'Эффекты', path: '/library?type=effects' },
  { label: 'Черты', path: '/library?type=feats' },
  { label: 'Виды', path: '/library?type=races' },
  { label: 'Классы', path: '/library?type=classes' },
  { label: 'Предыстории', path: '/library?type=backgrounds' },
  { label: 'Монстры', path: '/monsters' },
  { label: 'Ресурсы', path: '/library?type=resources' },
  { label: 'Понятия', path: '/library?type=concepts' },
];

export interface Destination {
  name: string;
  section: string;
  path: string;
  kind: string;
  updated?: number;
}
interface Row { kind: string; id: string; name: string; updated_at?: string }
const catalog = new Map([
  ['card', ['cards', 'Предмет']], ['action', ['actions', 'Действие']], ['effect', ['effects', 'Эффект']],
  ['spell', ['spells', 'Заклинание']], ['feat', ['feats', 'Черта']], ['background', ['backgrounds', 'Предыстория']],
  ['race', ['races', 'Вид']], ['class', ['classes', 'Класс']], ['resource', ['resources', 'Ресурс']],
  ['variable', ['variables', 'Переменная']], ['concept', ['concepts', 'Понятие']], ['monster', ['monsters', 'Монстр']],
  ['passive', ['passives', 'Пассивная способность']],
]);

function destinations(rows: Row[]): Destination[] {
  return rows.flatMap(row => {
    const { kind, name } = row;
    if (!name || !row.id || row.id === '.' || row.id === '..') return [];
    const id = encodeURIComponent(row.id);
    const entry = catalog.get(kind);
    const result = (section: string, path: string) => [{ name, kind, section, path, updated: Date.parse(row.updated_at || '') || 0 }];
    if (entry) return result(entry[1], '/entity/' + entry[0] + '/' + id);
    switch (kind) {
      case 'character': return result('Персонаж', '/characters-v3/' + id);
      case 'encounter': return result('В бою', '/characters-v3/' + id);
      case 'battle': return result('Бой в забеге', '/roguelike/' + id + '?resume=combat');
      case 'camp': return result('Лагерь', '/roguelike/' + id);
      case 'campaign': return campaignsEnabled() ? result('Кампания', '/campaigns/' + id) : [];
      case 'handout': return result('Раздатка', '/handouts?show=' + id);
      default: return [];
    }
  });
}

export function shortcuts(signedIn: boolean): Destination[] {
  const links = [
    ['Библиотека', '/library'], ['Персонажи', '/characters-forge'], ['Забеги', '/roguelike'],
    ...(campaignsEnabled() ? [['Кампании', '/campaigns']] : []),
    ['Раздатки', '/handouts'], ['Трекер инициативы', '/initiative'], ['Тестовый бой', '/combat-lab'],
    ['Бумажные персонажи', '/characters-forge?tab=paper'], ['Экспорт', '/export'], ['Настройки', '/settings'],
    ...(signedIn ? [['Кузница персонажей', '/character-forge'], ['Мой профиль', '/account']] : [['Войти', '/login']]),
    ...librarySections.map(({label, path}) => [label, path]),
  ];
  return links.map(([name, path]) => ({ name, section: 'Раздел', path, kind: 'page' }));
}

export const fold = (s: string) => s.trim().toLowerCase().replaceAll('ё', 'е');
export const searchCatalog = async (query: string, signal: AbortSignal) =>
  destinations((await apiClient.post<{results: Row[]}>('/api/navigation/search', { query }, { signal })).data.results);

export async function myCampaigns() {
  if (!campaignsEnabled()) return [];
  return destinations((await campaignsApi.list()).map(row => ({ ...row, kind: 'campaign' })));
}

// A visit records only an ID in the signed-in user's history on this device.
// Never store a link, a share token, search terms or a copy of a private label.
const historyKey = (user: string) => 'boh.visits.v1:' + user;
function visits(user: string): string[] {
  try {
    const list: unknown = JSON.parse(localStorage.getItem(historyKey(user)) || '[]');
    return Array.isArray(list) ? list.filter(value => typeof value === 'string').slice(0, 12) : [];
  } catch { return []; }
}
export function recordVisit(user: string, pathname: string, search: string) {
  const match = /^\/(characters-v3|combat-lab|roguelike|campaigns)\/([\da-f-]{36})(?:\/combat)?\/?$/i.exec(pathname);
  if (!match) return;
  const run = match[1] === 'characters-v3' && new URLSearchParams(search).get('roguelike');
  const key = run && /^[\da-f-]{36}$/i.test(run) ? '/roguelike/' + run : '/' + match[1] + '/' + match[2];
  try { localStorage.setItem(historyKey(user), JSON.stringify([key, ...visits(user).filter(a => a !== key)].slice(0, 12))); }
  catch { /* Recent updates still come from the server. */ }
}

export async function recent(user: string, signal: AbortSignal) {
  const [personal, campaigns] = await Promise.allSettled([
    apiClient.get<{results: Row[]}>('/api/navigation/recent', { signal }),
    myCampaigns(),
  ]);
  const links = [
    ...(personal.status === 'fulfilled' ? destinations(personal.value.data.results) : []),
    ...(campaigns.status === 'fulfilled' ? campaigns.value : []),
  ].sort((a,b) => (b.updated || 0) - (a.updated || 0));
  const history = visits(user);
  const known = new Map(links.map(link => [link.path.split('?')[0], link]));
  const ordered: Destination[] = [];
  function include(link?: Destination) {
    if (link && !ordered.includes(link)) ordered.push(link);
  }
  for (const path of history) {
    if (path.startsWith('/combat-lab/')) {
      const id = path.slice('/combat-lab/'.length);
      const hero = known.get('/characters-v3/' + id);
      try {
        if (hero && hasLaboratorySession(id)) {
          include({ ...hero, path, section: 'Тестовый бой', kind: 'lab' });
        }
      } catch { /* Browser storage unavailable. */ }
    } else include(known.get(path));
  }
  const fights = links.filter(link => link.kind === 'battle' || link.kind === 'encounter');
  const all = [...new Set([...ordered, ...links])];
  // Reserve space for an active encounter and a campaign when available.
  const picks = new Set([all[0], all.find(link => fights.includes(link)), all.find(link => link.kind === 'campaign')].filter(Boolean));
  for (const link of all) if (picks.size < 4) picks.add(link);
  return all.filter(link => picks.has(link));
}

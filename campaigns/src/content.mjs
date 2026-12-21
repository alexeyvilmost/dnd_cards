import appearance from '../../frontend/src/campaigns/appearanceCatalog.json' with { type: 'json' };
const FOG_SIDE = appearance.fogSide;
function fogCell(x, y) {
  const index = fraction => Math.min(FOG_SIDE - 1, Math.floor(fraction * FOG_SIDE));
  return index(y) * FOG_SIDE + index(x);
}
export const ID = /^[a-zA-Z0-9_-]{1,80}$/;
export function problem(status, message) { return Object.assign(new Error(message), { status }); }
export function assert(ok, message = 'Некорректные данные', status = 400) { if (!ok) throw problem(status, message); }
export function name(value) {
  assert(typeof value === 'string' && value.trim().length > 0 && value.length <= 200, 'Название: от 1 до 200 символов');
  return value.trim();
}
function text(value, max = 10000) { assert(typeof value === 'string' && value.length <= max, 'Слишком длинный или некорректный текст'); return value; }
function ref(value) { assert(value == null || (typeof value === 'string' && ID.test(value)), 'Некорректная ссылка'); return value || null; }
function number(value, min, max) { assert(Number.isFinite(value) && value >= min && value <= max, 'Координата вне допустимого диапазона'); return value; }
export function icon(value) { assert(value == null || (typeof value === 'string' && Object.hasOwn(appearance.icons, value)), 'Неизвестная иконка'); return value ?? null; }
function color(value) { assert(value == null || (typeof value === 'string' && Object.hasOwn(appearance.colors, value)), 'Неизвестный цвет'); return value ?? 'sand'; }
function list(value, limit, parse) {
  assert(Array.isArray(value) && value.length <= limit, 'Слишком много записей или неверный список');
  const parsed = value.map(parse);
  assert(new Set(parsed.map(entry => entry?.id ?? entry)).size === parsed.length, 'Записи должны быть уникальны');
  return parsed;
}
function requiredID(id) { assert(typeof id === 'string' && ID.test(id), 'Нужен идентификатор'); return id; }
export function fogCells(value) {
  return list(value, FOG_SIDE ** 2, cell => {
    assert(Number.isInteger(cell) && cell >= 0 && cell < FOG_SIDE ** 2, 'Некорректный участок карты');
    return cell;
  });
}
function sessionContent(value) {
  const date = value.date ?? '';
  assert(date === '' || (typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(Date.parse(date)) &&
    new Date(date).toISOString().slice(0, 10) === date), 'Некорректная дата сессии');
  const phase = value.phase ?? 'planned';
  assert(['planned', 'live', 'done'].includes(phase), 'Неизвестный этап сессии');
  const links = list(value.links ?? [], 100, entry => {
    assert(['map', 'people', 'places', 'loot', 'treasury', 'material'].includes(entry?.role), 'Неизвестная категория материала');
    return { id: requiredID(entry.id), role: entry.role, shared: entry.shared === true };
  });
  return { date, phase, markdown: text(value.markdown ?? '', 100000), links,
    notes: text(value.notes ?? '', 100000), branches: text(value.branches ?? '', 100000),
    characters: list(value.characters ?? [], 100, requiredID),
    encounters: list(value.encounters ?? [], 50, requiredID), handout_set: ref(value.handout_set) };
}
export function content(kind, value = {}) {
  assert(value && typeof value === 'object' && !Array.isArray(value));
  if (kind === 'session') return sessionContent(value);
  if (kind === 'treasury') {
    const count = (value, min) => {
      assert(Number.isInteger(value) && value >= min && value <= 999999999, 'Укажите целое количество от ' + min + ' до 999999999');
      return value;
    };
    const coins = Object.fromEntries(['cp', 'sp', 'ep', 'gp', 'pp'].map(key => [key, count(value.coins?.[key] ?? 0, 0)]));
    const items = list(value.items ?? [], 100, entry => ({ id: requiredID(entry?.id), quantity: count(entry.quantity, 1) }));
    return { coins, items };
  }
  if (kind === 'page' || kind === 'template') return { markdown: text(value.markdown ?? '', 1_000_000) };
  if (kind === 'map') {
    assert(Array.isArray(value.pins ?? []) && (value.pins ?? []).length <= 500, 'На карте допускается до 500 пинов');
    const pins = (value.pins ?? []).map(pin => ({ id: ref(pin.id), x: number(pin.x, 0, 1), y: number(pin.y, 0, 1),
      name: name(pin.name), icon: icon(pin.icon), color: color(pin.color), text: text(pin.text ?? ''), target: ref(pin.target), hidden: !!pin.hidden }));
    assert(pins.every(pin => pin.id) && new Set(pins.map(pin => pin.id)).size === pins.length, 'Идентификаторы пинов должны быть уникальны');
    const fog = fogCells(value.fog ?? []);
    return fog.length ? { pins, fog } : { pins };
  }
  if (kind === 'board') {
    assert(Array.isArray(value.nodes ?? []) && (value.nodes ?? []).length <= 300, 'На доске допускается до 300 карточек');
    assert(Array.isArray(value.edges ?? []) && (value.edges ?? []).length <= 600, 'На доске допускается до 600 связей');
    const nodes = (value.nodes ?? []).map(node => ({ id: ref(node.id), kind: node.kind === 'pin' ? 'pin' : 'card', x: number(node.x, 0, 20000), y: number(node.y, 0, 20000),
      name: name(node.name), text: text(node.text ?? ''), target: ref(node.target), image: ref(node.image), hidden: !!node.hidden,
      icon: icon(node.icon), color: color(node.color) }));
    const ids = new Set(nodes.map(node => node.id));
    assert(!ids.has(null) && ids.size === nodes.length, 'Идентификаторы карточек должны быть уникальны');
    const edges = (value.edges ?? []).map(edge => {
      assert(ids.has(edge.from) && ids.has(edge.to) && edge.from !== edge.to, 'Связь должна соединять две карточки');
      return { id: ref(edge.id), from: edge.from, to: edge.to, arrow: edge.arrow !== false, label: text(edge.label ?? '', 200) };
    });
    return { nodes, edges };
  }
  return {};
}

// Fail closed: an unfinished secret extends to EOF. Public projection happens
// before JSON, markdown export, search results or embedded media authorization.
export function stripSecrets(markdown) {
  let depth = 0;
  return markdown.split('\n').filter(line => {
    if (/^\s*:::secret\b/i.test(line)) { depth++; return false; }
    if (depth && /^\s*:::\s*$/.test(line)) { depth--; return false; }
    return depth === 0;
  }).join('\n');
}

export function visibleFiles(rows) {
  const byID = new Map(rows.map(row => [row.id, row]));
  return rows.filter(row => {
    const visited = new Set();
    let current = row;
    while (current) {
      if (current.hidden || current.deleted || current.kind === 'template' || visited.has(current.id)) return false;
      visited.add(current.id);
      if (current.parent_id && !byID.has(current.parent_id)) return false;
      current = byID.get(current.parent_id);
    }
    return true;
  });
}

export function publicContent(file, allowed) {
  const result = structuredClone(file);
  const ok = id => !id || allowed.has(id);
  if (result.kind === 'session') {
    // Whitelist the player view. Private fields must never reach guest JSON,
    // even if the session is served via a whole-campaign link.
    const { date, phase, markdown, links } = result.content;
    result.content = { date, phase, markdown, links: links.filter(link => link.shared === true && allowed.has(link.id)) };
  }
  if (result.content.markdown != null) {
    result.content.markdown = stripSecrets(result.content.markdown)
      .replace(/(!?)\[([^\]\n]*)\]\(file:([\w-]+)\)/g, (whole, image, label, id) => allowed.has(id) ? whole : '[Недоступный файл]');
  }
  if (result.content.pins) {
    const fog = new Set(result.content.fog);
    result.content.pins = result.content.pins.filter(pin => !pin.hidden && ok(pin.target) && !fog.has(fogCell(pin.x, pin.y)))
      .map(pin => ({ ...pin, text: stripSecrets(pin.text) }));
  }
  if (result.content.nodes) {
    result.content.nodes = result.content.nodes.filter(node => !node.hidden && ok(node.target) && ok(node.image))
      .map(node => ({ ...node, text: stripSecrets(node.text) }));
    const nodeIDs = new Set(result.content.nodes.map(node => node.id));
    result.content.edges = result.content.edges.filter(edge => nodeIDs.has(edge.from) && nodeIDs.has(edge.to));
  }
  return result;
}

export function embeddedIDs(file) {
  return new Set([
    ...Array.from((file.content.markdown ?? '').matchAll(/!\[[^\]\n]*\]\(file:([\w-]+)\)/g), match => match[1]),
    ...(file.content.nodes ?? []).map(node => node.image).filter(Boolean),
  ]);
}

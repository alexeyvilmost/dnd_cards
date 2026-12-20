/**
 * Общий гуманизатор механики (фаза F, парадигма №2): mechanics → человеческий текст.
 * Работает от СОХРАНЁННОЙ mechanics (а не от состояния редактора), поэтому годится для
 * любого источника — конструктор, лист, disabled-превью, боевой лог, подсказка реакции.
 * Возвращает строку в разметке FormattedText ([fire]…[/fire], :action:, **bold**), чтобы
 * рендериться единообразно. Чистый модуль (без React).
 */
import { getDamageLabel } from '../utils/damageTypes';
import { conditionLabel } from './conditions';
import { formatFormulaDisplay, type FormulaContext } from './formula';
import { resolveByLevel, resourceLevel } from './resources';
import { resolveActionUsesRecovery } from './actionUses';

type Dict = Record<string, unknown>;

export interface MechanicsDescription {
  /** Основная строка эффекта (что делает), разметка FormattedText. */
  summary: string;
  /** Доп. строки: стоимость, длительность, использования, ограничения. */
  details: string[];
}

const diceRu = (s: string, ctx?: FormulaContext | null) => formatFormulaDisplay(s, ctx);

const ROLL_RU: Record<string, string> = {
  attack: 'атаку', saving_throw: 'спасбросок', ability_check: 'проверку',
  damage: 'урон', ac: 'КД', speed: 'скорость', initiative: 'инициативу',
  spell_dc: 'СЛ заклинаний', max_hp: 'макс. хиты',
  action: 'действие', bonus_action: 'бонусное действие', reaction: 'реакцию', concentration: 'концентрацию',
};
const ABILITY_RU: Record<string, string> = {
  str: 'СИЛ', dex: 'ЛВК', con: 'ТЕЛ', int: 'ИНТ', wis: 'МДР', cha: 'ХАР',
};
const PER_RU: Record<string, string> = {
  turn: 'ход', round: 'раунд', short_rest: 'короткий отдых', long_rest: 'длинный отдых', day: 'день',
};
const DUR_RU: Record<string, string> = {
  rounds: 'раунд(ов)', minutes: 'мин', hours: 'ч', instantaneous: 'мгновенно',
  until_long_rest: 'до длинного отдыха', while_active: 'пока активно',
  until_dispelled: 'до развеивания', permanent: 'постоянно', until_start_of_next_turn: 'до начала след. хода',
};
const RES_ICON = new Set(['action', 'bonus_action', 'reaction', 'spell_slot']);
const RES_RU: Record<string, string> = {
  focus: 'фокус', rage: 'ярость', superiority_die: 'кость превосходства', psi_warrior_energy_die: 'кость псионической энергии воина', psi_warrior_telekinetic_movement: 'телекинетическое перемещение',
  channel_divinity: 'божественный канал', luck_points: 'очко удачи', bardic_inspiration: 'вдохновение',
  second_wind: 'второе дыхание', action_surge: 'прилив действий', hp: 'хиты',
  self_uses: 'заряд способности', self_item: 'использование предмета',
  equipped_weapon_ammo: 'боеприпас оружия',
};
const WEAPON_PROPERTY_RU: Record<string, string> = {
  ammunition: 'боеприпасы', finesse: 'фехтовальное', heavy: 'тяжёлое', light: 'лёгкое',
  reach: 'досягаемость', thrown: 'метательное', two_handed: 'двуручное', versatile: 'универсальное',
};
const WEAPON_MASTERY_RU: Record<string, string> = {
  'c7d07a67-374c-49f6-b34b-40e85c26674e': 'Замедление',
  'c00b501c-2e9a-4f32-89e7-1c5ed898d7b2': 'Порез',
  '82ec5a23-18f9-4c68-9119-470c1ef120d9': 'Толчок',
  '2877d5fd-f912-4186-867d-53d353570ded': 'Отвлечение',
  '4cfe0660-ba1c-415b-b1ed-15e3c708a8e3': 'Ослабление',
  '1464fb09-59c1-4bc5-8143-92abae8657b1': 'Опрокидывание',
  '651f4b6a-74c1-4ecf-a787-d98580bc9495': 'Скольжение',
  '3ad18858-a1a9-44fc-a412-4748d8daaeaa': 'Рассечение',
};

const rollRu = (r: unknown) => ROLL_RU[String(r)] ?? String(r ?? 'бросок');
const abilityRu = (a: unknown) => ABILITY_RU[String(a)] ?? String(a ?? '').toUpperCase();

function damagePhrase(p: Dict, ctx?: FormulaContext | null): string {
  const val = p.dice ?? p.amount ?? p.formula;
  if (val == null || val === '') return '';
  const type = String(p.type ?? p.damage_type ?? '');
  if (type === 'triggering_attack') {
    return `${RES_RU[String(val)] ?? diceRu(String(val), ctx)} к урону исходной атаки`;
  }
  const label = getDamageLabel(type);
  const body = `${diceRu(String(val), ctx)}${label ? ` ${label.toLowerCase()}` : ''}`;
  return type ? `[${type}]${body}[/${type}]` : body;
}

function conditionValuePhrase(p: Dict): string {
  const label = conditionLabel(String(p.value ?? ''));
  return String(p.op) === 'remove' ? `снимает **${label}**` : `накладывает **${label}**`;
}

function modifierPhrase(p: Dict): string {
  const applies = (p.applies_to as Dict) ?? {};
  const roll = rollRu(applies.roll);
  const op = String(p.op ?? 'add');
  if (op === 'deny' && applies.interaction === 'opportunity_attack' && applies.trigger === 'self_movement') {
    return 'перемещение не провоцирует атаки';
  }
  const value = p.value_timing === 'on_apply'
    ? (RES_RU[String(p.value)] ?? diceRu(String(p.value ?? '')))
    : p.value ?? '';
  const projected = String(p.scope ?? 'self') === 'target';
  const rng = p.range === 'melee' ? ' (рукопашные)' : p.range === 'ranged' ? ' (дальнобойные)' : '';
  let core: string;
  if (op === 'advantage') core = `преимущество на ${roll}${rng}`;
  else if (op === 'disadvantage') core = `помеха на ${roll}${rng}`;
  else if (op === 'auto_fail') core = `автопровал: ${roll}`;
  else if (op === 'auto_crit') return `критическое попадание${projected ? ' по вам' : ''}${rng}`;
  else if (op === 'deny') return `запрет: ${roll}`;
  else if (op === 'set') core = `${roll} = ${p.value ?? ''}`;
  else if (op === 'multiply') core = `${roll} ×${p.value ?? ''}`;
  else core = `${value} к ${roll}`;
  const base = projected ? `атакующим по вам — ${core}` : core;
  const when = p.when as Dict[] | undefined;
  return when?.length ? `${base} (при условии)` : base;
}

export function payloadPhrase(p: Dict, ctx?: FormulaContext | null): string {
  switch (String(p.kind)) {
    case 'damage': return damagePhrase(p, ctx);
    case 'healing': { const v = p.amount ?? p.dice ?? p.formula; return v != null ? `лечение ${diceRu(String(v), ctx)}` : 'лечение'; }
    case 'temp_hp': return `временные хиты ${diceRu(String(p.amount ?? ''), ctx)}`;
    case 'condition': return conditionValuePhrase(p);
    case 'roll_die': return `бросок к${p.sides ?? '?'}: ${p.label ?? ''}`;
    case 'item_owned_actor': return 'предмет получает отдельный ход инициативы и одно действие атаки';
    case 'roll_influence': return p.operation === 'reroll_kept_d20'
      ? `после броска, до объявления исхода: перебросить одну используемую к20; новый результат обязателен${p.die_max != null ? ` (грань не выше ${p.die_max})` : ''}${p.die_min != null ? ` (грань не ниже ${p.die_min})` : ''}`
      : p.operation === 'reroll_roll' ? 'после броска, до объявления исхода: перебросить все используемые кости этого броска; новый результат обязателен'
      : 'неподдерживаемая операция влияния на бросок';
    case 'modifier': return modifierPhrase(p);
    case 'resistance': {
      const lvl = String(p.value ?? 'resistance');
      const w = lvl === 'immunity' ? 'иммунитет' : lvl === 'vulnerability' ? 'уязвимость' : 'сопротивление';
      return `${w} к «${p.damage_type ?? ''}»`;
    }
    case 'resource': return String(p.op) === 'restore' ? `восстанавливает ${p.id}` : `выдаёт ${p.amount ?? 1} ${p.id}`;
    case 'movement': return `${p.value ?? 'перемещение'} ${p.distance ?? ''} фт`.trim();
    case 'stabilize': return 'стабилизирует цель при 0 хитах';
    case 'weapon_enchantment': return 'зачаровывает выбранное оружие';
    case 'weapon_attack_buff': return 'усиливает атаки и урон выбранного оружия';
    case 'remote_manipulator': return `создаёт дистанционный манипулятор до ${p.max_distance_ft ?? '?'} фт`;
    case 'communication_link': return `приватное сообщение до ${p.range_ft ?? '?'} фт`;
    case 'world_interaction': return `взаимодействие с миром: ${p.operation ?? ''}`;
    case 'illusion': return `создаёт иллюзию: ${p.form ?? ''}`;
    case 'temporary_consumable': return `создаёт временный предмет ×${p.count ?? '?'}`;
    case 'world_entity': return `создаёт сущность мира: ${p.entity_type ?? ''}`;
    case 'environment_adaptation': return [Array.isArray(p.breathing)&&p.breathing.includes('water')?'Дыхание под водой':'',p.weightless?'Невесомость':'',p.can_pass_gaps?'Прохождение сквозь щели':'',p.cannot_attack?'Нельзя атаковать':'',p.cannot_cast?'Нельзя использовать заклинания':''].filter(Boolean).join('; ');
    case 'information_access': return `открывает доступ: ${p.capability ?? ''}`;
    case 'information_reveal': return `раскрывает сведения: ${p.reveal ?? ''}`;
    case 'world_zone': return `создаёт зону: ${p.zone_type ?? ''}`;
    case 'add_item': return `выдаёт предмет${p.qty && Number(p.qty) > 1 ? ` ×${p.qty}` : ''} в инвентарь`;
    case 'grant_action': {
      const vals = Array.isArray(p.values) ? (p.values as string[]) : (p.value != null ? [String(p.value)] : []);
      return `даёт действие: ${vals.join(', ')}`;
    }
    case 'boon': return `талон ${diceRu(String(p.die ?? ''), ctx)}`;
    case 'set_value': return `устанавливает ${p.target}=${p.formula ?? p.value}`;
    case 'reroll': return 'переброс';
    case 'transform': return 'превращение';
    case 'narrative': return String(p.description ?? p.text ?? '');
    default: return '';
  }
}

function payloadsPhrases(arr: unknown, ctx?: FormulaContext | null): string[] {
  if (!Array.isArray(arr)) return [];
  return (arr as Dict[]).map((p) => payloadPhrase(p, ctx)).filter(Boolean);
}

function interactionPhrase(eff: Dict, ctx?: FormulaContext | null): string {
  const resolution = String(eff.resolution ?? '');
  if (resolution === 'attack_roll') {
    const on = [...payloadsPhrases(eff.on_hit, ctx), ...payloadsPhrases(eff.on_crit, ctx)];
    return `атака (к20)${on.length ? ` → ${on.join(', ')}` : ''}`;
  }
  if (resolution === 'save') {
    const abil = abilityRu(eff.ability);
    const dc = eff.dc != null ? ` СЛ ${diceRu(String(eff.dc), ctx)}` : '';
    const on = payloadsPhrases(eff.on_fail, ctx);
    const half = Array.isArray(eff.on_success) && (eff.on_success as Dict[]).some((p) => p.on_success === 'half');
    return `спасбросок ${abil}${dc}${on.length ? ` → ${on.join(', ')}` : ''}${half ? ' (полурон при успехе)' : ''}`;
  }
  if (resolution === 'ability_check') {
    return `проверка ${String(eff.skill ?? abilityRu(eff.ability))}`;
  }
  // auto
  return payloadsPhrases(eff.result ?? eff.results, ctx).join(', ');
}

function costDetail(cost: Dict[]): string {
  if (!cost.length) return '';
  const parts = cost.map((c) => {
    const r = String(c.resource ?? '');
    if (r === 'spell_slot') return c.level != null ? `слот ${c.level} круга` : ':spell_slot:';
    if (RES_ICON.has(r)) return `:${r}:`;
    const amount = c.amount != null ? `${c.amount} ` : '';
    const label = r.startsWith('uses_')
      ? 'заряд способности'
      : r.startsWith('freeuse-')
        ? 'бесплатное применение заклинания'
        : RES_RU[r] ?? r;
    return `${amount}${label}`;
  });
  return `Стоит: ${parts.join(', ')}`;
}

function durationDetail(duration: Dict | undefined): string {
  if (!duration) return '';
  const t = String(duration.type ?? '');
  if (!t) return '';
  const label = DUR_RU[t] ?? t;
  const amount = duration.amount != null && (t === 'rounds' || t === 'minutes' || t === 'hours') ? `${duration.amount} ` : '';
  const conc = duration.concentration ? ', концентрация' : '';
  return `Длительность: ${amount}${label}${conc}`;
}

function usesDetail(uses: Dict | undefined, ctx?: FormulaContext | null): string {
  if (!uses) return '';
  const scaled = ctx ? resolveByLevel(uses.by_level, resourceLevel(uses, {
    level: ctx.selfLevel ?? 0, classLevels: ctx.classLevels,
  })) : null;
  const rawCount = scaled ?? uses.count;
  const count = rawCount != null ? diceRu(String(rawCount), ctx) : '';
  const recovery = resolveActionUsesRecovery({ uses });
  if (recovery.status === 'configured') {
    const short=recovery.recovery.short_rest,long=recovery.recovery.long_rest;
    return `Использования: ${count}; короткий отдых: ${short.mode==='fixed'?'+'+short.amount:'нет'}; долгий отдых: ${long.mode==='full'?'все':'+'+long.dice}`;
  }
  if (recovery.status === 'invalid') return `Использования: ${count}; восстановление не настроено`;
  const per = uses.per != null ? `/${PER_RU[String(uses.per)] ?? uses.per}` : '';
  return count || per ? `Использования: ${count}${per}` : '';
}

/** Сгенерировать человеческое описание механики (summary + details). */
export function describeMechanics(
  mechanics: Dict | null | undefined,
  formulaCtx?: FormulaContext | null,
): MechanicsDescription {
  if (!mechanics || typeof mechanics !== 'object') return { summary: '', details: [] };

  const activation = mechanics.activation as Dict | undefined;
  const effects = mechanics.effects as Dict[] | undefined;

  const summaryParts = Array.isArray(effects)
    ? effects.map((eff) => interactionPhrase(eff, formulaCtx)).filter(Boolean)
    : [];
  const summary = summaryParts.join('; ');

  const details: string[] = [];
  const cost = costDetail((activation?.cost as Dict[]) ?? []);
  if (cost) details.push(cost);
  const dur = durationDetail(mechanics.duration as Dict | undefined);
  if (dur) details.push(dur);
  const uses = usesDetail(mechanics.uses as Dict | undefined, formulaCtx);
  if (uses) details.push(uses);
  const armor = mechanics.armor_profile as Dict | undefined;
  if (armor) {
    const category = ({ light: 'лёгкий доспех', medium: 'средний доспех', heavy: 'тяжёлый доспех', shield: 'щит' } as Record<string, string>)[String(armor.category)] ?? String(armor.category ?? 'доспех');
    details.push(`Защита: ${category}, КД ${String(armor.ac_formula ?? '')}`);
    if (Number(armor.strength_requirement ?? 0) > 0) details.push(`Требование: СИЛ ${armor.strength_requirement}; иначе Скорость −10 фт`);
    if (armor.stealth_disadvantage === true) details.push('Помеха на проверки Скрытности');
    if (armor.training_required === true) details.push('Требуется владение этой категорией доспеха');
  }
  const weapon = mechanics.weapon_profile as Dict | undefined;
  if (weapon) {
    const category = String(weapon.proficiency_category ?? '') === 'martial' ? 'воинское' : 'простое';
    const damage = Array.isArray(weapon.damage_lines)
      ? (weapon.damage_lines as Dict[]).map((line) => damagePhrase(line, formulaCtx)).filter(Boolean).join(' + ')
      : '';
    details.push(`Оружие: ${category}${damage ? ` · урон ${damage}` : ''}`);
    const modes = Array.isArray(weapon.attack_modes) ? weapon.attack_modes as Dict[] : [];
    const ranges = modes.map((mode) => String(mode.kind) === 'ranged'
      ? `дальность ${mode.normal_ft ?? '?'} / ${mode.long_ft ?? '?'} фт`
      : `досягаемость ${mode.reach_ft ?? 5} фт`);
    if (ranges.length) details.push(`Режимы: ${ranges.join('; ')}`);
    const properties = Array.isArray(weapon.properties)
      ? (weapon.properties as unknown[]).map((value) => WEAPON_PROPERTY_RU[String(value)] ?? String(value))
      : [];
    if (properties.length) details.push(`Свойства: ${properties.join(', ')}`);
    const mastery = String(weapon.mastery_effect_id ?? '');
    if (mastery) details.push(`Мастерство: ${WEAPON_MASTERY_RU[mastery] ?? mastery}`);
  }

  return { summary, details };
}

/** Короткая одна строка (summary + details через « · ») — для подсказок/лога. */
export function describeMechanicsLine(
  mechanics: Dict | null | undefined,
  formulaCtx?: FormulaContext | null,
): string {
  const d = describeMechanics(mechanics, formulaCtx);
  return [d.summary, ...d.details].filter(Boolean).join(' · ');
}

// ─── Структурированная статистика превью (атака/спасбросок/урон/лечение) из механики ──

const ABILITY_FULL_RU: Record<string, string> = {
  str: 'Сила', dex: 'Ловкость', con: 'Телосложение', int: 'Интеллект', wis: 'Мудрость', cha: 'Харизма',
};
/** Полное русское название характеристики ('dex' → 'Ловкость'). */
export function abilityFullRu(a: string | null | undefined): string {
  return a ? (ABILITY_FULL_RU[a.toLowerCase()] ?? String(a)) : '';
}

export interface MechanicsStats {
  attack: boolean;
  save: boolean;
  /** Характеристика спасброска ('dex' и т.п.) — из механики, для показа «Ловкость». */
  saveAbility: string | null;
  saveRequirements?: Array<{ ability: string | null; dc: string | number | null }>;
  attackAbility?: string;
  attackBonusOverride?: number;
  damage: Array<{ value: string; type: string }>;
  /** Alternative save outcome, never added to the failed-save damage. */
  damageOnSaveSuccess?: Array<{ value: string; type: string }>;
  heal: string[];
}

/**
 * Извлечь статистику превью из СОХРАНЁННОЙ механики (executable-истина), а не из
 * легаси-флагов заклинания (attack_roll/saving_throw) — они бывают рассинхронены
 * (напр. Брызги кислоты: saving_throw=false, а в mechanics есть спасбросок ЛВК).
 */
export function parseMechanicsStats(mechanics: Dict | null | undefined): MechanicsStats {
  const out: MechanicsStats = { attack: false, save: false, saveAbility: null, damage: [], heal: [] };
  const effects = Array.isArray((mechanics as Dict | undefined)?.effects) ? ((mechanics as Dict).effects as Dict[]) : [];

  const readDmg = (arr: unknown, damage = out.damage, saveSuccess = false): void => {
    (Array.isArray(arr) ? (arr as Dict[]) : []).forEach((p) => {
      if (p?.kind === 'damage') {
        const v = p.dice ?? p.formula ?? p.amount;
        // dice:"weapon" — плейсхолдер, значение резолвится из оружия в руке (см. weaponAttackPreview).
        // Без контекста оружия показывать нечего, поэтому пропускаем (иначе рисуется литерал «weapon»).
        if (v != null && v !== '' && v !== 'weapon') {
          const value = saveSuccess && p.on_success === 'half' ? `floor((${v})/2)` : String(v);
          damage.push({ value, type: String(p.type ?? p.damage_type ?? 'damage') });
        }
      } else if (p?.kind === 'healing') {
        const v = p.amount ?? p.dice ?? p.formula;
        if (v != null && v !== '') out.heal.push(String(v));
      }
    });
  };

  for (const eff of effects) {
    const res = String(eff.resolution ?? '');
    if (res === 'attack_roll') {
      out.attack = true;
      if (out.attackAbility === undefined && typeof eff.ability === 'string') out.attackAbility = eff.ability;
      if (typeof eff.attack_bonus_override === 'number') out.attackBonusOverride = eff.attack_bonus_override;
      readDmg(eff.on_hit); readDmg(eff.on_crit);
    }
    else if (res === 'save') {
      out.save = true;
      if (!out.saveAbility && eff.ability) out.saveAbility = String(eff.ability);
      const requirement = {
        ability: typeof eff.ability === 'string' ? eff.ability : null,
        dc: typeof eff.dc === 'string' || typeof eff.dc === 'number' ? eff.dc : null,
      };
      if (!out.saveRequirements?.some(entry => entry.ability === requirement.ability && entry.dc === requirement.dc)) {
        (out.saveRequirements ??= []).push(requirement);
      }
      readDmg(eff.on_fail);
      const successDamage: MechanicsStats['damage'] = [];
      readDmg(eff.on_success, successDamage, true);
      if (successDamage.length) (out.damageOnSaveSuccess ??= []).push(...successDamage);
    }
    else readDmg(eff.result ?? eff.results);
  }
  return out;
}

import { useMemo, useState } from 'react';
import { proficiencyBonusForLevel } from '../../character/rules/foundation';
import { abilityFullRu, describeMechanics, payloadPhrase } from '../../engine/describeMechanics';
import { formatFormulaDisplay, type FormulaContext } from '../../engine/formula';
import { withScaling } from '../../engine/formulaScaling';
import { normalizeMechanicsForSchema, validateMechanics, type MechanicKind } from '../../engine/validateMechanics';
import { SKILLS, TARGETING_SHAPES, TRIGGER_EVENTS, TRIGGER_TIMINGS, TRIGGER_MODES, type RegistryItem } from '../../mechanics/registries';
import { FormattedText } from '../../utils/formattedText';
import './MechanicsTrace.css';

type Row = Record<string, unknown>;
const record = (v: unknown): v is Row => v !== null && typeof v === 'object' && !Array.isArray(v);
const label = (options: RegistryItem[], key: unknown) =>
  options.find(item => item.id === key)?.label ?? String(key ?? '');
const branches = {
  result: 'Результат', results: 'Результат', on_hit: 'Попадание', on_crit: 'При критическом попадании',
  on_miss: 'Промах', on_fail: 'Провал', on_success: 'Успех',
};

function stepLabel(step: Row, ctx: FormulaContext) {
  const dc = step.dc == null ? '' : ' · СЛ ' + formatFormulaDisplay(String(step.dc), ctx);
  const ability = abilityFullRu(String(step.ability ?? ''));
  switch (step.resolution) {
    case 'save': return 'Спасбросок · ' + ability + dc;
    case 'attack_roll': return 'Бросок атаки';
    case 'ability_check': return 'Проверка · ' + (label(SKILLS, step.skill) || ability) + dc;
    case 'on_acquire': return 'При получении';
    case 'auto': return 'Без броска';
    default: return String(step.resolution ?? 'Эффект');
  }
}

function outcome(p: Row, ctx: FormulaContext) {
  const base = p.amount ?? p.dice;
  let payload = p;
  if (base != null && ['damage', 'healing', 'temp_hp'].includes(String(p.kind))) {
    const formula = withScaling(String(base), p, {
      character: {level: ctx.selfLevel!},
      spell: {baseLevel: 0, castLevel: ctx.spellSlotAbove},
    });
    payload = {...p, amount: formula, dice: formula};
  }
  const text = payloadPhrase(payload, ctx) || String(p.kind || 'Операция');
  return p.on_success === 'half' ? 'Половина · ' + text : text;
}

function buildTrace(value: unknown, kind: MechanicKind, ctx: FormulaContext) {
  if (!record(value)) return {errors: ['Ожидается объект механики.']};
  const meta = {id: 'draft', kind, name: 'Черновик'};
  try {
    const {errors} = validateMechanics(value, meta);
    if (errors.length) return {errors};
    const card = normalizeMechanicsForSchema(value, meta);
    const activation = card.activation as Row;
    const trigger = record(activation.trigger) ? activation.trigger : {};
    const target = record(card.targeting) ? card.targeting : {};
    const details = describeMechanics(card, ctx).details;
    const mode = activation.mode === 'active' ? 'Активация' : activation.mode === 'passive' ? 'Постоянно' : label(TRIGGER_MODES, activation.mode);
    const start = [mode, label(TRIGGER_TIMINGS, trigger.timing), label(TRIGGER_EVENTS, trigger.event),
      label(TARGETING_SHAPES, target.shape), target.range_ft != null && String(target.range_ft) + ' фт'].filter(Boolean).join(' · ');
    const steps = (card.interactions as Row[]).map(step => {
      const outcomes = Object.entries(branches).flatMap(([key, name]) => {
        const values = step[key];
        if (!Array.isArray(values)) return [];
        return [{key, name, lines: values.filter(record).map(p => outcome(p, ctx))}];
      });
      return {title: stepLabel(step, ctx), outcomes, step};
    });
    return {start, details, steps};
  } catch {
    return {errors: ['Проверьте структуру механики и формулы в расширенном JSON.']};
  }
}

function Parameter({name, value, set, min, max}: {
  name: string; value: number; set: (value: number) => void; min: number; max: number;
}) {
  return <label>{name}
    <select value={value} onChange={event => set(Number(event.target.value))}>
      {Array.from({length: max - min + 1}, (_, index) => <option key={index} value={index + min}>{index + min}</option>)}
    </select>
  </label>;
}

export default function MechanicsTrace({value, invalid, kind}: {value: unknown; invalid: boolean; kind: MechanicKind}) {
  const [level, setLevel] = useState(1);
  const [mod, setMod] = useState(3);
  const [above, setAbove] = useState(0);
  const trace = useMemo(() => invalid || value == null ? null : buildTrace(value, kind, {
    selfLevel: level, profBonus: proficiencyBonusForLevel(level), spellcastingMod: mod, spellSlotAbove: above,
  }), [above, invalid, kind, level, mod, value]);
  if (!trace) return <p role="status">{invalid ? 'Исправьте ошибку в редакторе для обновления разбора.' : 'Добавьте механику в редакторе.'}</p>;
  if (trace.errors) return <div className="mechanics-trace" role="alert">
    <strong>Проверьте поля механики</strong>
    <ul>{trace.errors.slice(0, 6).map((text, i) => <li key={i}>{text}</li>)}</ul>
    {trace.errors.length > 6 && <p>Ещё ошибок — {trace.errors.length - 6}</p>}
  </div>;
  return <div className="mechanics-trace">
    <p>Пример расчёта без бросков и расхода ресурсов. В бою результат также зависит от цели и действующих эффектов.</p>
    <div className="mechanics-trace__params">
      <Parameter name="Уровень героя" value={level} set={setLevel} min={1} max={20} />
      <Parameter name="Модификатор заклинаний" value={mod} set={setMod} min={-5} max={10} />
      <Parameter name="Кругов сверх базового" value={above} set={setAbove} min={0} max={8} />
    </div>
    <div aria-live="polite">
      <strong>{trace.start}</strong>
      {trace.details.map((text, i) => <div key={i}><FormattedText text={text} /></div>)}
      {trace.steps.map(({title, outcomes, step}, index) => <section key={index}>
        <strong>{index + 1}. {title}</strong>
        <div className="mechanics-trace__outcomes">
          {outcomes.map(({key, name, lines}) => <div key={key}>
            <b>{name}</b>
            {lines.length ? lines.map((text, i) => <div key={i}><FormattedText text={text} /></div>) : <div>Нет эффектов</div>}
          </div>)}
        </div>
        <details><summary>Поля шага</summary><pre>{JSON.stringify(step, null, 2)}</pre></details>
      </section>)}
    </div>
  </div>;
}

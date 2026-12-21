import { useEffect, useRef, useState } from 'react';
import { ArrowRight, History, RotateCcw, X } from 'lucide-react';
import { apiClient } from '../api/client';
import { bustPrefix } from '../api/apiCache';
import type { TaggedEntityType } from '../api/entityTags';
import DialogShell from './DialogShell';
import { ReferenceImpact } from './EntityReferences';
import './CatalogVersions.css';

type Version = {
  version_id: string;
  revision: number;
  created_at: string;
  kind: 'baseline' | 'create' | 'edit' | 'migration' | 'restore';
  restored_revision?: number;
  changed_fields: string[];
  editor: 'self' | 'other' | 'system';
};
type Page = { versions: Version[]; head: string; has_more: boolean };
type Snapshot = Record<string, unknown>;
type Detail = { head: string; snapshot: Snapshot };
type Props = {
  type: TaggedEntityType;
  id: string;
  name: string;
  labels: Record<string, string>;
  onClose: () => void;
  onRestored: (revision: number) => Promise<void>;
};
const labels: Record<string, string> = {
  mechanics: 'Механика', action_type: 'Тип действия', resources: 'Ресурсы', is_narrative: 'Нарративное',
  is_technical: 'Техническое', script: 'Сценарий', distance: 'Дистанция', recharge_custom: 'Условия восстановления',
  related_cards: 'Предметы', related_actions: 'Действия', related_effects: 'Эффекты', repeatable: 'Повторяемость',
  effects: 'Эффекты предмета', battle_profile: 'Боевой профиль', damage: 'Урон', condition_description: 'Условия',
  level_progression: 'Развитие по уровням', equipment: 'Снаряжение', equipment_options: 'Варианты снаряжения',
  starting_equipment: 'Стартовое снаряжение', is_healing: 'Лечение', origin_feat: 'Черта происхождения',
  skill_proficiencies: 'Навыки', ability_scores: 'Характеристики', abilities: 'Характеристики',
  tool_proficiency: 'Инструменты', action_ids: 'Действия', effect_ids: 'Эффекты', ai: 'Поведение',
  ability_increase: 'Повышение характеристики', prerequisite: 'Требования', hit_die: 'Кость хитов',
  traits: 'Особенности', lineages: 'Подвиды', contents: 'Содержимое', sort_order: 'Порядок',
  primary_abilities: 'Основные характеристики', saving_throws: 'Спасброски', armor_training: 'Доспехи',
  recommended_abilities: 'Рекомендованные характеристики', skill_choices: 'Выбор навыков',
  weapon_proficiencies: 'Оружие', tool_proficiencies: 'Инструменты', multiclass_proficiencies: 'Мультикласс',
  is_subclass: 'Подкласс', parent_class_id: 'Основной класс', subclass_level: 'Уровень подкласса',
  is_subrace: 'Подвид', parent_race_id: 'Основной вид', subrace_level: 'Уровень подвида',
  alignment: 'Мировоззрение', darkvision: 'Тёмное зрение', extra_speeds: 'Дополнительные скорости',
  description_font_size: 'Размер текста описания', text_alignment: 'Выравнивание', text_font_size: 'Размер текста',
  show_detailed_description: 'Подробное описание', detailed_description_alignment: 'Выравнивание описания',
  detailed_description_font_size: 'Размер подробного описания', custom_rarity_color: 'Цвет редкости',
  is_extended: 'Расширенная карточка', price_currency: 'Валюта', price_abbreviated: 'Сокращение цены',
  container_mode: 'Режим контейнера',
};
const reasons = { baseline: 'До первой правки', create: 'Начало истории', edit: 'Редактирование', migration: 'Обновление каталога', restore: 'Восстановление' };
const date = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const description = (v: Version) => v.kind === 'restore' ? 'Из версии ' + v.restored_revision : reasons[v.kind];
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const failure = (error: unknown) => error instanceof Error ? error.message : 'Не удалось загрузить версии';
const format = (v: unknown) => v === undefined ? 'Отсутствует' : v === null ? 'Не задано' : v === '' ? 'Пустая строка' :
  typeof v === 'boolean' ? v ? 'Да' : 'Нет' : typeof v === 'string' ? v : JSON.stringify(v, null, 2);

type Delta = { path: string; left: unknown; right: unknown };
const branch = (value: unknown): value is Snapshot => value !== null && typeof value === 'object';
function deltas(left: unknown, right: unknown): Delta[] {
  const rows: Delta[] = [];
  function collect(a: unknown, b: unknown, path: string, depth: number) {
    if (rows.length > 60 || same(a, b)) return;
    if (depth < 8 && branch(a) && branch(b) && Array.isArray(a) === Array.isArray(b)) {
      for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
        const label = Array.isArray(a) ? '[' + key + ']' : (path ? '.' : '') + key;
        collect(Object.hasOwn(a,key) ? a[key] : undefined, Object.hasOwn(b,key) ? b[key] : undefined, path + label, depth + 1);
        if (rows.length > 60) break;
      }
    } else rows.push({ path, left: a, right: b });
  }
  collect(left, right, '', 0);
  return rows.length && rows.length <= 60 ? rows : [{path:'',left,right}];
}

// Show context around the smallest changed span, including nested rule data.
// React text nodes preserve user input literally, even if it contains markup.
function Change({ value, other, side }: {value: unknown; other: unknown; side: 'left' | 'right'}) {
  const text = format(value), peer = format(other);
  let first = 0, last = 0;
  while (first < text.length && first < peer.length && text[first] === peer[first]) first++;
  while (last < text.length - first && last < peer.length - first && text.at(-1 - last) === peer.at(-1 - last)) last++;
  const end = text.length - last;
  return <div className={'cv-value cv-value--' + side}>
    {text.slice(0, first)}<mark>{text.slice(first, end)}</mark>{text.slice(end)}
  </div>;
}

export default function CatalogVersions({ type, id, name, labels: fields, onClose, onRestored }: Props) {
  const path = '/api/catalog-versions/' + type + '/' + encodeURIComponent(id);
  const field = (key: string) => fields[key] || labels[key] || key.replaceAll('_', ' ');
  const [page, setPage] = useState<Page>();
  const [selected, setSelected] = useState('');
  const [base, setBase] = useState('');
  const [pair, setPair] = useState<{ left: Snapshot; right: Snapshot; key: string }>();
  const [loading, setLoading] = useState(true);
  const [retry, setRetry] = useState(0);
  const [error, setError] = useState('');
  const [allFields, setAllFields] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [saving, setSaving] = useState(false);
  const alive = useRef(false);
  const pending = useRef(false);
  const scroll = useRef<HTMLDivElement>(null);
  const current = page?.versions[0];
  const left = page?.versions.find(v => v.version_id === selected);
  const right = page?.versions.find(v => v.version_id === base);
  const key = selected + '/' + base;
  const comparison = pair?.key === key ? pair : null;
  const keys = comparison ? [...new Set([...Object.keys(comparison.left), ...Object.keys(comparison.right)])] : [];
  const differences = keys.filter(k => !same(comparison?.left[k], comparison?.right[k]));
  const isCurrent = page?.head === base;
  const cancel = () => { if (!pending.current) { if (confirm) setConfirm(false); else onClose(); } };
  const reload = () => { setConfirm(false); setError(''); setLoading(true); setPage(undefined); setPair(undefined); setRetry(v => v + 1); };
  useEffect(() => {
    let active = true;
    alive.current = true;
    void apiClient.get<Page>(path).then(({ data }) => {
      if (!active) return;
      setPage(data);
      setSelected((data.versions[1] || data.versions[0])?.version_id || '');
      setBase(data.head);
    }).catch(reason => { if (active) setError(failure(reason)); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; alive.current = false; };
  }, [path, retry]);
  const head = page?.head;
  useEffect(() => {
    if (!selected || !base || !head || head === '0') return;
    let active = true;
    setPair(undefined);
    setAllFields(selected === base);
    if (scroll.current) scroll.current.scrollTop = 0;
    const first = apiClient.get<Detail>(path + '/' + selected);
    const second = selected === base ? first : apiClient.get<Detail>(path + '/' + base);
    void Promise.all([first, second]).then(([a, b]) => {
      if (!active) return;
      if (a.data.head !== head || b.data.head !== head) throw Error('Запись изменилась. Обновите историю.');
      setPair({ left: a.data.snapshot, right: b.data.snapshot, key });
    }).catch(reason => { if (active) setError(failure(reason)); });
    return () => { active = false; };
  }, [path, selected, base, head, key]);

  const more = async () => {
    if (!page?.has_more || loading) return;
    setLoading(true);
    try {
      const { data } = await apiClient.get<Page>(path + '?before=' + page.versions.at(-1)!.revision);
      if (data.head !== page.head) throw Error('Запись изменилась. Обновите историю.');
      if (alive.current) setPage({ ...data, versions: [...page.versions, ...data.versions] });
    } catch (reason) { if (alive.current) setError(failure(reason)); }
    finally { if (alive.current) setLoading(false); }
  };
  const restore = async () => {
    if (!confirm || !isCurrent || pending.current || !comparison || !differences.length || !left || error) return;
    pending.current = true;
    setSaving(true);
    try {
      const { data } = await apiClient.post<{ revision: number }>(path + '/' + left.version_id + '/restore', { expected_head: head });
      bustPrefix('/api/');
      if (alive.current) await onRestored(data.revision);
    } catch (reason) {
      if (alive.current) { setError(failure(reason)); setConfirm(false); }
    } finally { pending.current = false; if (alive.current) setSaving(false); }
  };

  return <DialogShell wrap initialFocus="dialog" className="catalog-versions" label={'История версий «' + name + '»'} onCancel={cancel}>
    <header className="cv-header">
      <History size={22} aria-hidden />
      <h2>История версий <span>{name}</span></h2>
      <button type="button" className="cv-close" disabled={saving} aria-label="Закрыть историю" onClick={() => !saving && onClose()}><X size={20} /></button>
    </header>
    {error ? <div className="cv-state"><p role="alert">{error}</p><button type="button" onClick={reload}>Обновить историю</button></div>
      : !page ? <p className="cv-state" role="status">Загружаем историю…</p>
        : !current ? <p className="cv-state">Изменений пока нет. При первой правке сохраним исходную и новую версии.</p>
          : <div className="cv-layout">
            <nav aria-label="Сохранённые версии" className="cv-timeline">
              {page.versions.map(v => <button key={v.version_id} type="button" aria-pressed={selected === v.version_id} disabled={confirm}
                onClick={() => {setSelected(v.version_id);setBase(current.version_id);}}>
                <strong>Версия {v.revision}{v === current && <span> · текущая</span>}</strong>
                <time dateTime={v.created_at}>{date.format(new Date(v.created_at))}</time>
                <span>{description(v)}{v.editor === 'self' ? ' · вы' : v.editor === 'other' ? ' · другой редактор' : ''}</span>
                {!!v.changed_fields.length && <small>{v.changed_fields.slice(0, 3).map(field).join(' · ')}{v.changed_fields.length > 3 && ' …'}</small>}
              </button>)}
              {page.has_more && <button type="button" disabled={loading || confirm} onClick={more}>{loading ? 'Загрузка…' : 'Показать более ранние'}</button>}
            </nav>
            <section className="cv-detail" aria-label="Сравнение версий">
              {left && right && <div className="cv-toolbar">
                <strong>Версия {left.revision}</strong><ArrowRight aria-hidden size={16} />
                <select aria-label="Сравнить с версией" value={base} disabled={confirm} onChange={event => setBase(event.target.value)}>
                  {page.versions.map(v => <option key={v.version_id} value={v.version_id}>Версия {v.revision}{v === current && ' · текущая'}</option>)}
                </select>
                {left !== right && !confirm && <label><input type="checkbox" checked={allFields} onChange={e => setAllFields(e.target.checked)} /> Все поля</label>}
              </div>}
              <div className="cv-content" ref={scroll}>
                {confirm && left ? <>
                  <h3>Восстановить версию {left.revision}?</h3>
                  <p>Появится версия {current.revision + 1}. Все прежние версии сохранятся. Изображения, теги и автор останутся текущими. Изменение механики может сбросить отметку проверки.</p>
                  <p>Изменятся поля «{differences.map(field).join('», «')}».</p>
                  <ReferenceImpact type={type} id={id} />
                </> : !comparison || !left || !right ? <p role="status">Загружаем данные…</p> : <>
                  {!differences.length && left !== right && <p>Содержимое версий совпадает.</p>}
                  {(allFields ? keys : differences).map(k => <article key={k} className="cv-field">
                    <h3>{field(k)}</h3>
                    {same(comparison.left[k], comparison.right[k])
                      ? <div className="cv-value">{format(comparison.left[k])}</div>
                      : (allFields ? [{path:'',left:comparison.left[k],right:comparison.right[k]}] : deltas(comparison.left[k], comparison.right[k])).map((delta, index) =>
                        <div key={index} className="cv-delta">
                          {delta.path && <code>{delta.path}</code>}
                          <div className="cv-changes">
                            <div><small>Версия {left.revision}</small><Change side="left" value={delta.left} other={delta.right}/></div>
                            <div><small>Версия {right.revision}</small><Change side="right" value={delta.right} other={delta.left}/></div>
                          </div>
                        </div>)}
                  </article>)}
                </>}
              </div>
              <footer className="cv-actions">
                {confirm ? <><button type="button" disabled={saving} onClick={cancel}>Отмена</button>
                  <button className="cv-primary" type="button" disabled={saving} onClick={restore}>{saving ? 'Восстанавливаем…' : 'Подтвердить восстановление'}</button></>
                  : !isCurrent ? <button type="button" onClick={() => setBase(current.version_id)}>Сравнить с текущей</button>
                    : <><small>История текста, параметров и механик</small>
                      {left && left !== current && <button className="cv-primary" type="button" disabled={!comparison || !differences.length || loading}
                        onClick={() => { setConfirm(true); if (scroll.current) scroll.current.scrollTop = 0; }}><RotateCcw aria-hidden size={15}/><span>Восстановить версию {left.revision}</span></button>}</>}
              </footer>
            </section>
          </div>}
  </DialogShell>;
}

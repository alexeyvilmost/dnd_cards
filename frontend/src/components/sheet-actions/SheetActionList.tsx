import {useContext, useState} from 'react';
import {Pin, Check} from 'lucide-react';
import {useSiteSettings} from '../../settings';
import type {SheetAction} from '../../character/actionSheet';
import type {CharacterContext, RuntimeState} from '../../mvp/contracts';
import type {SheetCanonicalRuntime} from '../../character/sheetCanonicalWorld';
import {projectActionSurgeCost, projectQuickenedSpellCost} from '../../engine/actionSurge';
import {isSpellActionPrepared} from '../../rules-core/spellcastingAccess';
import {weaponAttackPreview} from '../../engine/weapon';
import {getSpellLevelLabel} from '../../types';
import SheetActionGroups, {sheetActionGroups} from '../SheetActionGroups';
import SheetActionLine from '../SheetActionLine';
import {sheetTriggerOnlyReason, sheetSpellActionsForPresentation, sheetActionDisplayName, actionDetail} from './actionModel';
import {SheetPreferencesContext} from './sheetPreferences';
import './sheetPreferences.css';

const favoriteKey = (action: SheetAction) => `${action.group}:${action.id}`;

export interface SheetActionListProps {
  actions: readonly SheetAction[];
  allActions: readonly SheetAction[];
  spellsOnly: boolean;
  actionsAsIcons: boolean;
  runtime: RuntimeState;
  ctx: CharacterContext;
  passives: Record<string, unknown>[];
  canonicalBuild: {runtime: SheetCanonicalRuntime | null; error: Error | null};
  disabledInfo: (action: SheetAction) => {disabled: boolean; reason?: string};
  spellcasting?: {saveDC?: number; attack?: number} | null;
  panelDisabledReason?: string;
  disableHoverPreviews?: boolean;
  onInspectAction?: (action: SheetAction, apply: () => void, disabledReason?: string) => void;
  runAction: (action: SheetAction) => void | Promise<void>;
}

/** Shared canonical row/icon presentation. Desktop sheet, mobile inspection and
 * encounter sheet surfaces all pass the same availability and command handlers. */
export default function SheetActionList({actions, allActions, spellsOnly, actionsAsIcons,
  runtime, ctx, passives, canonicalBuild, disabledInfo, spellcasting,
  panelDisabledReason, disableHoverPreviews, onInspectAction, runAction}: SheetActionListProps) {
  const spellIsPrepared = (action: SheetAction): boolean => {
    if (!action.spellRef) return true;
    const canonical = canonicalBuild.runtime;
    if (!canonical) return false;
    const access = canonical.world.actors[canonical.actorId]?.spellcastingAccess;
    if (!access) return false;
    const sourceActions = canonical.actionsFor?.(action) ?? [];
    return sourceActions.some((candidate) => isSpellActionPrepared(access, candidate.id));
  };

  const {hideUnavailableActions} = useSiteSettings();
  const availability = (action: SheetAction) => {
    if (action.spellRef && canonicalBuild.runtime && !canonicalBuild.error && !spellIsPrepared(action)) {
      return {disabled: true, reason: 'Заклинание не подготовлено'};
    }
    const reason = sheetTriggerOnlyReason(action.mechanics);
    return reason ? {disabled: true, reason} : disabledInfo(action);
  };
  const visible = (action: SheetAction) => !hideUnavailableActions || !availability(action).disabled;

  const actionBlockActions = actions.filter((action) => {
    const projectedMechanics = projectQuickenedSpellCost(
      projectActionSurgeCost(
        action.mechanics,
        runtime,
        action.spellRef ? 'spell' : 'nonspell',
      ),
      runtime,
      action.spellRef ? 'spell' : 'nonspell',
    );
    const activation = projectedMechanics.activation as Record<string, unknown> | undefined;
    // Reactions remain actor capabilities for canonical combat, but are never
    // manually activatable entries in the ordinary Action block.
    if (activation?.mode === 'reaction') return false;
    return (action.group !== 'spell' || spellIsPrepared(action)) && visible(action);
  });

  const preferences = useContext(SheetPreferencesContext);
  const editable = !spellsOnly && !onInspectAction ? preferences : null;
  const [editing, setEditing] = useState<{key: string; selected: string[]} | null>(null);
  const draft = editing && editing.key === editable?.key ? editing.selected : null;
  const favorites = editable?.favorites ?? [];
  const pinned = new Set(favorites);
  const pinnedActions = actionBlockActions.filter(action => pinned.has(favoriteKey(action)))
    .sort((a, b) => favorites.indexOf(favoriteKey(a)) - favorites.indexOf(favoriteKey(b)));
  const allGroups = sheetActionGroups(actionBlockActions.filter(action => !pinned.has(favoriteKey(action))));
  const toggle = (id: string) => {
    if (!draft || !editable) return;
    setEditing({ key: editable.key, selected: draft.includes(id) ? draft.filter(item => item !== id) : [...draft, id] });
  };
  // Режим «только заклинания»: группировка по кругам (тот же SheetActionLine и то же
  // поведение по клику/наведению, что и в блоке «Действия»).
  const spellLevelGroups: { key: string; label: string; items: SheetAction[] }[] = (() => {
    const m = new Map<number, SheetAction[]>();
    for (const a of sheetSpellActionsForPresentation(allActions).filter(visible)) {
      const lvl = a.spellRef?.level ?? a.level ?? 0;
      if (!m.has(lvl)) m.set(lvl, []);
      m.get(lvl)!.push(a);
    }
    return [...m.entries()].sort((x, y) => x[0] - y[0]).map(([lvl, items]) => ({ key: `lvl-${lvl}`, label: getSpellLevelLabel(lvl), items }));
  })();
  const groups = spellsOnly ? spellLevelGroups : allGroups;

  const renderAction = (action: SheetAction) => {
    // Loading/build failures are not preparation failures. Preserve
    // their real reason in the hover card until canonical access is
    // available; only then can an actor-owned grant be called
    // unprepared.
    const { disabled, reason } = availability(action);
    const weaponPreview = weaponAttackPreview(action.mechanics, ctx, runtime.equipment, runtime, passives) ?? undefined;
    return (
      <div key={favoriteKey(action)} data-action-id={action.id} className={draft ? 'sheet-pin-choice' : undefined}
        style={actionsAsIcons ? { display: 'contents' } : undefined}>
        <SheetActionLine
          name={sheetActionDisplayName(action)}
          imageUrl={action.imageUrl}
          sourceLabel={action.sourceLabel ?? (action.group === 'basic' ? 'Базовое действие' : undefined)}
          description={action.group === 'basic' ? action.description ?? action.name : undefined}
          detail={actionDetail(action)}
          level={action.level}
          variant={actionsAsIcons ? 'icon' : 'row'}
          actionRef={action.actionRef}
          itemRef={action.itemRef}
          runtime={runtime}
          effectRef={action.effectRef}
          spellRef={action.spellRef}
          hideSpellAvailability
          spellcasting={spellcasting
            ? { saveDC: spellcasting.saveDC, attack: spellcasting.attack }
            : undefined}
          weaponAttackPreview={weaponPreview}
          disabled={disabled}
          disabledTitle={reason ?? 'Недостаточно ресурсов'}
          inlineDisabledReason={!panelDisabledReason}
          disableHover={disableHoverPreviews}
          selected={draft?.includes(favoriteKey(action))}
          inspectMode={!!onInspectAction || !!draft}
          onActivate={() => draft ? toggle(favoriteKey(action)) : onInspectAction
            ? onInspectAction(action, () => { void runAction(action); }, disabled ? (reason ?? 'Недостаточно ресурсов') : undefined)
            : runAction(action)}
        />
      </div>
    );
  };

  return <>
    {editable && (actionBlockActions.length > 0 || favorites.length > 0 || draft) && (
      <div className="sheet-pin-controls">
        {draft ? <>
          <p role="status">Нажмите на действия в порядке закрепления. Повторное нажатие снимает закрепление.
            {' '}Выбрано {draft.length}.</p>
          <button type="button" disabled={!draft.length} onClick={() => setEditing({ key: editable.key, selected: [] })}>
            Снять все
          </button>
          <button type="button" onClick={() => setEditing(null)}>Отмена</button>
          <button type="button" className="sheet-pin-save" onClick={() => { editable.save({ favorites: draft }); setEditing(null); }}>
            <Check size={14} /> Сохранить
          </button>
        </> : <button type="button" onClick={() => setEditing({ key: editable.key, selected: favorites })}>
          <Pin size={14} /> {favorites.length ? 'Изменить избранное' : 'Закрепить действия'}
        </button>}
      </div>
    )}
    {pinnedActions.length > 0 && <div className="sheet-pin-shelf">
      <SheetActionGroups groups={[{ key: 'favorite', label: 'Избранное', items: pinnedActions }]}
        icons={actionsAsIcons} bySpellLevel renderAction={renderAction} />
    </div>}
    <SheetActionGroups groups={groups} icons={actionsAsIcons} bySpellLevel={spellsOnly} renderAction={renderAction} />
  </>;
}

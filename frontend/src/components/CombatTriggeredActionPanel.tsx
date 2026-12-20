import type {SoloCombatState} from '../solo-combat/types';
import SheetActionLine from './SheetActionLine';
import {useSiteSettings} from '../settings';

/** Trigger choices use canonical action/spell icons and their shared previews. */
export default function CombatTriggeredActionPanel({state, busy, onChoose}: {
  state: SoloCombatState; busy: boolean; onChoose: (actionId: string | null) => void;
}) {
  const pending = state.pendingTriggeredAction;
  const {entityDisplay} = useSiteSettings();
  if (!pending) return null;
  const actor = state.world.actors[pending.sourceActorId];
  const entry = pending.event === 'reach_entry'
    || (pending.event === 'opportunity_attack' && Boolean(state.pendingReachEntry));
  const title = pending.event === 'commanded_attack' ? 'Совершить атаку по команде союзника?' : pending.event === 'enemy_melee_miss' ? 'Противник промахнулся — совершить Ответный удар?' : entry ? 'Выполнить Превентивный удар?'
    : pending.event === 'opportunity_attack' ? 'Совершить провоцированную атаку?'
      : pending.event === 'sneak_attack_hit' ? 'Применить Хитрый удар и отказаться от 1к6 урона?'
        : 'Применить дополнительную способность?';
  return <div className="combat-reaction-backdrop"><section role="dialog" aria-modal="true" aria-label={`${actor.name}: ${title}`}>
    <p>{actor.name}</p>
    <h2>{title}</h2>
    {pending.sneakAttackTradeoff && <p>
      Из броска урона исключается: {pending.sneakAttackTradeoff.dieResults.join(' + ')}
      {pending.sneakAttackTradeoff.dieResults.length > 1 ? ' (критическое удвоение)' : ''}.
      {' '}Фактический урон уменьшится на {pending.sneakAttackTradeoff.effectiveDamage}.
    </p>}
    <div className="combat-reaction-actions combat-triggered-action-icons cs-action-tiles">
      {pending.optionActionIds.map(actionId => {
        const action = state.catalogActions.find(row => row.id === actionId);
        if (!action) return null;
        const presentation = state.actionPresentation?.[actionId];
        const card = [...(actor.character.equippedCards ?? []), ...(actor.character.knownCards ?? [])]
          .find(row => action.sourceEntityIds.includes(row.id));
        const unarmed = actionId.includes(':melee-reaction:unarmed')
          ? Object.values(state.actionPresentation ?? {}).find(row => row.actionRef?.card_number === 'action_basic_unarmed')
          : undefined;
        const name = action.name.replace(/ — провоцированная атака/gu, '').replace(/ — Превентивный удар$/u, '');
        const variant = action.kind === 'spell' ? entityDisplay.spells : entityDisplay.actions;
        return <div key={actionId} className="combat-reaction-option"><SheetActionLine name={name}
          variant={variant} touchPreview="confirm" hideSpellAvailability
          imageUrl={presentation?.imageUrl ?? card?.image_url ?? unarmed?.imageUrl}
          description={presentation?.description ?? card?.description ?? unarmed?.description}
          sourceLabel={actor.name}
          actionRef={presentation?.actionRef ?? unarmed?.actionRef}
          spellRef={presentation?.spellRef}
          level={action.kind === 'spell' ? action.spell.level : undefined}
          disabled={busy} disabledTitle={busy ? 'Сохраняем решение' : undefined} onActivate={() => onChoose(actionId)} />
          {variant === 'icon' && <span className="combat-reaction-label" aria-hidden="true">{name}</span>}
        </div>;
      })}
    </div>
    <button type="button" disabled={busy} onClick={() => onChoose(null)}>Пропустить</button>
  </section></div>;
}

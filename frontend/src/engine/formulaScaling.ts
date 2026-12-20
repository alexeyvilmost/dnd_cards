import type {ExecuteContext} from '../mvp/contracts';

type Levels = {
  character: Pick<ExecuteContext['character'], 'level'>;
  spell?: Pick<NonNullable<ExecuteContext['spell']>, 'baseLevel' | 'castLevel'>;
};

/** Формула до броска, общая для исполнения, проверки и разбора в редакторе. */
export function withScaling(base: string, payload: Record<string, unknown>, ctx: Levels): string {
  const scaling = payload.scaling as Record<string, unknown> | undefined;
  const dice = scaling?.dice;
  if (!scaling || typeof dice !== 'string' || !dice) return base;
  const per = String(scaling.per ?? '');
  let steps = 0;
  if (per === 'spell_slot_above') {
    const baseLevel = ctx.spell?.baseLevel ?? 0;
    const castLevel = ctx.spell?.castLevel ?? baseLevel;
    steps = Math.max(0, castLevel - baseLevel);
  } else if (per === 'character_level' || per === 'cantrip') {
    const lvl = ctx.character.level;
    steps = (lvl >= 5 ? 1 : 0) + (lvl >= 11 ? 1 : 0) + (lvl >= 17 ? 1 : 0);
  }
  if (steps <= 0) return base;
  return base + ` + ${dice}`.repeat(steps);
}

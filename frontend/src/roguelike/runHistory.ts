import {withoutLegacyRunSuffix} from '../character/familiarLabels';
import type {CharacterTemplate} from '../character/templatesApi';
import type {ForgeCharacter} from '../character/types';
import type {JourneyAura, RoguelikeRun, UrvinDefinition} from './api';
import {isRunEligible} from './eligibility';
import {runCharacters} from './navigation';

export function auraAllowsParty(aura: JourneyAura | undefined, size: number): boolean {
  if (!aura) return false;
  const max = (aura.mechanics.journey as {max_party_size?: number} | undefined)?.max_party_size;
  return !max || max <= 0 || size <= max;
}

export function runClock(run: RoguelikeRun): string {
  const seconds = run.game_clock_remainder_seconds ?? 0;
  const parts: string[] = [];
  if (run.game_clock_hours) parts.push(`${run.game_clock_hours} ч`);
  if (seconds >= 60) parts.push(`${Math.floor(seconds / 60)} мин`);
  if (seconds % 60) parts.push(`${seconds % 60} с`);
  return parts.join(' ') || '0 ч';
}

type PartySelection = {
  selected: string[];
  presets: CharacterTemplate[];
  names: Record<string, string>;
  mode: 'classic' | 'urvin';
  aura: string;
};

/** Rebuild the picker from source references only. The run's levelled sheets,
 * inventory, reward state and checkpoint are never inputs to a new run. */
export function repeatSelection(
  run: RoguelikeRun, characters: ForgeCharacter[], templates: CharacterTemplate[] | undefined,
  definition: UrvinDefinition | undefined,
): PartySelection | {reason: string} {
  const members = runCharacters(run);
  const refs = run.party?.members ?? [{character_id: run.character_id, source_character_id: run.source_character_id}];
  if (run.status === 'active' || !refs.length || refs.length > 6 || members.length !== refs.length ||
    refs[0].character_id !== run.character_id || new Set(refs.map(ref => ref.character_id)).size !== refs.length) {
    return {reason: 'Не удалось определить исходный состав группы.'};
  }
  const selected: string[] = [];
  const presets: CharacterTemplate[] = [];
  const names: Record<string, string> = {};
  for (const ref of refs) {
    const member = members.find(row => row.id === ref.character_id);
    if (!member || !ref.source_character_id) return {reason: 'Участник без исходного листа.'};
    const name = withoutLegacyRunSuffix(member.name);
    // A personal copy may also have source_template_id. Only direct presets
    // have a source ID equal to their run character ID.
    if (ref.source_character_id === ref.character_id) {
      if (!templates) return {reason: 'Загружаем пресеты…'};
      const preset = templates.find(row => row.id === member.source_template_id && row.preset_key);
      if (!preset || presets.some(row => row.id === preset.id)) {
        return {reason: `Не удалось подобрать исходный пресет для «${name}».`};
      }
      presets.push(preset);
      names[preset.id] = name;
    } else {
      const source = characters.find(row => row.id === ref.source_character_id);
      if (!source || !isRunEligible(source) || selected.includes(source.id)) {
        return {reason: `Исходный лист «${name}» недоступен или больше не подходит для забега.`};
      }
      selected.push(source.id);
    }
  }
  const mode = run.mode ?? 'classic';
  const aura = mode === 'urvin' && definition?.auras.find(row =>
    row.id === run.journey?.aura?.id && auraAllowsParty(row, members.length));
  return {selected, presets, names, mode, aura: aura ? aura.id : ''};
}

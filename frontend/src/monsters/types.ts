import type { EntityReferences } from '../api/entityReferences';
import type { EntitySupportCertification } from '../content/supportStatus';
import type {Card} from '../types';

export type MonsterAbility = 'str' | 'dex' | 'con' | 'int' | 'wis' | 'cha';

export interface Monster extends EntityReferences {
  id: string;
  author?: string;
  slug: string;
  name: string;
  name_en?: string | null;
  description: string;
  size: string;
  creature_type: string;
  alignment: string;
  challenge_rating: string;
  armor_class: number;
  max_hp: number;
  speed: number;
  initiative_bonus: number;
  proficiency_bonus: number;
  abilities: Record<MonsterAbility, number>;
  action_ids: string[];
  effect_ids: string[];
  ai: {
    strategy?: 'melee_chase' | 'tactical';
    preferred_range_ft?: number;
    reach_ft?: number;
    pack_tactics?: boolean;
    damage_immunities?: string[];
    damage_vulnerabilities?: string[];
    condition_immunities?: string[];
    save_proficiencies?: MonsterAbility[];
    skill_proficiencies?: string[];
    skill_expertise?: string[];
    darkvision_ft?: number;
    creature_tags?: string[];
    blindsight_ft?: number;
    movement_speeds?: Partial<Record<'walk' | 'climb' | 'fly' | 'swim' | 'burrow', number>>;
    movement_traits?: Array<{
      id: string;
      name: string;
      mechanics: Record<string, unknown>;
    }>;
    knock_prone?: boolean;
    undead_fortitude?: boolean;
    bloodied_frenzy?: boolean;
    health_phases?: Array<{
      id: string;
      name: string;
      threshold: number;
      modifier: { roll: 'attack' | 'damage' | 'saving_throw' | 'speed'; value: number };
    }>;
    parry_ac?: number;
    held_weapon_card?: Card;
    held_weapon_cards?: Card[];
    action_weapon_ids?: Record<string, string>;
    grasping_parts?: string[];
    free_grapple_drag?: boolean;
    [key: string]: unknown;
  };
  token_url: string;
  source: string;
  support?: EntitySupportCertification | null;
  created_at: string;
  updated_at: string;
}
export type MonsterInput = Omit<
  Monster,
  'id' | 'support' | 'created_at' | 'updated_at'
>;

export interface MonstersResponse {
  monsters: Monster[];
  total: number;
  page: number;
  limit: number;
}

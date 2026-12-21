// @vitest-environment jsdom

import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SheetAtomicRetryEnvelope } from '../character/sheetAtomicRetry';
import type { ForgeCharacter } from '../character/types';
import CharacterSheet from './CharacterSheet';
import {SheetPreferencesContext, sheetLayout} from '../components/sheet-actions/sheetPreferences';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('../settings', () => ({
  useSiteSettings: () => ({ entityDisplay: { effects: 'cards', actions: 'cards' } }),
}));

vi.mock('../contexts/ChoiceDialogContext', () => ({useChoiceDialog: () => ({request: vi.fn()})}));

vi.mock('../contexts/DiceDialogContext', () => ({
  useDiceDialog: () => ({ request: vi.fn() }),
}));

vi.mock('../components/SheetActionsPanel', () => ({
  default: (props: {
    character: ForgeCharacter;
    spellsOnly?: boolean;
    pendingAtomicRetry?: SheetAtomicRetryEnvelope | null;
    onPendingAtomicRetryChange?: (retry: SheetAtomicRetryEnvelope | null) => void;
    showAtomicRetryControl?: boolean;
    disabledReason?: string;
  }) => {
    const panel = props.spellsOnly ? 'spells' : 'actions';
    return (
      <button
        type="button"
        data-testid={`${panel}-atomic-panel`}
        data-command-id={props.pendingAtomicRetry?.prepared.request.command_id ?? ''}
        data-show-retry-control={String(props.showAtomicRetryControl !== false)}
        data-disabled-reason={props.disabledReason ?? ''}
        disabled={Boolean(props.pendingAtomicRetry)}
        onClick={() => props.onPendingAtomicRetryChange?.({
          characterId: props.character.id,
          kind: 'ordinary_spell',
          prepared: {
            request: { command_id: 'atomic-command' },
          },
        } as SheetAtomicRetryEnvelope)}
      >
        {panel}
      </button>
    );
  },
}));

vi.mock('../components/CharacterSheetFirstColumn', () => ({
  CHARACTER_SENSE_LABELS: {},
  default: () => null,
}));
vi.mock('../components/SheetRestButtons', () => ({ default: () => null }));
vi.mock('../components/SheetConditionsPanel', () => ({ default: () => null }));
vi.mock('../components/SheetEquipmentPanel', () => ({ default: ({ readOnly }: { readOnly: boolean }) =>
  <div data-testid="equipment-panel" data-read-only={String(readOnly)} /> }));
vi.mock('../components/forge/ForgeSpellIconGrid', () => ({ default: () => <div data-testid="spell-preview-grid" /> }));
vi.mock('../components/SheetInPlayController', () => ({ default: () => null }));
vi.mock('../components/SheetHpDialog', () => ({ default: () => null }));
vi.mock('../components/EffectiveSenseValue', () => ({ default: () => null }));
vi.mock('../components/forge/ForgeAbilityDisplay', () => ({ default: () => null }));
vi.mock('../components/ValueBreakdownPanel', () => ({ default: () => null }));
vi.mock('../components/ValueBreakdownTip', () => ({
  default: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock('../components/CollapsibleSection', () => ({
  default: ({ children }: { children: React.ReactNode }) => <section>{children}</section>,
}));

const abilities = { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 };
const character = {
  id: 'hero',
  name: 'Hero',
  level: 1,
  current_hp: 10,
  inventory_items: [],
  revision: 1,
} as unknown as ForgeCharacter;

const baseProps = {
  character,
  assembled: {
    actions: [],
    spells: [{ id: 'spell', name: 'Spell' }],
    feats: [],
    effects: [],
  },
  ruleState: {
    abilities,
    abilityMods: abilities,
    proficiencyBonus: 2,
    proficiencies: { savingThrows: [], skills: [], languages: [] },
    expertise: { skills: [] },
    savingThrowBonuses: {},
    skillBonuses: {},
    maxHP: 10,
    armorClass: 10,
    initiativeBonus: 0,
    speed: 30,
    speeds: {},
    passivePerception: 10,
    spellcasting: null,
  },
  effectiveSenses: [],
  draft: { level: 1 },
  sheetCtx: null,
  runtimeState: null,
  passives: [],
  equipCards: new Map(),
  acBreakdown: null,
  maxHpBreakdown: null,
  initBreakdown: null,
  speedBreakdown: null,
  spellsByLevel: [],
  lineageName: null,
  inPlayChoices: [],
  onUpdated: vi.fn(),
  onEvents: vi.fn(),
  onPersistedEvents: vi.fn(),
  readOnly: false,
} as unknown as Omit<React.ComponentProps<typeof CharacterSheet>,
  'pendingAtomicRetry' | 'onPendingAtomicRetryChange'>;

function Harness() {
  const [pendingAtomicRetry, setPendingAtomicRetry] = useState<SheetAtomicRetryEnvelope | null>(null);
  return (
    <CharacterSheet
      {...baseProps}
      pendingAtomicRetry={pendingAtomicRetry}
      onPendingAtomicRetryChange={setPendingAtomicRetry}
    />
  );
}

describe('CharacterSheet atomic retry ownership', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    document.body.replaceChildren();
  });

  it('moves live action panels without losing the pending retry or sharing layout with a guest', async () => {
    const render = (custom: boolean) => {
      const layout = sheetLayout(custom ? {columns: ['gear','controls','stats'], controls: ['spells','actions']} : {});
      return act(async () => root.render(<SheetPreferencesContext.Provider value={{
        layout, favorites: [], key: 'owner', ownerId: 'owner', characterId: 'hero', temporary: false, save: vi.fn(), restore: vi.fn(),
      }}><Harness /></SheetPreferencesContext.Provider>));
    };
    await render(false);
    const action = container.querySelector<HTMLButtonElement>('[data-testid="actions-atomic-panel"]')!;
    const spell = container.querySelector<HTMLButtonElement>('[data-testid="spells-atomic-panel"]')!;
    await act(async () => action.click());
    await render(true);
    expect(container.querySelector('.csheet-col:first-child [data-testid="equipment-panel"]')).not.toBeNull();
    expect(container.querySelector('.csheet-col--ctrl button')).toBe(spell);
    expect(action.isConnected && action.disabled && spell.disabled).toBe(true);
    expect(action.dataset.commandId).toBe('atomic-command');
    expect(spell.dataset.commandId).toBe('atomic-command');
    await act(async () => root.render(<SheetPreferencesContext.Provider value={{
      layout: sheetLayout({columns: ['gear','controls','stats']}), favorites: [], key: 'owner', ownerId: 'owner', characterId: 'hero', temporary: false, save: vi.fn(), restore: vi.fn(),
    }}><CharacterSheet {...baseProps} readOnly pendingAtomicRetry={null} onPendingAtomicRetryChange={vi.fn()} />
    </SheetPreferencesContext.Provider>));
    expect(container.querySelector('.csheet-col:first-child [data-testid="equipment-panel"]')).toBeNull();
  });

  it('shares one exact retry envelope across Action and Spells siblings', async () => {
    await act(async () => root.render(<Harness />));
    const actions = container.querySelector<HTMLButtonElement>('[data-testid="actions-atomic-panel"]')!;
    const spells = container.querySelector<HTMLButtonElement>('[data-testid="spells-atomic-panel"]')!;

    expect(actions.disabled).toBe(false);
    expect(spells.disabled).toBe(false);
    expect(actions.dataset.showRetryControl).toBe('true');
    expect(spells.dataset.showRetryControl).toBe('false');

    await act(async () => spells.click());

    expect(actions.disabled).toBe(true);
    expect(spells.disabled).toBe(true);
    expect(actions.dataset.commandId).toBe('atomic-command');
    expect(spells.dataset.commandId).toBe('atomic-command');
  });

  it('keeps visual equipment and spell previews while removing executable panels in read-only mode', async () => {
    await act(async () => root.render(<CharacterSheet {...baseProps} readOnly
      pendingAtomicRetry={null} onPendingAtomicRetryChange={vi.fn()} />));
    expect(container.querySelector('[data-testid="actions-atomic-panel"]')).toBeNull();
    expect(container.querySelector('[data-testid="spells-atomic-panel"]')).toBeNull();
    expect(container.querySelector('[data-testid="spell-preview-grid"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="equipment-panel"]')?.getAttribute('data-read-only')).toBe('true');
  });

  it('forwards the dedicated-combat lock to both Action and Spells panels', async () => {
    await act(async () => root.render(
      <CharacterSheet
        {...baseProps}
        pendingAtomicRetry={null}
        onPendingAtomicRetryChange={vi.fn()}
        sheetActionDisabledReason="Use the dedicated combat surface"
      />,
    ));
    const actions = container.querySelector<HTMLButtonElement>('[data-testid="actions-atomic-panel"]')!;
    const spells = container.querySelector<HTMLButtonElement>('[data-testid="spells-atomic-panel"]')!;

    expect(actions.dataset.disabledReason).toBe('Use the dedicated combat surface');
    expect(spells.dataset.disabledReason).toBe('Use the dedicated combat surface');
  });
});

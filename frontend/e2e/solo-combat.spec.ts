import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { installForgeApiFixture } from './forge-api-fixture';
import { acceptCombatOpening } from './combat-presentation-driver';

type JsonRecord = Record<string, unknown>;

const compiled = JSON.parse(readFileSync(new URL(
  '../src/pages/rulesLabFixture.generated.json', import.meta.url,
), 'utf8')) as { roots: { magicInitiateFighter: { draft: JsonRecord; actor: JsonRecord } } };

const CHARACTER_ID = '11111111-1111-4111-8111-111111111111';
const ALLY_ID = '22222222-2222-4222-8222-222222222222';
const MONSTER_ID = 'c1000000-0000-4000-8000-000000000001';
const MONSTER_ACTION_ID = 'b1000000-0000-4000-8000-000000000001';

function character(): JsonRecord {
  const root = compiled.roots.magicInitiateFighter;
  const draft = root.draft;
  const actor = root.actor as JsonRecord;
  const stats = actor.character as JsonRecord;
  const runtime = actor.runtime as JsonRecord;
  const hp = runtime.hp as JsonRecord;
  return {
    id: CHARACTER_ID, name: 'Лучник-дварф',
    system_id: draft.systemId, ruleset_version: draft.rulesetVersion,
    character_type: draft.characterType, character_schema_version: draft.characterSchemaVersion,
    race_id: draft.raceId, lineage_id: draft.lineageId, class_id: draft.classId,
    background_id: draft.backgroundId, level: draft.level, feat_ids: draft.featIds,
    spell_ids: draft.spellIds, action_ids: draft.actionIds, effect_ids: draft.effectIds,
    resource_ids: draft.resourceIds, resolved_choices: draft.resolvedChoices,
    abilities: stats.abilityScores, skill_proficiencies: stats.skillProficiencies,
    skill_expertise: stats.skillExpertise, saving_throw_proficiencies: stats.saveProficiencies,
    max_hp: hp.max, current_hp: hp.current, speed: stats.characterSpeed,
    proficiency_bonus: stats.profBonus, armor_class: actor.ac,
    equipment: runtime.equipment, inventory_items: runtime.inventory,
    resources: runtime.resources, max_resources: runtime.maxResources,
    active_effects: runtime.activeEffects, turn_state: {}, runtime_revision: 0,
    initiative_bonus: 7, currency: { gold: 0, silver: 0, copper: 0 },
  };
}

function allyCharacter(): JsonRecord {
  return {
    ...character(),
    id: ALLY_ID,
    name: 'Бард-помощник',
    initiative_bonus: 20,
    turn_state: {},
    runtime_revision: 0,
  };
}

const monsterAction = {
  id: MONSTER_ACTION_ID, name: 'Скимитар', description: 'Рукопашная атака.',
  rarity: 'common', card_number: 'MONSTER-ACTION-GOBLIN-SCIMITAR', resource: 'action',
  action_type: 'base_action', type: 'monster', created_at: '', updated_at: '',
  mechanics: {
    interaction: { intent: 'harmful' },
    activation: { mode: 'active', cost: [{ resource: 'action', amount: 1 }] },
    targeting: { domain: 'actor', actor_targets: true, shape: 'single', min_targets: 1, max_targets: 1, range_ft: 5, requires_line_of_sight: true, allowed_relations: ['enemy'] },
    effects: [{ resolution: 'attack_roll', ability: 'dex', attack_kind: 'weapon_melee', vs: 'ac', on_hit: [{ kind: 'damage', dice: '1d6', ability: 'dex', type: 'slashing' }] }],
  },
};

const monster = {
  id: MONSTER_ID, slug: 'goblin-warrior', name: 'Гоблин-воин', description: '',
  size: 'small', creature_type: 'fey', alignment: '', challenge_rating: '1/4',
  armor_class: 15, max_hp: 10, speed: 30, initiative_bonus: 2, proficiency_bonus: 2,
  abilities: { str: 8, dex: 15, con: 10, int: 10, wis: 8, cha: 8 },
  action_ids: [MONSTER_ACTION_ID], effect_ids: [], ai: { strategy: 'melee_chase' },
  token_url: '', source: 'SRD 5.2.1', support: { status: 'verified_partial' },
  created_at: '', updated_at: '',
};

async function dismissMobileSuggestion(page: Page): Promise<void> {
  if ((page.viewportSize()?.width ?? 0) > 1024) return;
  await page.evaluate(() => localStorage.setItem('boh:mobile-suggestion-dismissed', '1'));
  const suggestion = page.getByRole('complementary', { name: 'Предложение мобильной версии' });
  if (await suggestion.isVisible()) {
    await suggestion.getByRole('button', { name: 'Не сейчас', exact: true }).click();
  }
}

async function expectPopoverInsideViewport(page: Page): Promise<void> {
  const popover = page.locator('.forge-effect-popover');
  await expect(popover).toBeVisible();
  const box = await popover.boundingBox();
  const viewport = page.viewportSize();
  expect(box).not.toBeNull();
  expect(viewport).not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.y).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(viewport!.width);
  expect(box!.y + box!.height).toBeLessThanOrEqual(viewport!.height);
}

test.describe('touch combat controls', () => {
  test.use({hasTouch:true});

  test('keeps the battlefield between the controls and explains an unavailable spell on tap', async ({page}) => {
    const api = await installForgeApiFixture(page);
    const hero = structuredClone(character());
    const resources = hero.resources as Record<string,number>;
    for (const id of Object.keys(resources)) if (id.startsWith('freeuse-')) resources[id] = 0;
    api.seedCharacter(hero);
    api.seedMonster(monster);
    api.seedCatalogRow('actions', monsterAction);
    await page.addInitScript(() => {
      localStorage.setItem('boh:mobile-suggestion-dismissed','1');
      localStorage.setItem('site-settings',JSON.stringify({hideUnavailableActions:false}));
    });
    await page.setViewportSize({width:390,height:844});
    await page.goto(`/characters-v3/${CHARACTER_ID}`);
    await page.getByTestId('open-solo-combat').tap();
    const setup = page.getByRole('dialog',{name:'Боевая сцена для Лучник-дварф'});
    await setup.locator('.lucide-plus').tap();
    await page.evaluate(() => { Math.random = () => 0.5; });
    await setup.getByRole('button',{name:'Начать бой'}).tap();
    await acceptCombatOpening(page);
    await expect(page.getByRole('button',{name:'Завершить ход'})).toBeEnabled({timeout:30000});

    for (const [width,height] of [[320,568],[740,360],[390,844]]) {
      await page.setViewportSize({width,height});
      await expect.poll(() => page.evaluate(() => {
        const bounds = (selector:string) => document.querySelector(selector)!.getBoundingClientRect();
        const board = bounds('.tactical-map-viewport');
        return board.top >= bounds('.combat-topbar').bottom && board.height > 100 &&
          board.bottom <= bounds('.combat-hotbar__resource-dock').top &&
          bounds('.combat-hotbar').bottom <= innerHeight+1 && bounds('.combat-end-turn').right <= innerWidth;
      })).toBe(true);
    }

    const map = page.getByTestId('tactical-map');
    const zoom = await map.getAttribute('data-zoom');
    await page.getByLabel('Приблизить карту').tap();
    await expect(map).not.toHaveAttribute('data-zoom',zoom!);
    await page.getByLabel('Отдалить карту').tap();
    await expect(map).toHaveAttribute('data-zoom',zoom!);
    await page.getByLabel('Вернуться к персонажу').tap();
    await page.getByLabel('Порядок инициативы').getByRole('button',{name:/Гоблин/}).tap();
    const inspector = page.getByRole('complementary',{name:/Информация: Гоблин/});
    await expect(inspector).toContainText('Скимитар');
    await inspector.getByRole('button',{name:'Закрыть информацию'}).tap();

    const spell = page.locator('.combat-hotbar').getByRole('button',{name:/Волна грома/});
    await expect(spell).toBeDisabled();
    await spell.scrollIntoViewIfNeeded();
    const box = await spell.boundingBox();
    await page.touchscreen.tap(box!.x + box!.width / 2, box!.y + box!.height / 2);
    const preview = page.getByRole('dialog',{name:'Волна грома'});
    await expect(preview.getByRole('status')).toContainText('Нет бесплатного применения');
    await expect(preview.getByRole('button',{name:'Применить'})).toHaveCount(0);
    await preview.getByRole('button',{name:'Закрыть'}).tap();
    await expect(preview).toHaveCount(0);
    await page.locator('.combat-hotbar').getByRole('button',{name:/Огненный снаряд/}).tap();
    await expect(map).toHaveClass(/is-targeting/);
    await page.getByRole('button',{name:'Отменить выбор действия'}).tap();
    await expect(map).not.toHaveClass(/is-targeting/);
    await expect(page.locator('.combat-error')).toHaveCount(0);
  });
});

test('combat setup invites an owned ally and keeps shared action cards inside the viewport', async ({ page }) => {
  const api = await installForgeApiFixture(page);
  api.seedCharacter(character());
  api.seedCharacter(allyCharacter());
  api.seedCatalogRow('actions', monsterAction);
  api.seedMonster(monster);

  // Icons are the product default; explicitly select rows first so this test
  // continues to exercise viewport fitting in both supported representations.
  await page.addInitScript(() => {
    if (sessionStorage.getItem('e2e:initial-action-rows')) return;
    sessionStorage.setItem('e2e:initial-action-rows', '1');
    const current = JSON.parse(localStorage.getItem('site-settings') || '{}');
    localStorage.setItem('site-settings', JSON.stringify({
      ...current,
      entityDisplay: { ...(current.entityDisplay ?? {}), actions: 'row', effects: 'row' },
    }));
  });

  await page.goto(`/characters-v3/${CHARACTER_ID}`);
  await dismissMobileSuggestion(page);
  const bottomSheetAction = page.locator('[data-action-id] .sheet-item-row:visible').last();
  await bottomSheetAction.scrollIntoViewIfNeeded();
  await bottomSheetAction.hover();
  await expectPopoverInsideViewport(page);

  await page.evaluate(() => {
    const current = JSON.parse(localStorage.getItem('site-settings') || '{}');
    localStorage.setItem('site-settings', JSON.stringify({
      ...current,
      entityDisplay: { ...(current.entityDisplay ?? {}), actions: 'icon', effects: 'icon' },
    }));
  });
  await page.reload();
  await dismissMobileSuggestion(page);
  const bottomSheetTile = page.locator('.cs-action-tile:visible').last();
  await expect(bottomSheetTile).toBeVisible();
  await bottomSheetTile.scrollIntoViewIfNeeded();
  await bottomSheetTile.hover();
  await page.waitForTimeout(300);
  await expectPopoverInsideViewport(page);

  if ((page.viewportSize()?.width ?? 0) > 820) {
    const bottomAbilityTile = page.getByRole('button', {name:'Волна грома',exact:true}).first();
    await expect(bottomAbilityTile).toBeVisible();
    await bottomAbilityTile.scrollIntoViewIfNeeded();
    await bottomAbilityTile.hover();
    await page.waitForTimeout(300);
    await expectPopoverInsideViewport(page);
  }

  await page.getByTestId('open-solo-combat').click();
  const setup = page.getByRole('dialog', { name: 'Боевая сцена для Лучник-дварф' });
  await setup.getByRole('button', { name: 'Пригласить союзника Бард-помощник' }).click();
  const monsterRow = setup.locator('article').filter({
    has: page.getByRole('heading', { name: 'Гоблин-воин', exact: true }),
  });
  await monsterRow.locator('button').last().click();
  await page.evaluate(() => { Math.random = () => 0.5; });
  await setup.getByRole('button', { name: 'Начать бой' }).click();
  await acceptCombatOpening(page);

  await expect(page).toHaveURL(new RegExp(`/characters-v3/${CHARACTER_ID}/combat`));
  await expect(page.getByLabel('Порядок инициативы').getByLabel(/Бард-помощник/)).toBeVisible();
  const hotbar = page.getByLabel('Панель действий');
  await expect(hotbar.getByLabel('Бард-помощник',{exact:true})).toBeVisible();
  const summary = hotbar.locator('.combat-hotbar__character-summary');
  const utility = hotbar.getByRole('group', { name: 'Управление полем' });
  const actions = hotbar.getByLabel('Действия персонажа');
  const [summaryBox, utilityBox, actionsBox] = await Promise.all([
    summary.boundingBox(), utility.boundingBox(), actions.boundingBox(),
  ]);
  expect(summaryBox).not.toBeNull();
  expect(utilityBox).not.toBeNull();
  expect(actionsBox).not.toBeNull();
  // The current compact hotbar puts field tools above the action dock. Its
  // usable regions must remain visible and must not cover each other.
  const regions = [summaryBox!, utilityBox!, actionsBox!];
  for (const box of regions) {
    expect(box.x).toBeGreaterThanOrEqual(-1);
    expect(box.y).toBeGreaterThanOrEqual(-1);
    expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width + 1);
    expect(box.y + box.height).toBeLessThanOrEqual(page.viewportSize()!.height + 1);
  }
  for (let left = 0; left < regions.length; left += 1) {
    for (const right of regions.slice(left + 1)) {
      const box = regions[left];
      const overlapX = Math.min(box.x + box.width, right.x + right.width) - Math.max(box.x, right.x);
      const overlapY = Math.min(box.y + box.height, right.y + right.height) - Math.max(box.y, right.y);
      expect(overlapX <= 1 || overlapY <= 1, 'Hotbar controls overlap').toBe(true);
    }
  }

  const actionLayout = await actions.evaluate((node) => {
    const style = getComputedStyle(node);
    const tiles = [...node.querySelectorAll<HTMLElement>('.combat-sheet-action')];
    return {
      flow: style.gridAutoFlow,
      wrap: style.flexWrap,
      rows: style.gridTemplateRows.split(' ').filter(Boolean).length,
      rowTops: [...new Set(tiles.map((tile) => Math.round(tile.getBoundingClientRect().top)))],
      scrollable: node.scrollWidth > node.clientWidth,
    };
  });
  expect(actionLayout.rowTops.length).toBeGreaterThan(0);
  expect(actionLayout.rowTops.length).toBeLessThanOrEqual(2);
  if (actionLayout.scrollable) expect(actionLayout.rowTops).toHaveLength(2);

  const combatAction = actions.locator('.cs-action-tile').last();
  await combatAction.scrollIntoViewIfNeeded();
  await combatAction.hover();
  await expectPopoverInsideViewport(page);
});

test('real character sheet: selects a monster and executes Thunderwave on the tactical board', async ({ page }) => {
  const api = await installForgeApiFixture(page);
  api.seedCharacter(character());
  api.seedCatalogRow('actions', monsterAction);
  api.seedMonster(monster);

  await page.goto(`/characters-v3/${CHARACTER_ID}`);
  await dismissMobileSuggestion(page);
  if ((page.viewportSize()?.width ?? 0) > 820) {
    await expect(page.getByRole('button', { name: /Классический|Новый макет/ })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /Бумага|Светлая.*тема/ })).toHaveCount(0);
    await expect(page.locator('.cs-initiative-skill')).toContainText('Инициатива');
  }
  const open = page.getByTestId('open-solo-combat');
  await expect(open).toBeVisible({ timeout: 30_000 });
  await open.click();

  const setup = page.getByRole('dialog', { name: 'Боевая сцена для Лучник-дварф' });
  await expect(setup).toContainText('Гоблин-воин');
  await setup.locator('.lucide-plus').click();
  await setup.getByRole('button', { name: 'Начать бой' }).click();
  await acceptCombatOpening(page);

  await expect(page).toHaveURL(new RegExp(`/characters-v3/${CHARACTER_ID}/combat`));
  await expect(page.getByTestId('tactical-map')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByLabel('Панель действий').getByLabel('Лучник-дварф',{exact:true})).toBeVisible();
  await expect(page.getByLabel('Порядок инициативы').getByLabel(/Гоблин-воин/)).toBeVisible();
  await expect(page.getByRole('button', { name: /Огненный снаряд/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /Малая иллюзия/ })).toBeVisible();

  // Initiative is randomized. Let an opening monster turn finish before testing
  // map gestures and inspection against a stable board.
  const endTurn = page.getByRole('button', { name: 'Завершить ход' });
  await expect(endTurn).toBeEnabled({ timeout: 30_000 });

  const map = page.getByTestId('tactical-map');
  const firstCellBox = await map.locator('.tactical-cell').first().boundingBox();
  expect(firstCellBox).not.toBeNull();
  expect(Math.abs(firstCellBox!.width - firstCellBox!.height)).toBeLessThan(0.5);
  const viewport = page.getByTestId('tactical-map-viewport');
  const initialZoom = Number(await map.getAttribute('data-zoom'));
  await viewport.hover();
  await page.mouse.wheel(0, 120);
  await expect(map).toHaveAttribute(
    'data-zoom',
    String(Math.max(0.35, Number((initialZoom - 0.1).toFixed(2)))),
  );
  for (let index = 0; index < 20; index += 1) await page.mouse.wheel(0, -120);
  await expect(map).toHaveAttribute('data-zoom', '1.8');
  await viewport.evaluate((node) => { node.scrollLeft = 0; node.scrollTop = 0; });
  const viewportBox = await viewport.boundingBox();
  expect(viewportBox).not.toBeNull();
  await page.mouse.move(viewportBox!.x + viewportBox!.width / 2, viewportBox!.y + viewportBox!.height / 2);
  await page.mouse.down();
  await page.mouse.move(viewportBox!.x + viewportBox!.width / 2 - 120, viewportBox!.y + viewportBox!.height / 2 - 80, { steps: 6 });
  await page.mouse.up();
  const panOffset = await viewport.evaluate((node) => ({ left: node.scrollLeft, top: node.scrollTop }));
  expect(panOffset.left + panOffset.top).toBeGreaterThan(0);
  await expect(page.locator('.combat-actor-inspector')).toHaveCount(0);

  const inspectedMonsterCell = page.locator(`.tactical-cell[data-actor-id^="${MONSTER_ID}:"]`);
  await inspectedMonsterCell.scrollIntoViewIfNeeded();
  const inspectedMonsterBox = await inspectedMonsterCell.boundingBox();
  expect(inspectedMonsterBox).not.toBeNull();
  await page.mouse.move(
    inspectedMonsterBox!.x + inspectedMonsterBox!.width / 2 - 2,
    inspectedMonsterBox!.y + inspectedMonsterBox!.height / 2,
  );
  await page.mouse.move(
    inspectedMonsterBox!.x + inspectedMonsterBox!.width / 2,
    inspectedMonsterBox!.y + inspectedMonsterBox!.height / 2,
  );
  await expect(page.locator('.combat-enemy-preview').getByText('Нажмите I, чтобы узнать подробнее', { exact: true })).toBeVisible();
  await page.keyboard.press('i');
  const inspector = page.getByRole('complementary', { name: 'Информация: Гоблин-воин' });
  await expect(inspector).toBeVisible();
  await expect(inspector).toContainText('КД');
  await expect(inspector).toContainText('Скорость, фт.');
  await expect(inspector).toContainText('Скимитар');
  const inspectorBox = await inspector.boundingBox();
  expect(inspectorBox).not.toBeNull();
  expect(inspectorBox!.x).toBeLessThan((page.viewportSize()?.width ?? 0) / 2);
  await inspector.getByRole('button', { name: 'Закрыть информацию' }).click();

  const utility = page.getByRole('group', { name: 'Управление полем' });
  await expect(utility.getByRole('button', { name: /Движение/ })).toBeVisible();
  await expect(page.getByLabel('Панель действий').getByRole('button', { name: 'Открыть лист персонажа', exact: true })).toBeVisible();
  await expect(page.getByLabel('Действия персонажа').getByRole('button', { name: /Движение|Лист/ })).toHaveCount(0);
  await utility.getByRole('button', { name: /Движение/ }).click();
  const movement = page.getByRole('dialog', { name: 'Перемещение', exact: true });
  await expect(movement.getByRole('button', { name: /^Ходьба/ })).toHaveAttribute('aria-pressed', 'true');
  await movement.getByRole('button', { name: 'Применить', exact: true }).click();
  await expect(page.locator('.tactical-cell.is-move-reachable').first()).toBeVisible();
  expect(await page.locator('.tactical-cell.is-move-reachable.has-token').count()).toBe(0);
  await utility.getByRole('button', { name: /Движение/ }).click();
  await expect(page.locator('.tactical-cell.is-move-reachable')).toHaveCount(0);

  const hotbarBox = await page.getByLabel('Панель действий').boundingBox();
  const resourceFilter = page.getByRole('group', { name: 'Ресурсы персонажа', exact: true });
  const resourceFilterBox = await resourceFilter.boundingBox();
  expect(hotbarBox).not.toBeNull();
  expect(resourceFilterBox).not.toBeNull();
  expect(resourceFilterBox!.x).toBeGreaterThanOrEqual(0);
  expect(resourceFilterBox!.x + resourceFilterBox!.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  expect(resourceFilterBox!.y + resourceFilterBox!.height).toBeLessThanOrEqual(hotbarBox!.y + hotbarBox!.height);

  const resourceTile = resourceFilter.locator('.res-tile').first();
  await expect(resourceTile).toBeVisible();
  await resourceTile.hover();
  await expect(page.getByRole('tooltip')).toBeVisible();
  const freeuseTile = page.getByLabel(/Бесплатные заклинания:/);
  await expect(freeuseTile).toBeVisible();
  await freeuseTile.hover();
  await expect(page.getByRole('tooltip')).toContainText('Бесплатные заклинания');
  await freeuseTile.click();
  await expect(freeuseTile).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('button', { name: /Волна грома/ }).last()).toBeVisible();
  await expect(page.getByRole('button', { name: /Огненный снаряд/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Малая иллюзия/ })).toHaveCount(0);
  await freeuseTile.click();
  await expect(freeuseTile).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByRole('button', { name: /Огненный снаряд/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /Малая иллюзия/ })).toBeVisible();

  const thunderwaveTile = page.getByRole('button', { name: /Волна грома/ }).last();
  await expect(thunderwaveTile.locator('img')).toBeVisible();
  await expect(thunderwaveTile.locator('.forge-entity-icon--placeholder')).toHaveCount(0);
  await thunderwaveTile.hover();
  await expect(page.locator('.forge-effect-popover .sp-tip')).toContainText('Волна грома');
  expect(await page.locator('.forge-effect-popover').evaluate((node) => node.parentElement === document.body)).toBe(true);

  await page.locator('.combat-topbar').getByRole('link', { name: 'Лист' }).click();
  await dismissMobileSuggestion(page);
  await expect(page.locator('.sheet-in-battle').first()).toContainText('В бою');
  await expect(page.getByRole('button', { name: 'Новый ход' }).first()).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Конец хода' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Короткий отдых' }).first()).toBeDisabled();
  await page.locator(`a.sheet-in-battle[href="/characters-v3/${CHARACTER_ID}/combat"]`).first().click();
  await expect(page.getByTestId('tactical-map')).toBeVisible();

  await page.getByRole('button', { name: 'Открыть лист персонажа', exact: true }).click();
  const drawer = page.locator('.combat-sheet-drawer');
  await expect(drawer.locator('.combat-sheet-sidebar.csheet-col')).toBeVisible();
  await expect(drawer).toContainText('Характеристики');
  await expect(drawer).toContainText('Навыки');
  await expect(drawer).toContainText('спас');
  await drawer.getByRole('button', { name: 'Закрыть' }).click();

  await expect(endTurn).toBeEnabled({ timeout: 30_000 });
  const distance = await page.getByTestId('tactical-map').evaluate((map, ids) => {
    const cells = [...map.querySelectorAll<HTMLButtonElement>('.tactical-cell')];
    const at = (id: string) => {
      const index = cells.findIndex((cell) => cell.dataset.actorId?.startsWith(id));
      return { x: index % 12, y: Math.floor(index / 12) };
    };
    const player = at(ids.player);
    const enemy = at(ids.enemy);
    return Math.max(Math.abs(player.x - enemy.x), Math.abs(player.y - enemy.y)) * 5;
  }, { player: CHARACTER_ID, enemy: MONSTER_ID });
  if (distance > 15) {
    await endTurn.click();
    await expect(endTurn).toBeEnabled({ timeout: 30_000 });
  }

  const thunderwave = page.getByRole('button', { name: /Волна грома/ }).last();
  await expect(thunderwave).toBeEnabled({ timeout: 30_000 });
  await thunderwave.click();
  const monsterCell = page.locator(`.tactical-cell[data-actor-id^="${MONSTER_ID}:"]`);
  await monsterCell.hover();
  await expect(page.locator('.tactical-cell.is-area-preview')).toHaveCount(9);
  await monsterCell.click();
  await page.getByRole('button', { name: 'Показать журнал боя', exact: true }).click();
  await expect(page.locator('.combat-log')).toContainText('Лучник-дварф: Волна грома', { timeout: 30_000 });
  const allyDamageEntry = page.locator('.combat-log-entry--ally-damage').first();
  if ((page.viewportSize()?.width ?? 0) > 900) await expect(allyDamageEntry).toBeVisible();
  else await expect(allyDamageEntry).toHaveAttribute('data-tone', 'ally-damage');
  await expect(allyDamageEntry.locator('.combat-log-detail--roll').first()).toContainText('Спасбросок');
  await expect(allyDamageEntry.locator('.combat-log-detail--damage').first()).toContainText('Урон');
  await expect(page.locator('.combat-error')).toHaveCount(0);
  expect(api.runtimePatchRequests.length).toBeGreaterThan(0);
});

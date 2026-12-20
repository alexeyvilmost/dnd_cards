import {itemEquipmentChangeIssue} from '../engine/itemEquipmentPolicy';
import {prepareSheetEquipmentCommand} from '../character/sheetEquipmentCommand';
import {loadSheetCombatParticipant} from '../character/sheetCombatTargetRuntime';
import {newSheetRuntimeCommandId} from '../character/sheetCombatSession';
import { useSheetEquipmentSave } from '../character/useSheetEquipmentSave';
import {useInventoryBatch} from '../character/useInventoryBatch';
import type {InventoryMove} from '../character/inventoryBatch';
import {currentRuntimeCommandCharacters} from '../character/sheetRuntimeCommand';
import {BatchButton,BatchStatus} from './InventoryBatchEditor';
import {characterV3ErrorMessage} from '../character/api';
import { previewAnchor } from '../utils/previewAnchor';
import { containerTransferIssue } from '../character/containerCapacity';
import { hasWeaponBondPolicy } from '../rules-core/weaponBond';
import { readWeaponBondObjects } from '../character/weaponBondPersistence';
import { useChoiceDialog } from '../contexts/ChoiceDialogContext';
import { roguelikeApi } from '../roguelike/api';
import { activeRunId, notifyRunUpdated,runCharacter,runCombatURL } from '../roguelike/navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { usePinMode } from '../hooks/usePinMode';
import { Sparkles } from 'lucide-react';
import { attunementCapacity, attunementUnlocked, readAttunedIds, toggleAttuned } from '../character/attunement';
import {collectItemMechanics} from '../character/attunement';
import {liftingCapacity} from '../engine/physicalCapacity';
import { cardsApi } from '../api/client';
import { charactersV3Api } from '../character/api';
import type { EncounterApply } from '../battle/encountersApi';
import { persistCharacterRuntime } from '../character/runtimePersistence';
import {
  carryingCapacity,
  forgeToRuntimeState,
  removeFromInventory,
  runtimeInventoryPayload,
} from '../character/runtime';
import {
  characterCurrency,
  moveOutOfContainer,
  moveToContainer,
} from '../character/inventory';
import type { ForgeCharacter } from '../character/types';
import type { CharacterRuleState } from '../character/rules/types';
import { currencyIconStyle, getCurrencyIconPath, getCurrencyInfo } from '../utils/currencies';
import { registerCard } from '../engine/cardRegistry';
import { planEquip, totalWeight } from '../engine/equipment';
import type { Card } from '../types';
import type { RuntimeState } from '../mvp/contracts';
import { useSiteSettings } from '../settings';
import CardPreview from './CardPreview';
import ItemPreview from './ItemPreview';
import SheetItemRow from './SheetItemRow';
import EquipItemDialog from './EquipItemDialog';
import SheetAttunementDialog from './SheetAttunementDialog';
import ContainerInventoryDialog from './ContainerInventoryDialog';
import QuantityTransferDialog from './QuantityTransferDialog';

interface Props {
  character: ForgeCharacter;
  ruleState: CharacterRuleState;
  onUpdated: (c: ForgeCharacter) => void;
  embedded?: boolean;
  /** Пассивные механики персонажа (для контекста; КД считается в шапке листа). */
  passives?: Record<string, unknown>[];
  disableHoverPreviews?: boolean;
  encounterApply?: EncounterApply;
  readOnly?: boolean;
}

const SLOT_LABELS: Record<string, string> = {
  body: 'Тело',
  main_hand: 'Осн. рука',
  off_hand: 'Вторая рука',
  head: 'Голова',
  gloves: 'Перчатки',
  boots: 'Сапоги',
  cloak: 'Плащ',
  necklace: 'Ожерелье',
  ring_1: 'Кольцо I',
  ring_2: 'Кольцо II',
};

// Лого слота на фоне пустой ячейки (иконки из /public/icons/slots).
const SLOT_ICON: Record<string, string> = {
  body: '/icons/slots/armor.png',
  main_hand: '/icons/slots/hand.png',
  off_hand: '/icons/slots/hand.png',
  head: '/icons/slots/helm.png',
  gloves: '/icons/slots/gloves.png',
  boots: '/icons/slots/boots.png',
  cloak: '/icons/slots/cloak.png',
  necklace: '/icons/slots/necklace.png',
  ring_1: '/icons/slots/ring.png',
  ring_2: '/icons/slots/ring.png',
};

type Dialog =
  | { card: Card; mode: 'inventory'; occupant: Card | null }
  | { card: Card; mode: 'equipped'; slot: string };

export default function SheetEquipmentPanel(props: Props) {
  // Inventory dialogs and immutable pending requests belong to one character.
  return <CharacterEquipmentPanel key={props.character.user_id+':'+props.character.id} {...props} />;
}

function CharacterEquipmentPanel({
  character,
  ruleState,
  onUpdated,
  embedded,
  passives = [],
  disableHoverPreviews = false,
  encounterApply,
  readOnly = false,
}: Props) {
  const [cards, setCards] = useState<Map<string, Card>>(new Map());
  const [otherBusy, setBusy] = useState(false);
  const choiceDialog = useChoiceDialog();
  const weaponBonds = readWeaponBondObjects(character.turn_state, character.id);
  const canBindWeapons = character.character_type === 'dungeon_crawl' && hasWeaponBondPolicy(passives);
  const [error, setError] = useState<string | null>(null);
  const [combatRedirect,setCombatRedirect]=useState<string|null>(null);
  const { entityDisplay, itemPreview } = useSiteSettings();
  const [hoveredItem, setHoveredItem] = useState<Card | null>(null);
  const [itemMouse, setItemMouse] = useState({ x: 0, y: 0 });
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [attuneOpen, setAttuneOpen] = useState(false);
  const [showEmptySlots, setShowEmptySlots] = useState(false);
  const [containerOpen,setContainerOpen]=useState<Card|null>(null);
  const [bulkContainer,setBulkContainer]=useState(false);
  const [runRevision,setRunRevision]=useState<number>();
  const [transfer,setTransfer]=useState<{card:Card;containerId:string;direction:'in'|'out'}|null>(null);
  const transferSaving=useRef(false);

  const runtime = useMemo(() => forgeToRuntimeState(character), [character]);
  const runId=character.character_type==='dungeon_crawl'?activeRunId():undefined;
  const [batchMessage,setBatchMessage]=useState('');
  const batch=useInventoryBatch({
    owner:character.user_id,scope:character.id,operation:'move',
    commit:async request=>{
      if(request.operation!=='move'||request.actorId!==character.id||request.runId!==runId)throw Error('Проверьте персонажа');
      return charactersV3Api.moveItems(character.id,{
        command_id:request.commandId,expected_runtime_revision:request.expectedRevision,
        direction:request.direction,container_id:request.containerId,lines:request.lines,
        ...(runId?{roguelike_run_id:runId,expected_run_revision:request.runRevision}:{}),
      });
    },
    accept:async(response,command)=>{
      const current=await currentRuntimeCommandCharacters({
        request:{command_id:command.commandId,events:[],participants:[{character_id:command.actorId,expected_runtime_revision:command.expectedRevision}]},
        response,loadCurrent:charactersV3Api.get,
      });
      onUpdated(current[character.id]);setContainerOpen(null);setBulkContainer(false);
      setBatchMessage(`Перемещено предметов — ${command.lines.reduce((sum,row)=>sum+row.quantity,0)}`);
      if(runId)notifyRunUpdated();
    },
    refresh:async()=>{
      onUpdated(await charactersV3Api.get(character.id));
      setContainerOpen(null);setBulkContainer(false);
      if(runId)notifyRunUpdated();
    },
  });
  useEffect(()=>{
    setRunRevision(undefined);
    if(!containerOpen||!runId||readOnly)return;
    let active=true;
    void roguelikeApi.get(runId).then(run=>{
      if(!active)return;
      if(run.phase!=='camp'||run.status!=='active')setError('Перемещать несколько предметов можно только в лагере.');
      else if(runCharacter(run,character.id)?.runtime_revision!==character.runtime_revision)setError('Инвентарь изменился. Обновите лист.');
      else setRunRevision(run.revision);
    }).catch(()=>{if(active)setError('Не удалось проверить состояние забега. Откройте контейнер заново.');});
    return ()=>{active=false;};
  },[containerOpen,runId,readOnly,character.id,character.runtime_revision]);
  void passives; void ruleState; // КД/оружие считаются в шапке листа

  const cardIds = useMemo(() => {
    const ids = new Set<string>();
    for (const row of character.inventory_items ?? []) ids.add(row.card_id);
    for (const id of Object.values(character.equipment ?? {})) if (id) ids.add(id);
    // Hydration depends on membership, not inventory or equipment slot order.
    return [...ids].sort();
  }, [character.inventory_items, character.equipment]);

  useEffect(() => {
    let stale = false;
    (async () => {
      const batches: Promise<Card[]>[] = [];
      for (let offset = 0; offset < cardIds.length; offset += 128) {
        const ids = cardIds.slice(offset, offset + 128);
        batches.push(cardsApi.getDisplayCardsByIds(ids).catch(async () => {
          // Preserve partial display when an entry is unavailable. Each detail
          // request still checks current rights; unavailable entries stay absent.
          const rows = await Promise.all(ids.map(id => cardsApi.getCard(id).catch(() => null)));
          return rows.filter((card): card is Card => card !== null);
        }));
      }
      const loaded = (await Promise.all(batches)).flat();
      if (!stale) setCards(new Map(loaded.map(card => [card.id, card])));
    })();
    return () => { stale = true; };
  }, [cardIds.join('|')]);

  const cardMap = cards;
  const equipmentSave = useSheetEquipmentSave({
    characterId: character.id,
    disabled: readOnly || otherBusy || batch.busy || !!batch.pending,
    prepare: async (operation) => {
      const runId = activeRunId();
      const [run, authority] = await Promise.all([runId ? roguelikeApi.get(runId) : Promise.resolve(null), charactersV3Api.equipmentAuthority()]);
      if(run?.phase==='combat'){setCombatRedirect(runCombatURL(run));throw Error('Изменение экипировки в листе доступно после завершения боя. Вернитесь на поле боя.');}
      if (authority.enabled) {
        return {kind: 'equipment_intent' as const, character_id: character.id,
          command_id: newSheetRuntimeCommandId(), expected_runtime_revision: Number(character.runtime_revision), operation,
          ...(run ? {roguelike_run_id: run.id, expected_run_revision: run.revision} : {})};
      }
      const participant = await loadSheetCombatParticipant({ character, cards: cardMap });
      const request = prepareSheetEquipmentCommand(participant, newSheetRuntimeCommandId(), operation, Math.random).request;
      return runId ? { ...request, roguelike_run_id: runId, roguelike_intent: 'camp' } : request;
    },
    commit: request => 'kind' in request ? charactersV3Api.postEquipmentIntent(request)
      : charactersV3Api.postRuntimeCommand(request, { preserveRoguelikeContext: true }),
    loadCurrent: charactersV3Api.get,
    onUpdated,
  });
  const pendingEquipment = equipmentSave.pending;
  const busy = otherBusy || equipmentSave.saving || batch.busy || !!batch.pending;
  const allowBatch=!readOnly && character.access_mode==='owner' && !character.current_encounter_id &&
    character.runtime_revision!=null && (character.character_type!=='dungeon_crawl'||!!runId);
  const moveMany=async(move:InventoryMove)=>{
    if(!allowBatch||busy||pendingEquipment||(runId&&runRevision==null))return;
    setBatchMessage('');setError(null);
    // Close the dialog only on success or an unknown outcome. In both cases
    // the sheet owns the receipt and can reconcile it even after a reload.
    await batch.send({operation:'move',actorId:character.id,expectedRevision:character.runtime_revision!,
      runId,runRevision,containerId:move.containerId,direction:move.direction,lines:move.lines});
  };
  // Контейнеры-цели «убрать в контейнер»: носимые предметы type='container' на верхнем уровне.
  // Используются и в списке (индикатор), и в диалоге предмета (перенос «в контейнер»).
  const containerTargets = useMemo(
    () => (character.inventory_items ?? [])
      .filter((r) => !r.container_id)
      .map((r) => cardMap.get(r.card_id))
      .filter((c): c is Card => !!c && c.type === 'container'),
    [character.inventory_items, cardMap],
  );
  const wallet = characterCurrency(character);
  const weight = totalWeight(runtime, cardMap);
  const strScore = character.abilities?.str ?? 10;
  // Грузоподъёмность с учётом размера (Мощное телосложение Голиафа удваивает через carry-модификатор).
  const capacity = ruleState.carryingCapacity ?? carryingCapacity(strScore, ruleState.size ?? 2);
  const liftLimit=liftingCapacity(capacity,runtime,collectItemMechanics(runtime.equipment,cardMap,character.turn_state,runtime.inventory).map(row=>row.mechanics));
  const asIcons = entityDisplay.items === 'icon';
  // Отдельная настройка: при наведении показывать стат-блок (ItemPreview) вместо карточки.
  const previewInterface = itemPreview === 'interface';

  const persist = useCallback(async (next: RuntimeState) => {
    if (readOnly||pendingEquipment||batch.busy||batch.pending) return false;
    const equipmentIssue=itemEquipmentChangeIssue(runtime,next,[...cardMap.values()]);
    if(equipmentIssue){setError(equipmentIssue);return false;}
    setBusy(true);
    setError(null);
    try {
      const updated = await persistCharacterRuntime(character, {
        expected_runtime_revision:character.runtime_revision??undefined,
        equipment: next.equipment,
        inventory_items: runtimeInventoryPayload(next),
        current_hp: next.hp.current,
        max_hp: next.hp.max,
      }, encounterApply);
      onUpdated(updated);
      return true;
    } catch (e) {
      console.error(e);
      setError('Не удалось сохранить экипировку');
      return false;
    } finally {
      setBusy(false);
    }
  }, [character, encounterApply, onUpdated, readOnly, runtime, cardMap,pendingEquipment,batch.busy,batch.pending]);

  // S5 контейнеры: положить предмет в контейнер / достать обратно (хелперы S4 + общий persist).
  const transferQuantity=(request:NonNullable<typeof transfer>)=>runtime.inventory.find(r=>r.cardId===request.card.id&&(request.direction==='in'?!r.containerId:r.containerId===request.containerId))?.qty??0;
  const beginTransfer=(card:Card,containerId:string,direction:'in'|'out')=>{
    if(readOnly||busy||transferSaving.current)return;
    const request={card,containerId,direction},max=transferQuantity(request);
    if(max<1)return;
    setHoveredItem(null);setError(null);setDialog(null);
    if(max===1)void confirmTransfer(1,request);
    else setTransfer(request);
  };
  const transferMax=transfer?transferQuantity(transfer):0;
  const confirmTransfer=async(quantity:number,request=transfer)=>{
    if(!request||readOnly||busy||transferSaving.current||!Number.isSafeInteger(quantity)||quantity<1||quantity>transferQuantity(request))return;
    if (request.direction==='in') { const issue=containerTransferIssue(runtime,cardMap,request.containerId,request.card.id,quantity);if(issue){setError(issue);return;} }
    const next=request.direction==='in'?moveToContainer(runtime,request.card.id,request.containerId,quantity,cardMap):moveOutOfContainer(runtime,request.card.id,request.containerId,quantity);
    if(next===runtime){setError('Перемещение недоступно. Проверьте содержимое инвентаря.');return;}
    transferSaving.current=true;
    try {if(await persist(next))setTransfer(null);}finally{transferSaving.current=false;}
  };

  const attuned = readAttunedIds(character.turn_state);
  const maxAttuned = attunementCapacity(runtime.equipment, cardMap, character.turn_state, runtime.inventory, runtime.activeEffects);
  const canChangeAttunement = !readOnly && !pendingEquipment && attunementUnlocked(character.turn_state);
  // Списки для окна настройки: настроенные предметы и те, на что можно настроиться.
  const presentCards = cardIds.map((id) => cardMap.get(id)).filter((c): c is Card => !!c);
  const attunedCards = attuned.map((id) => cardMap.get(id)).filter((c): c is Card => !!c);
  const attunableCards = presentCards.filter((c) => c.requires_attunement && !attuned.includes(c.id));

  const commitEquipment=async(operation?:{equip:string}|{unequip:string})=>{
    if(readOnly||busy)return;
    setError(null);setDialog(null);
    await equipmentSave.save(operation);
  };
  const handleEquip=async(card:Card)=>{registerCard(card);await commitEquipment({equip:card.id});};
  const handleUnequip=async(slot:string)=>{await commitEquipment({unequip:slot});};

  const handleBindWeapon = async (card: Card) => {
    if (readOnly) return;
    const runId = activeRunId(); if (!runId) return;
    setDialog(null); setBusy(true); setError(null);
    try {
      let replaceObjectId: string | undefined;
      if (weaponBonds.length >= 2) {
        const items = await Promise.all(weaponBonds.map(async (object) => ({
          id: object.id, name: object.name, previewCard: await cardsApi.getCard(object.itemCardId!),
        })));
        const choice = await choiceDialog.request([{ id: 'replace_weapon_bond', prompt: 'Какую связь разорвать?',
          count: 1, source: 'explicit', context: 'in_play', origin: { kind: 'other', id: character.id, name: 'Связь с оружием' }, items,
        }], 'Связь с оружием');
        if (!choice) return;
        replaceObjectId = choice.replace_weapon_bond?.[0];
        if (!replaceObjectId) return;
      }
      const run = await roguelikeApi.get(runId);
      const updated = await roguelikeApi.command(runId, run.revision, 'bind_weapon', {
        actor_id:character.id,
        card_id: card.id, ...(replaceObjectId ? { replace_object_id: replaceObjectId } : {}),
      });
      const member=runCharacter(updated,character.id);
      if (!member) throw new Error('Сервер не вернул лист после ритуала');
      onUpdated(member); notifyRunUpdated();
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setBusy(false); }
  };

  const handleToggleAttune = async (cardId: string) => {
    if (!canChangeAttunement || busy) return;
    setBusy(true);
    setError(null);
    try {
      const next = toggleAttuned(attuned, cardId);
      const capacity = attunementCapacity(runtime.equipment, cardMap, {...character.turn_state, attuned_ids: next}, runtime.inventory, runtime.activeEffects);
      if (next.length > attuned.length && next.length > capacity) {
        setError(`Доступно мест настройки: ${capacity}`);
        return;
      }
      const updated = await charactersV3Api.patchRuntime(character.id, {
        expected_runtime_revision: character.runtime_revision ?? undefined,
        turn_state: { ...(character.turn_state ?? {}), attuned_ids: next },
      });
      onUpdated(updated);
    } catch (e) {
      console.error(e);
      setError(characterV3ErrorMessage(e,'Не удалось изменить настройку'));
    } finally {
      setBusy(false);
    }
  };

  const handleRemove = async (cardId: string) => {
    await persist(removeFromInventory(runtime, cardId, 1));
    setDialog(null);
  };

  // Открыть диалог для предмета инвентаря (с расчётом вытесняемого из слота).
  const openInventoryItem = (card: Card) => {
    if(card.type==='container'){setHoveredItem(null);setContainerOpen(card);return;}
    if (readOnly) return;
    const plan = planEquip(runtime, card);
    const occupant = plan.occupantId ? cardMap.get(plan.occupantId) ?? null : null;
    setDialog({ card, mode: 'inventory', occupant });
  };
  const openEquipped = (slot: string, card: Card) => { if (!readOnly) setDialog({ card, mode: 'equipped', slot }); };

  // Режим закрепления (T): превью не закрывается при уходе мыши и становится интерактивным.
  const { pinModeActive } = usePinMode();
  const prevPin = useRef(pinModeActive);
  useEffect(() => {
    if (prevPin.current && !pinModeActive) setHoveredItem(null);
    prevPin.current = pinModeActive;
  }, [pinModeActive]);
  const hoverHandlers = (card?: Card | null) => ({
    onMouseEnter: (e: React.MouseEvent) => {
      if (!disableHoverPreviews && card) { setHoveredItem(card); setItemMouse(previewAnchor(e.currentTarget)); }
    },
    onMouseLeave: () => { if (!disableHoverPreviews && !pinModeActive) setHoveredItem(null); },
  });

  // ── Слот-ячейка ──
  const renderSlots = () => {
    const allEntries = Object.entries(SLOT_LABELS);
    const entries = showEmptySlots
      ? allEntries
      : allEntries.filter(([slot]) => Boolean(runtime.equipment[slot]));
    if (asIcons) {
      return (
        <div className="sheet-slot-grid">
          {entries.map(([slot, label]) => {
            const id = runtime.equipment[slot];
            const card = id ? cardMap.get(id) : null;
            return (
              <button
                key={slot}
                type="button"
                className={`sheet-slot-tile${card ? ' filled' : ''}`}
                aria-label={card ? `${label}: ${card.name}` : `${label}: ${id ? 'занято' : 'свободно'}`}
                onClick={() => { if (card) openEquipped(slot, card); }}
                {...hoverHandlers(card)}
              >
                <img className="sheet-slot-bg" src={SLOT_ICON[slot]} alt={label} />
                {card && (
                  <img
                    className="sheet-slot-item"
                    src={card.image_url?.trim() || '/default_image.png'}
                    alt={card.name}
                    onError={(e) => { (e.currentTarget as HTMLImageElement).src = '/default_image.png'; }}
                  />
                )}
                {card?.requires_attunement && <span className="sheet-slot-attune"><Sparkles size={11} /></span>}
                <span className="sheet-slot-tile-label">{label}</span>
              </button>
            );
          })}
        </div>
      );
    }
    return (
      <div className="sheet-item-cols">
        {entries.map(([slot, label]) => {
          const id = runtime.equipment[slot];
          const card = id ? cardMap.get(id) : null;
          return card ? (
            <SheetItemRow
              key={slot}
              card={card}
              onClick={() => openEquipped(slot, card)}
              stamp={SLOT_ICON[slot]}
              {...hoverHandlers(card)}
            />
          ) : (
            <div key={slot} className="sheet-item-row is-empty" aria-description={label}>
              <span className="sheet-item-row-thumb is-slot">
                <img src={SLOT_ICON[slot]} alt={label} />
              </span>
              <span className="sheet-item-row-body">
                <span className="sheet-item-row-name sheet-slot-empty">Пусто</span>
              </span>
            </div>
          );
        })}
      </div>
    );
  };

  // ── Инвентарь ──
  const renderInventory = () => {
    const rows = character.inventory_items ?? [];
    // S4/S5: верхний уровень (без container_id) + содержимое по контейнерам; ключ = card_id+container_id
    // (в одном card_id теперь может быть несколько стопок в разных локациях).
    const topLevel = rows.filter((r) => !r.container_id);
    const nested = new Map<string, typeof rows>();
    for (const r of rows) if (r.container_id) { const arr = nested.get(r.container_id) ?? []; arr.push(r); nested.set(r.container_id, arr); }

    if (asIcons) {
      // Container contents use the same dedicated inventory in either mode.
      return (
        <div className="forge-spell-icon-grid sheet-inv-icon-grid">
          {topLevel.map((row) => {
            const card = cardMap.get(row.card_id);
            return (
              <button
                key={`${row.card_id}|${row.container_id ?? ''}`}
                type="button"
                className="forge-spell-icon ready sheet-inv-tile-icon"
                aria-description={card?.name ?? row.card_id}
                aria-label={card?.type==='container'?`Открыть контейнер: ${card.name}`:card?.name??row.card_id}
                onClick={() => { if (card) openInventoryItem(card); }}
                {...hoverHandlers(card)}
              >
                <img
                  src={card?.image_url?.trim() || '/default_image.png'}
                  alt={card?.name ?? row.card_id}
                  onError={(e) => { (e.target as HTMLImageElement).src = '/default_image.png'; }}
                />
                {row.qty > 1 && <span className="forge-spell-badge">×{row.qty}</span>}
              </button>
            );
          })}
        </div>
      );
    }
    return (
      <div className="sheet-item-cols">
        {topLevel.map((row) => {
          const card = cardMap.get(row.card_id);
          if (!card) return null;
          const isContainer = card.type === 'container';
          const contents = isContainer ? (nested.get(row.card_id) ?? []) : [];
          return (
            <div key={`${row.card_id}|${row.container_id ?? ''}`}>
              <SheetItemRow
                card={card}
                qty={row.qty}
                onClick={() => openInventoryItem(card)}
                right={
                  isContainer ? (
                    <button type="button" className="sheet-inv-move" disabled={busy}
                      onClick={(e) => { e.stopPropagation(); setContainerOpen(card); }}>
                      Открыть ({contents.length})
                    </button>
                  ) : undefined
                }
                {...hoverHandlers(card)}
              />
            </div>
          );
        })}
      </div>
    );
  };

  const dialogCardAttuned = dialog ? attuned.includes(dialog.card.id) : false;
  const emptySlotCount = Object.keys(SLOT_LABELS)
    .filter((slot) => !runtime.equipment[slot]).length;

  const body = (
    <>
      {(error || equipmentSave.error) && <p className="issues">{error || equipmentSave.error}</p>}
      {combatRedirect&&<a href={combatRedirect}>Вернуться в бой</a>}
      {allowBatch&&<BatchStatus error={batch.error} pending={!!batch.pending} busy={batch.busy||otherBusy||equipmentSave.saving} onRetry={()=>void batch.send()}/>}
      {batchMessage&&<p role="status" className="forge-note">{batchMessage}</p>}
      {pendingEquipment&&<p className="issues">Изменение экипировки ожидает подтверждения. <button type="button" disabled={busy||readOnly} onClick={()=>void commitEquipment()}>Повторить сохранение</button></p>}

      <div className="sheet-equip-topbar">
        <div className="sheet-stat"><span>Вес</span><strong>{weight.toFixed(1)} / {capacity} фн</strong></div>
        <div className="sheet-stat"><span>Подъём</span><strong>{liftLimit} фн</strong></div>
        <button
          type="button"
          className="sheet-stat sheet-attune-open"
          onClick={() => setAttuneOpen(true)}
          aria-description="Управление настройкой на предметы"
        >
          <span><Sparkles size={12} /> Настройка</span>
          <strong>{attuned.length} / {maxAttuned}</strong>
        </button>
        <div className="sheet-stat sheet-stat-wallet" aria-description="Кошелёк (золото / серебро / медь)">
          <span>Кошелёк</span>
          <strong className="sheet-wallet">
            {(['gold', 'silver', 'copper'] as const).map((cur) => (
              <span key={cur} className="sheet-wallet-coin">
                {wallet[cur] || 0}
                <img
                  src={getCurrencyIconPath(cur)}
                  alt={getCurrencyInfo(cur).short}
                  aria-description={getCurrencyInfo(cur).label}
                  style={currencyIconStyle}
                />
              </span>
            ))}
          </strong>
        </div>
      </div>

      <div className="sheet-group">
        <div className="sheet-group-heading">
          <h3 className="sheet-h3">Экипировано</h3>
          {emptySlotCount > 0 && (
            <button type="button" className="sheet-empty-slots-toggle" onClick={() => setShowEmptySlots((shown) => !shown)}>
              {showEmptySlots ? 'Скрыть пустые' : `Показать пустые (${emptySlotCount})`}
            </button>
          )}
        </div>
        {!showEmptySlots && emptySlotCount === Object.keys(SLOT_LABELS).length && (
          <p className="forge-note">Ничего не надето. Выберите предмет в инвентаре ниже.</p>
        )}
        {renderSlots()}
      </div>

      <div className="sheet-group">
        <div className="sheet-group-heading">
          <h3 className="sheet-h3">Инвентарь</h3>
          {allowBatch&&containerTargets.length>0&&<BatchButton disabled={busy||!!pendingEquipment} onClick={()=>{
            setHoveredItem(null);setError(null);setBatchMessage('');setBulkContainer(true);setContainerOpen(containerTargets[0]);
          }}>Переместить несколько</BatchButton>}
        </div>
        {!character.inventory_items?.length && (
          <p className="forge-note">Инвентарь пуст — используйте «Добавить» вверху листа.</p>
        )}
        {renderInventory()}
      </div>

      {!disableHoverPreviews && hoveredItem && !dialog && !containerOpen && !transfer && (
        <div
          className="fixed z-50 entity-preview-enter"
          style={{
            left: Math.min(itemMouse.x + 16, window.innerWidth - (previewInterface ? 360 : 220)),
            top: Math.min(Math.max(itemMouse.y - 40, 10), window.innerHeight - 20),
            transform: itemMouse.y > window.innerHeight / 2 ? 'translateY(-100%)' : 'translateY(0)',
            pointerEvents: pinModeActive ? 'auto' : 'none',
          }}
          onMouseLeave={() => { if (!pinModeActive) setHoveredItem(null); }}
        >
          {previewInterface
            ? <ItemPreview card={hoveredItem} disableHover />
            : <CardPreview card={hoveredItem} disableHover />}
        </div>
      )}

      {dialog && !readOnly && (
        <EquipItemDialog
          card={dialog.card}
          occupant={dialog.mode === 'inventory' ? dialog.occupant : null}
          mode={dialog.mode}
          busy={busy}
          bondedCopies={weaponBonds.filter((object) => object.itemCardId === dialog.card.id).length}
          onBindWeapon={canBindWeapons && dialog.card.type === 'weapon' ? () => handleBindWeapon(dialog.card) : undefined}
          needsAttunement={!!dialog.card.requires_attunement}
          attuned={dialogCardAttuned}
          canChangeAttunement={canChangeAttunement}
          containerTargets={dialog.mode === 'inventory'
            ? containerTargets.filter((c) => c.id !== dialog.card.id)
            : undefined}
          onMoveToContainer={(containerId) => beginTransfer(dialog.card,containerId,'in')}
          onEquip={() => handleEquip(dialog.card)}
          onUnequip={() => { if (dialog.mode === 'equipped') handleUnequip(dialog.slot); }}
          onRemove={() => handleRemove(dialog.card.id)}
          onToggleAttune={() => handleToggleAttune(dialog.card.id)}
          onClose={() => setDialog(null)}
        />
      )}

      {containerOpen&&!transfer&&(!batch.pending||batch.busy)&&<ContainerInventoryDialog containers={containerTargets}
        container={containerOpen} runtime={runtime} cards={cardMap} busy={busy||readOnly||!!pendingEquipment} error={error||batch.error}
        onClose={()=>{setContainerOpen(null);setBulkContainer(false);}} onOpenContainer={setContainerOpen}
        initialDirection={bulkContainer?'in':undefined} revision={character.runtime_revision}
        onBatch={allowBatch&&(!runId||runRevision!=null)?moveMany:undefined}
        onTransfer={(card,direction)=>beginTransfer(card,containerOpen.id,direction)}/>}
      {transfer&&<QuantityTransferDialog key={`${transfer.card.id}:${transfer.containerId}:${transfer.direction}`} card={transfer.card} max={transferMax} from={transfer.direction==='in'?'Инвентарь':cardMap.get(transfer.containerId)?.name??'Контейнер'} to={transfer.direction==='out'?'Инвентарь':cardMap.get(transfer.containerId)?.name??'Контейнер'} busy={busy} error={error} onConfirm={quantity=>void confirmTransfer(quantity)} onClose={()=>setTransfer(null)}/>}

      {attuneOpen && (
        <SheetAttunementDialog
          attunedCards={attunedCards}
          attunableCards={attunableCards}
          max={maxAttuned}
          canChange={canChangeAttunement}
          busy={busy}
          error={error}
          onToggle={handleToggleAttune}
          onClose={() => setAttuneOpen(false)}
        />
      )}
    </>
  );

  if (embedded) return body;

  return (
    <section className="sheet-panel sheet-panel-wide">
      <h2 className="sheet-h2">Инвентарь и экипировка</h2>
      {body}
    </section>
  );
}

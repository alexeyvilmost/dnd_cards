import type {ForgeCharacter} from '../character/types';
import {forgeToRuntimeState,runtimeInventoryPayload,removeFromInventory,writeRulesEngineRuntimeTurnState} from '../character/runtime';
import {inventoryQty,unequipToInventory} from '../character/inventory';
import {projectInventoryMove, type InventoryMove} from '../character/inventoryBatch';
import {readAttunedIds} from '../character/attunement';
import {projectSheetCanonicalPersistence,writeSheetCanonicalWorld} from '../character/sheetCanonicalWorld';
import {clearSheetCombatSession} from '../character/sheetCombatSession';
import {writeSoloCombatState} from '../solo-combat/persistence';
import {itemEquipmentChangeIssue} from '../engine/itemEquipmentPolicy';
import {prepareRoguelikeCombatParticipant,type FrozenCombatCatalog} from './combatCatalog';

export interface CampInventoryInput {
  character:ForgeCharacter;catalog:FrozenCombatCatalog;basicActionIds?:string[];
  placement?:{equipment:NonNullable<ForgeCharacter['equipment']>;inventoryItems:NonNullable<ForgeCharacter['inventory_items']>};
  sale?:{cardId:string;quantity:number};
  sales?:{cardId:string;quantity:number}[];
  move?: InventoryMove;
  incomingSpent?: Record<string,number>;
}

/** A trade changes physical ownership. Resource/action grants are rebuilt by
 * the same assembler as the sheet; no client can declare a price or a pool. */
export async function projectRoguelikeCampInventory(input:CampInventoryInput) {
  if([input.sale,input.sales,input.placement,input.move].filter(Boolean).length>1)throw Error('Выберите одну операцию с предметами');
  const character=structuredClone(input.character);
  character.turn_state=clearSheetCombatSession(writeSoloCombatState(character.turn_state,null));
  const before=await prepareRoguelikeCombatParticipant(character,input.catalog,input.basicActionIds??[]);
  if(before.status!=='ready')return before;
  const candidate=structuredClone(character);
  if(input.placement){
    candidate.equipment=structuredClone(input.placement.equipment);
    candidate.inventory_items=structuredClone(input.placement.inventoryItems);
  }
  if(input.move){
    const cards=new Map(input.catalog.entities.card.map(card=>[card.id,card]));
    const state=forgeToRuntimeState(candidate);
    candidate.inventory_items=runtimeInventoryPayload(projectInventoryMove(state,cards,input.move));
  }
  const sales=input.sales??(input.sale?[input.sale]:[]);
  if(input.sales&&(!sales.length||sales.length>64||new Set(sales.map(row=>row.cardId)).size!==sales.length)){
    throw Error('Проверьте список предметов');
  }
  let runtime=forgeToRuntimeState(candidate);
  for(const {cardId,quantity} of sales){
    if(!Number.isSafeInteger(quantity)||quantity<1||quantity>10000)throw Error('Неверное количество предметов');
    if(runtime.inventory.some(row=>row.containerId===cardId))throw Error('Сначала освободите контейнер');
    // Consume carried copies first. An equipped physical copy becomes an
    // ordinary inventory copy through the canonical unequip operation.
    while(inventoryQty(runtime,cardId)<quantity){
      const slot=Object.keys(runtime.equipment).find(key=>runtime.equipment[key]===cardId);
      if(!slot)throw Error('Предмета нет в указанном количестве');
      runtime=unequipToInventory(runtime,slot);
    }
    runtime=removeFromInventory(runtime,cardId,quantity);
    if(inventoryQty(runtime,cardId)===0&&!Object.values(runtime.equipment).includes(cardId)){
      candidate.turn_state={...candidate.turn_state,attuned_ids:readAttunedIds(candidate.turn_state).filter(id=>id!==cardId)};
    }
  }
  if(sales.length){
    const issue=itemEquipmentChangeIssue(forgeToRuntimeState(character),runtime,input.catalog.entities.card);
    if(issue)throw Error(issue);
    candidate.equipment=runtime.equipment;
    candidate.inventory_items=runtimeInventoryPayload(runtime);
  }
  const after=await prepareRoguelikeCombatParticipant(candidate,input.catalog,input.basicActionIds??[]);
  if(after.status!=='ready')return after;
  if(input.placement && input.incomingSpent){
    const old=before.participant.canonical.world.actors[character.id].runtime;
    const current=after.participant.canonical.world.actors[character.id].runtime;
    for(const [key,spent] of Object.entries(input.incomingSpent)){
      const gained=(current.maxResources[key]??0)-(old.maxResources[key]??0);
      if(gained<=0 || !Number.isSafeInteger(spent) || spent<=0)continue;
      // Only newly carried capacity can be reduced. Never debit the
      // recipient's pre-existing charges or refill a dormant grant.
      current.resources[key]=Math.min(current.resources[key],(old.resources[key]??0)+Math.max(0,gained-spent));
    }
  }
  const patchFor=(prepared:typeof before,owner:ForgeCharacter)=>{
    const {canonical}=prepared.participant;
    const projected=projectSheetCanonicalPersistence({runtime:canonical.world.actors[owner.id].runtime,
      currency:owner.currency,resourceBindings:canonical.resourceBindings});
    const runtime=projected.runtime;
    const turn=writeSheetCanonicalWorld(writeRulesEngineRuntimeTurnState(owner.turn_state,runtime),owner.id,
      canonical.world,canonical.resourceBindings);
    return {current_hp:runtime.hp.current,resources:runtime.resources,max_resources:runtime.maxResources,
      active_effects:runtime.activeEffects,inventory_items:runtimeInventoryPayload(runtime),equipment:runtime.equipment,
      turn_state:turn,runtime_revision:Number(owner.runtime_revision)+1};
  };
  return {status:'ready' as const,contentManifestHash:after.contentManifestHash,
    previousPatch:patchFor(before,character),patch:patchFor(after,candidate),events:[],
    trace:{inventoryBatch:1}};
}

import type {ForgeCharacter} from '../character/types';
import {combatActorDisplayName} from '../character/familiarLabels';
import {readSheetCanonicalWorld, SHEET_CANONICAL_WORLD_KEY, type SheetCanonicalWorldEnvelope} from '../character/sheetCanonicalWorld';
import {activeConditionsOf} from '../engine/circumstances';
import {prepareRoguelikeCombatParticipant, type FrozenCombatCatalog} from '../roguelike/combatCatalog';
import {createRoguelikeCombatRandom} from '../roguelike/combatWorker';
import {canonicalSha256Sync,canonicalStringify} from '../rules-core/determinism';
import type {ActorState, RuleActionDefinition, WorldState} from '../rules-core/domain';
import {familiarDropsToZeroHp,startFamiliarTurn,startOwnerTurnForFamiliar} from '../rules-core/findFamiliar';
import {rollFamiliarInitiative} from '../rules-core/familiarRuntime';
import {evolve} from '../rules-core/reducer';
import {migrateWorldState} from '../rules-core/worldMigration';
import {compileOwnedSummon, ownedSummonExpired} from '../solo-combat/ownedSummons';

type SheetRuntime = ActorState['runtime'];
type Snapshot = {
  key:string; round:number; removed?:boolean; hp?:number; temp?:number;
  activeEffects?:SheetRuntime['activeEffects']; initiative?:number; firstTurn?:boolean; ownerTurn?:boolean;
  before?:{kind:string;name:string;ac:number;duration:string;rounds?:number;maxHp:number;hp:number;temp:number;activeEffects:SheetRuntime['activeEffects']};
};
type Party = {
  seed:string; round:number; previous:Snapshot[];
  hp:number; activeEffects?:SheetRuntime['activeEffects'];
};

function companionKey(actor: ActorState):string {
  const identity = actor.ownedSummon
    ? [actor.id,actor.ownedSummon.createdAtWorldRevision,actor.ownedSummon.sourceActionId]
    : [actor.id,actor.familiarMetadata?.summoningActionId,actor.familiarState?.form.id];
  return canonicalSha256Sync(identity).slice(7);
}

/** Convert the locked sheet to a public projection. The board may update a
 * companion's runtime but cannot supply an actor, owner, level, or duration. */
export function projectEncounterSummons(source:WorldState, ownerId:string, input:Party, actions:readonly RuleActionDefinition[]) {
  let world=structuredClone(source);
  const owner=world.actors[ownerId];
  if (!owner || world.scene.mode!=='exploration' || world.pendingResolution) throw Error('Unresolved sheet scene');
  const previous = new Map((input.previous??[]).map(row=>[row.key,row]));
  const rng = createRoguelikeCombatRandom(input.seed,0);
  const companions=[];
  let changed=false;
  for (const actor of Object.values(world.actors)) {
    const owned=actor.ownedSummon;
    const familiar=actor.familiarState;
    if (actor.kind!=='summonedActor' || (owned?.ownerActorId??familiar?.ownerActorId)!==ownerId) continue;
    if (actor.controllerId!==owner.controllerId || (owned && familiar)) throw Error('Ambiguous summon ownership');
    if (familiar && familiar.presence!=='present') continue;
    const key=companionKey(actor);
    const old=previous.get(key);
    const hp=actor.runtime.hp;
    if(old?.before) {
      const before=old.before;
      if (before.kind!==(owned?'spell':'familiar') || before.ac!==actor.ac || before.name!==combatActorDisplayName(actor)
        || before.maxHp!==hp.max || before.duration!==(owned?.duration.type??'familiar')
        || (owned?.duration.type==='rounds'&&owned.duration.expiresAfterRound!==before.rounds)
        || before.hp!==hp.current || before.temp!==hp.temp
        || canonicalStringify(before.activeEffects)!==canonicalStringify(actor.runtime.activeEffects)) {
        throw Error('A sheet cannot overwrite a delegated summon');
      }
    }
    if (old?.hp!==undefined) hp.current=old.hp;
    if (old?.temp!==undefined) hp.temp=old.temp;
    if (old?.activeEffects) actor.runtime.activeEffects=old.activeEffects;
    if (![hp.current,hp.max,hp.temp].every(n=>Number.isSafeInteger(n)&&n>=0) || hp.current>hp.max) throw Error('Invalid summon health');
    if (old?.hp!==undefined || old?.temp!==undefined || old?.activeEffects) changed=true;
    let rounds:number|undefined;
    let initiative:number|undefined;
    let modifier:number|undefined;
    if (owned) {
      const elapsed=old ? Math.max(0,input.round-old.round) : 0;
      const duration=owned.duration;
      const concentration=world.concentrations[ownerId];
      const disabled=input.hp<=0 || activeConditionsOf({...owner.runtime,activeEffects:input.activeEffects??[]}).has('incapacitated');
      if (duration.type==='concentration' && concentration?.actionId===owned.sourceActionId && (disabled || old?.removed || !hp.current)) {
        if(concentration.effectLinks.length) throw Error('Resolve linked concentration on the sheet first');
        world=evolve(world,{type:'ConcentrationCleared',sourceActorId:ownerId,concentrationId:concentration.id,reason:disabled?'incapacitated':'manual'});
        changed=true;
      }
      if (old?.removed || ownedSummonExpired(world,actor,elapsed+1)) {
        delete world.actors[actor.id];changed=true;continue;
      }
      if (!old) {
        const action=actions.find(candidate=>candidate.id===owned.sourceActionId);
        const level=actor.character.level;
        if(!action || !Number.isInteger(level) || level<0 || level>9 || (action.kind==='spell'&&level<action.spell.level))
          throw Error('Missing summon source');
        const compiled=compileOwnedSummon({world,ownerActorId:ownerId,action,castLevel:level});
        if (!compiled || compiled.actor.id!==actor.id || compiled.actor.ac!==actor.ac || compiled.actor.name!==actor.name
          || compiled.actor.runtime.hp.max!==hp.max || compiled.actor.ownedSummon?.duration.type!==duration.type
          || (duration.type==='rounds' && (compiled.actor.ownedSummon.duration.type!=='rounds'
            || duration.expiresAfterRound>compiled.actor.ownedSummon.duration.expiresAfterRound))) throw Error('Invalid summon profile');
      }
      if(duration.type==='rounds'){
        duration.expiresAfterRound-=elapsed;
        rounds=duration.expiresAfterRound;
        if(elapsed) changed=true;
      }
    } else if (familiar && actor.familiarMetadata) {
      if (old?.removed || hp.current===0) {
        hp.current=0;
        const vanished=familiarDropsToZeroHp(familiar);
        world=evolve(world,{type:'FamiliarStateChanged',ownerActorId:ownerId,familiarActorId:actor.id,
          familiar:vanished.familiar!,reason:'zero_hp',droppedItemIds:vanished.droppedItemIds});
        changed=true;continue;
      }
      modifier=actor.familiarMetadata.initiativeModifier;
      initiative=old?.initiative;
      if (initiative===undefined) {
        const rolled=rollFamiliarInitiative({familiar,rng:rng.rng,modifier});
        world=evolve(world,{type:'FamiliarStateChanged',ownerActorId:ownerId,familiarActorId:actor.id,familiar:rolled,reason:'initiative_rolled'});
        initiative=rolled.initiative.total!;
        changed=true;
      } else if (old?.firstTurn && !familiar.reactionAvailable) {
        const refreshed=startFamiliarTurn({familiar,familiarActorId:actor.id});
        world=evolve(world,{type:'FamiliarStateChanged',ownerActorId:ownerId,familiarActorId:actor.id,familiar:refreshed,reason:'turn_started'});
        changed=true;
      } else if (old?.ownerTurn && familiar.sharedSenses) {
        const refreshed=startOwnerTurnForFamiliar({familiar,ownerActorId:ownerId,ownerTurn:familiar.sharedSenses.expiresAtOwnerTurnStart});
        world=evolve(world,{type:'FamiliarStateChanged',ownerActorId:ownerId,familiarActorId:actor.id,familiar:refreshed,reason:'shared_senses_ended'});
        changed=true;
      }
    } else continue;
    companions.push({key,name:combatActorDisplayName(actor),ac:actor.ac,hp:hp.current,maxHp:hp.max,temp:hp.temp,
      activeEffects:actor.runtime.activeEffects,kind:familiar?'familiar':'spell',duration:owned?.duration.type??'familiar',rounds,initiative,modifier});
  }
  if(companions.length>16)throw Error('Too many summoned actors');
  return {companions, updated:changed?migrateWorldState(world):undefined};
}

export async function reconcileEncounterCompanions(input:Party & {
  character:ForgeCharacter; catalog:FrozenCombatCatalog; basicActionIds?:string[]; catalogProjectionVersion?:number;
}) {
  const ownerId=input.character.id;
  const envelope=input.character.turn_state?.[SHEET_CANONICAL_WORLD_KEY] as SheetCanonicalWorldEnvelope;
  const stored=readSheetCanonicalWorld(input.character.turn_state,ownerId,envelope.rulesetContentHash);
  if (!stored) throw Error('Missing sheet world');
  const needsActions = Object.values(stored.actors).some(actor=>actor.ownedSummon?.ownerActorId===ownerId
    && !input.previous?.some(old=>old.key===companionKey(actor)));
  const prepared=needsActions ? await prepareRoguelikeCombatParticipant(input.character,input.catalog,input.basicActionIds??[],
    {linkedEncounter:true,consumedCatalog:input.catalogProjectionVersion===1}) : undefined;
  if(prepared?.status==='needs_content')return prepared;
  const result=projectEncounterSummons(stored,ownerId,input,prepared?.participant.canonical.actions??[]);
  return {status:'ready',public:{companions:result.companions},patch:result.updated?{world:result.updated}:{},
    ...(prepared?{catalogSelection:prepared.catalogSelection,contentManifestHash:prepared.contentManifestHash}:{})};
}

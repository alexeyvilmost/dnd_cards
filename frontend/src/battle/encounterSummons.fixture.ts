import {createWorld,type ActorState} from '../rules-core/domain';
import {castFindFamiliar} from '../rules-core/findFamiliar';
import {materializeCanonicalFamiliarActor} from '../rules-core/familiarRuntime';

export function familiarWorld(id:string, formId='owl') {
  const owner:ActorState={
    id,name:'Призыватель',kind:'playerCharacter',controllerId:'character-sheet:'+id,
    capabilities:{actionIds:['spell:familiar']},
    character:{abilityMods:{str:0,dex:1,con:1,int:3,wis:1,cha:0},profBonus:2,level:1},
    runtime:{hp:{current:8,max:8,temp:0},resources:{},maxResources:{},equipment:{},inventory:[],activeEffects:[]},
    lifecycle:{status:'alive'}, attackProfile:{attacksPerAction:1,size:2,reachFt:5,graspingParts:['main_hand'],sourceEntityIds:['system:attack-action']},
  };
  const familiar=castFindFamiliar({
    familiarActorId:id+':familiar',ownerActorId:id,policy:{kind:'base',sourceEntityId:'spell:familiar'},
    method:'ritual',formId,spiritType:'fey',resources:{level1SpellSlots:1,incenseGp:10},
    incenseOfferingGp:10,materialCostGp:10,baseCastingTimeSeconds:3600,
    mechanicsPolicy:{connectionRangeFt:100,reappearRangeFt:30,ritualCastingAddedSeconds:600},existingFamiliar:null,
  }).familiar;
  const actor=materializeCanonicalFamiliarActor({familiar,owner,summoningActionId:'spell:familiar'});
  return createWorld({
    id:'character-sheet:'+id+':world',actors:[owner,actor],
    ruleset:{systemId:'dnd5e-2024',releaseId:'familiar-test',contentHash:'familiar-hash',errataVersion:'2024'},
  });
}

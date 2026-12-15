import { useEntityRef } from '../components/EntityRefRegistry';
import SheetActionLine from '../components/SheetActionLine';
import type { PaperLibraryEntity } from '../paper-sheet/references';
import type { Action, PassiveEffect, Spell } from '../types';
import { useSiteSettings } from '../settings';

/** The same row/icon and preview as the character sheet; no alternate entity skin. */
export default function HandoutSourceChoice({ entity: ref, select }: { entity: PaperLibraryEntity; select: () => void }) {
  const { entity,loading,error }=useEntityRef(ref.type,ref.id);
  const {entityDisplay}=useSiteSettings();
  const kind=ref.type==='spell'?'spells':ref.type==='effect'?'effects':'actions';
  const data=entity as unknown as Record<string,unknown>|null;
  return <SheetActionLine name={ref.name} imageUrl={typeof data?.image_url==='string'?data.image_url:''}
    description={typeof data?.description==='string'?data.description:''}
    variant={entityDisplay[kind]} disabled={loading||!!error} disabledTitle={loading?'Загрузка сущности':error?'Не удалось загрузить сущность':undefined}
    actionRef={ref.type==='action'&&entity?entity as Action:undefined}
    spellRef={ref.type==='spell'&&entity?entity as Spell:undefined}
    effectRef={ref.type==='effect'&&entity?entity as PassiveEffect:undefined}
    onActivate={select}/>;
}

import { describe, expect, it } from 'vitest';
import { backPlacement, block, cardWidth, compactPrintLayout, DEFAULT_PRINT, handoutFromEntity, isHandoutDocument, newHandout, packHandouts, restorePrintSettings, smallCardGrid } from './model';

describe('printable handout documents',()=>{
  it('keeps all labels editable and preserves the site formatting without interpreting rules',()=>{
    const action={id:'action-1',name:'Астральный рывок',description:'**Рывок** *вперёд* __без риска__ [fire]огонь[/fire] {fire}',detailed_description:'[[Опрокинутый|effect:condition-prone]]',distance:'30 футов',resource:'bonus_action',image_url:'/images/dash.png'};
    const spell={id:'spell-2',name:'Ареал надежды',description:'**Преимущество**\nБольше лечения',casting_time:'Действие',duration:'1 минута',concentration:true,component_verbal:true,upcast_description:'Дополнительная цель',level:3};
    const a=handoutFromEntity('actions',action),s=handoutFromEntity('spells',spell);
    expect(a.front.some(b=>b.text===action.description)).toBe(true);expect(a.front.some(b=>b.text===action.detailed_description)).toBe(true);
    expect(a.imageUrl).toBe(action.image_url);expect(a.source?.id).toBe(action.id);
    expect(JSON.stringify(s.front)).toContain('Концентрация');expect(JSON.stringify(s.front)).toContain('Дополнительная цель');
    a.category='';a.frontHeading='**Мой заголовок**';a.backFooter='Без бренда';a.backName='Другое имя';
    expect(isHandoutDocument(JSON.parse(JSON.stringify(a)))).toBe(true);expect(action.name).toBe('Астральный рывок');
    expect(isHandoutDocument(s)).toBe(true);
  });
  it('imports effects without dropping condition or detailed descriptions',()=>{
    const d=handoutFromEntity('effects',{id:'ward',name:'Стальной страж',description:'Снижает урон',condition_description:'При попадании',detailed_description:'До начала следующего хода'});
    expect(JSON.stringify(d.front)).toContain('При попадании');expect(JSON.stringify(d.front)).toContain('До начала следующего хода');
  });
  it('rejects invalid imported shapes, hidden continuation, unsafe images and invalid style',()=>{
    const d=newHandout();expect(isHandoutDocument(d)).toBe(true);
    for(const bad of [{...d,format:'XL'},{...d,back:[block('Забытый текст','Правило')]},{...d,front:null},{...d,style:{...d.style,fontSize:0}},{...d,imageUrl:'javascript:alert(1)'},{...d,imageUrl:'data:image/svg+xml,<svg/>'},{...d,front:[null]}])expect(isHandoutDocument(bad)).toBe(false);
  });
  it('round-trips custom print labels and block presentation while retaining legacy documents',()=>{
    const d=newHandout();
    d.frontLabel='Моя памятка';d.sizeLabel='';d.backHeading='Другая сторона';d.backNote='Ресурс: ____';
    d.front[0].kind='callout';d.style.backFontSize=8;d.style.backInk='#eeddcc';
    expect(isHandoutDocument(JSON.parse(JSON.stringify(d)))).toBe(true);
    expect(isHandoutDocument({...d,front:[{...d.front[0],kind:'script'}]})).toBe(false);
    expect(isHandoutDocument({...d,style:{...d.style,backFontSize:0}})).toBe(false);
    expect(isHandoutDocument({...d,frontLabel:{text:'bad'}})).toBe(false);
  });
  it('round-trips independent cover caption sizes and accepts older documents without them',()=>{
    for(const name of ['Удар Афины','Воплощение силы']){
      const d=newHandout();d.name=name;
      d.style.backCategorySize=9;d.style.backFooterSize=10;
      expect(isHandoutDocument(JSON.parse(JSON.stringify(d)))).toBe(true);
      const legacy={...d,style:{...d.style}};delete legacy.style.backCategorySize;delete legacy.style.backFooterSize;
      expect(isHandoutDocument(legacy)).toBe(true);
      for(const key of ['backCategorySize','backFooterSize']){
        for(const value of [null,0,4.9,14.1,'8',NaN,Infinity])expect(isHandoutDocument({...d,style:{...d.style,[key]:value}})).toBe(false);
      }
    }
  });
});
describe('duplex A4 imposition',()=>{
  it('fits sixteen full-size small cards in four rows and columns with non-overlapping bleeds',()=>{
    const placements=packHandouts([{id:'first',format:'S',copies:15},{id:'different',format:'S',copies:2}],DEFAULT_PRINT);
    const first=placements.filter(p=>p.page===0);
    expect(first).toHaveLength(16);expect(placements[16].page).toBe(1);
    expect(smallCardGrid(DEFAULT_PRINT)).toEqual({columns:4,rows:4,count:16});
    expect(new Set(first.map(p=>p.x)).size).toBe(4);expect(new Set(first.map(p=>p.y)).size).toBe(4);
    for(const p of first){
      expect(p.w).toBe(cardWidth('S'));expect(p.h).toBe(66);
      expect(p.x-DEFAULT_PRINT.bleedMm).toBeGreaterThanOrEqual(8);expect(p.y-DEFAULT_PRINT.bleedMm).toBeGreaterThanOrEqual(8);
      expect(p.x+p.w+DEFAULT_PRINT.bleedMm).toBeLessThanOrEqual(202);expect(p.y+p.h+DEFAULT_PRINT.bleedMm).toBeLessThanOrEqual(289);
      const back=backPlacement(p,DEFAULT_PRINT);
      expect(back.x+p.x+p.w).toBeCloseTo(210);expect(back.y).toBe(p.y);
      for(const other of first.filter(o=>o!==p)){
        const dx=Math.max(p.x,other.x)-Math.min(p.x,other.x);
        const dy=Math.max(p.y,other.y)-Math.min(p.y,other.y);
        expect(dx>=p.w+2*DEFAULT_PRINT.bleedMm+DEFAULT_PRINT.gapMm-.001||dy>=p.h+2*DEFAULT_PRINT.bleedMm+DEFAULT_PRINT.gapMm-.001).toBe(true);
      }
    }
    for(const format of ['M','L'] as const){
      const wide=packHandouts([{id:format,format,copies:9}],DEFAULT_PRINT);
      expect(wide.filter(p=>p.page===0)).toHaveLength(8);expect(wide[8].page).toBe(1);
      expect(wide[0].w).toBe(cardWidth(format));
    }
  });
  it('upgrades the previous default once without losing custom fields or printer offsets',()=>{
    const legacy={bleedMm:2,gapMm:1,marginMm:8,offsetX:1.25,offsetY:-.75,cropMarks:false};
    const upgraded=restorePrintSettings(legacy);
    expect(upgraded).toEqual({...DEFAULT_PRINT,offsetX:1.25,offsetY:-.75,cropMarks:false});
    const custom={...legacy,marginMm:12};expect(restorePrintSettings(custom)).toEqual({...custom,layoutVersion:2});
    const deliberatelyWider={...legacy,layoutVersion:2 as const};expect(restorePrintSettings(deliberatelyWider)).toEqual(deliberatelyWider);
    expect(compactPrintLayout(custom)).toEqual(upgraded);
    expect(smallCardGrid(deliberatelyWider).count).toBe(9);
    expect(restorePrintSettings({cropMarks:true})).toEqual(DEFAULT_PRINT);
  });
  it('matches item sizes and preserves margins, bleed envelopes and mirrored partners over many mixed pages',()=>{
    expect(cardWidth('S')).toBeCloseTo(46.666667);expect(cardWidth('M')).toBeCloseTo(93.333333);expect(cardWidth('L')).toBe(cardWidth('M'));
    for(const bleedMm of [0,2,4]){
      const settings={...DEFAULT_PRINT,bleedMm,offsetX:1.5,offsetY:-1};
      const p=packHandouts([{id:'small',format:'S',copies:37},{id:'medium',format:'M',copies:11},{id:'large',format:'L',copies:9}],settings);
      expect(p).toHaveLength(57);expect(p.at(-1)!.page).toBeGreaterThan(0);
      for(const a of p){
        expect(a.x-bleedMm).toBeGreaterThanOrEqual(settings.marginMm-.001);expect(a.y-bleedMm).toBeGreaterThanOrEqual(settings.marginMm-.001);
        expect(a.x+a.w+bleedMm).toBeLessThanOrEqual(210-settings.marginMm+.001);expect(a.y+a.h+bleedMm).toBeLessThanOrEqual(297-settings.marginMm+.001);
        const back=backPlacement(a,settings);expect(back.x+a.x+a.w).toBeCloseTo(211.5);expect(back.y).toBe(a.y-1);
        for(const other of p.filter(o=>o.page===a.page&&o!==a)){
          const overlapsX=a.x-bleedMm<other.x+other.w+bleedMm-.001&&other.x-bleedMm<a.x+a.w+bleedMm-.001;
          const overlapsY=a.y-bleedMm<other.y+other.h+bleedMm-.001&&other.y-bleedMm<a.y+a.h+bleedMm-.001;
          expect(overlapsX&&overlapsY).toBe(false);
        }
      }
    }
  });
  it('rejects unbounded copies and invalid printer adjustments',()=>{
    expect(()=>packHandouts([{id:'a',format:'S',copies:NaN}],DEFAULT_PRINT)).toThrow();
    expect(()=>packHandouts([{id:'a',format:'M',copies:1}],{...DEFAULT_PRINT,offsetX:100})).toThrow();
    expect(()=>packHandouts(Array.from({length:5},(_,i)=>({id:String(i),format:'M' as const,copies:50})),DEFAULT_PRINT)).toThrow();
  });
});

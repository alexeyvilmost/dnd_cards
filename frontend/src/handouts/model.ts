import { ACTION_RESOURCE_OPTIONS, ACTION_RECHARGE_OPTIONS, getSpellLevelLabel } from '../types';
import { describeMechanics } from '../engine/describeMechanics';
import { newRequestId } from '../api/requestId';

export type HandoutFormat = 'S' | 'M' | 'L';
export type HandoutSourceKind = 'spells' | 'actions' | 'effects';
export interface HandoutBlock { id: string; heading: string; text: string; kind?: 'text' | 'summary' | 'callout' }
export interface HandoutStyle {
  fontSize: number; titleSize: number; smallSize: number; safeMm: number;
  lineHeight: number; blockGap: number; imageScale: number;
  paper: string; ink: string; edge: string; night: string; gold: string;
  backInk?: string;
  backFontSize?: number;
  backCategorySize?: number;
  backFooterSize?: number;
  font: 'serif' | 'sans' | 'hand'; align: 'left' | 'center' | 'justify';
}
export interface HandoutDocument {
  version: 1; name: string; format: HandoutFormat;
  frontHeading: string; frontFooter: string; category: string; backName: string; backFooter: string;
  frontLabel?: string; sizeLabel?: string; backHeading?: string; backNote?: string;
  imageUrl: string; front: HandoutBlock[]; back: HandoutBlock[];
  source?: { kind: HandoutSourceKind; id: string; name: string };
  style: HandoutStyle;
}
export interface HandoutRecord {
  id: string; owner_id: string; name: string; public: boolean; revision: number;
  document: HandoutDocument; updated_at?: string;
}
export const handoutDisplayName = (row: HandoutRecord) => row.document.backName.trim() || row.name;
export const FORMAT_LABELS = { S: 'Малая · предмет', M: 'Средняя · расширенный предмет', L: 'Большая · две стороны' };
export const DEFAULT_BACK_CATEGORY_SIZE = 7.5;
export const DEFAULT_BACK_FOOTER_SIZE = 8;
export const CARD_HEIGHT = 66;
export const cardWidth = (format: HandoutFormat) => format === 'S' ? 140 / 3 : 280 / 3;
export const block = (heading = '', text = ''): HandoutBlock => ({ id: newRequestId(), heading, text });
export const handoutFrontLabel = (d: HandoutDocument) => d.frontLabel ?? (d.format === 'L' ? 'Продолжение на обороте →' : 'ПАМЯТКА ДЛЯ СТОЛА');
export const handoutBlockKind = (b: HandoutBlock, index: number, count: number, side: 'front' | 'back') => b.kind ?? (side === 'front' && index === 0 && count > 1 && !b.heading ? 'summary' : 'text');
export function newHandout(): HandoutDocument {
  return {
    version: 1, name: 'Новая раздатка', format: 'S', frontHeading: '', frontFooter: '', backHeading: 'Продолжение',
    category: 'Способность', backName: 'Новая раздатка', backFooter: 'Bag of Holding', imageUrl: '',
    front: [block('Эффект', '')], back: [],
    style: { fontSize: 9, titleSize: 10.5, smallSize: 6.1, safeMm: 4, lineHeight: 1.19, blockGap: 1.15,
      imageScale: 82, paper: '#f4e7c8', ink: '#3d2c1f', edge: '#765033', night: '#211e19', gold: '#d0ae62', backInk: '#f1e4c3', backFontSize:8.5, backCategorySize:DEFAULT_BACK_CATEGORY_SIZE, backFooterSize:DEFAULT_BACK_FOOTER_SIZE, font: 'sans', align: 'left' },
  };
}
export function safeImageUrl(url: string): boolean {
  return !url || /^(https?:\/\/|\/(?!\/)|data:image\/(png|jpeg|webp);base64,)/.test(url);
}
const finiteRange = (v: unknown, min: number, max: number) => typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;
export function isHandoutDocument(raw: unknown): raw is HandoutDocument {
  if (!raw || typeof raw !== 'object') return false;
  const d = raw as HandoutDocument;
  if (d.version !== 1 || !['S','M','L'].includes(d.format) || typeof d.name !== 'string' || !d.name.trim() || d.name.length > 300) return false;
  if (['frontHeading','frontFooter','category','backName','backFooter','imageUrl'].some(key => typeof d[key as keyof HandoutDocument] !== 'string')) return false;
  if (['frontLabel','sizeLabel','backHeading','backNote'].some(key => d[key as keyof HandoutDocument] !== undefined && typeof d[key as keyof HandoutDocument] !== 'string')) return false;
  if (!safeImageUrl(d.imageUrl) || !Array.isArray(d.front) || !Array.isArray(d.back) || (d.format !== 'L' && d.back.length > 0)) return false;
  for (const blocks of [d.front,d.back]) {
    if (blocks.length > 30 || new Set(blocks.map(b => b?.id)).size !== blocks.length || blocks.some(b => !b || typeof b.id !== 'string' || !b.id || typeof b.heading !== 'string' || typeof b.text !== 'string' || b.text.length > 80000 || b.heading.length > 4000 || (b.kind !== undefined && !['text','summary','callout'].includes(b.kind)))) return false;
  }
  const s = d.style;
  return !!s && finiteRange(s.fontSize,7,18) && finiteRange(s.titleSize,8,26) && finiteRange(s.smallSize,5,12)
    && finiteRange(s.safeMm,2,8) && finiteRange(s.lineHeight,1,1.8) && finiteRange(s.blockGap,0,6) && finiteRange(s.imageScale,20,100)
    && ['serif','sans','hand'].includes(s.font) && ['left','center','justify'].includes(s.align)
    && [s.paper,s.ink,s.edge,s.night,s.gold].every(c => typeof c === 'string' && /^#[\da-f]{6}$/i.test(c))
    && (s.backInk === undefined || (typeof s.backInk === 'string' && /^#[\da-f]{6}$/i.test(s.backInk)))
    && (s.backFontSize === undefined || finiteRange(s.backFontSize,7,18))
    && (s.backCategorySize === undefined || finiteRange(s.backCategorySize,5,14))
    && (s.backFooterSize === undefined || finiteRange(s.backFooterSize,5,14))
    && (!d.source || (['spells','actions','effects'].includes(d.source.kind) && typeof d.source.id === 'string' && typeof d.source.name === 'string'));
}
const text = (v: unknown) => typeof v === 'string' ? v : '';
export function handoutFromEntity(kind: HandoutSourceKind, entity: Record<string, unknown>): HandoutDocument {
  const d = newHandout();
  d.name = text(entity.name) || 'Без названия'; d.backName = d.name;
  d.imageUrl = text(entity.image_url || entity.image_cloudinary_url);
  d.source = { kind, id: text(entity.id), name: d.name };
  d.category = kind === 'spells' ? getSpellLevelLabel(Number(entity.level) || 0) : kind === 'actions' ? 'Действие' : 'Эффект';
  d.front = [];
  const stats: string[] = [];
  for (const [key,label] of Object.entries({ casting_time:'Время', range:'Дистанция', distance:'Дистанция', area:'Область', duration:'Длительность', condition_description:'Условие', material_text:'Материал' })) {
    if (text(entity[key])) stats.push(`**${label}:** ${text(entity[key])}`);
  }
  if (kind === 'spells') {
    const components = [entity.component_verbal && 'В',entity.component_somatic && 'С',entity.component_material && 'М'].filter(Boolean);
    if (components.length) stats.push(`**Компоненты:** ${components.join(', ')}`);
    if (entity.concentration) stats.push('**Концентрация**'); if (entity.ritual) stats.push('**Ритуал**');
  }
  if (kind === 'actions') {
    const cost = ACTION_RESOURCE_OPTIONS.find(o => o.value === entity.resource)?.label;
    const recharge = ACTION_RECHARGE_OPTIONS.find(o => o.value === entity.recharge)?.label;
    if (cost) stats.push(`**Стоимость:** ${cost}`);
    if (recharge) stats.push(`**Восстановление:** ${entity.recharge_custom || recharge}`);
  }
  if (stats.length) d.front.push({...block('',stats.join('\n')),kind:'summary'});
  if (text(entity.description)) d.front.push(block('Эффект',text(entity.description)));
  for (const [key,label] of Object.entries({ detailed_description:'Подробности', save_outcome:'Спасбросок', upcast_description:'На высших уровнях' })) {
    if (text(entity[key])) d.front.push(block(label,text(entity[key])));
  }
  const mechanics=describeMechanics(entity.mechanics as Record<string,unknown>|null|undefined);
  const mechanicalText=[mechanics.summary,...mechanics.details].filter(Boolean).join('\n');
  if(mechanicalText&&!d.front.some(b=>b.text===mechanicalText))d.front.push(block('Механика',mechanicalText));
  if (!d.front.length) d.front.push(block());
  d.format = entity.is_extended || JSON.stringify(d.front).length > 650 ? 'M' : 'S';
  if(d.format==='M')d.style.titleSize=13;
  return d;
}

export interface PrintSettings { bleedMm: number; gapMm: number; marginMm: number; offsetX: number; offsetY: number; cropMarks: boolean; layoutVersion?: 2 }
export const DEFAULT_PRINT: PrintSettings = { bleedMm: .5, gapMm: 1, marginMm: 8, offsetX: 0, offsetY: 0, cropMarks: true, layoutVersion: 2 };
export const compactPrintLayout = (settings: PrintSettings): PrintSettings => ({ ...settings,
  bleedMm: DEFAULT_PRINT.bleedMm, gapMm: DEFAULT_PRINT.gapMm, marginMm: DEFAULT_PRINT.marginMm, layoutVersion: 2,
});
export function restorePrintSettings(raw: unknown): PrintSettings {
  try {
    const saved = raw as PrintSettings | null;
    if (saved && typeof saved.cropMarks === 'boolean') {
      packHandouts([], saved);
      // Upgrade the old default once; retain deliberate custom fields and printer calibration.
      if (saved.layoutVersion !== 2 && saved.bleedMm === 2 && saved.gapMm === 1 && saved.marginMm === 8) return compactPrintLayout(saved);
      return { ...saved, layoutVersion: 2 };
    }
  } catch { /* Invalid or older incomplete settings use the current defaults. */ }
  return { ...DEFAULT_PRINT };
}
export interface Placement { id: string; page: number; x: number; y: number; w: number; h: number }
export function packHandouts(cards: { id: string; format: HandoutFormat; copies: number }[], settings: PrintSettings): Placement[] {
  const {bleedMm:b,gapMm:g,marginMm:m} = settings;
  if (![b,g,m,settings.offsetX,settings.offsetY].every(Number.isFinite) || b<0 || b>4 || g<0 || g>8 || m<6 || m>20 || Math.abs(settings.offsetX)>3 || Math.abs(settings.offsetY)>3) throw new Error('Проверьте поля и смещение печати.');
  const result: Placement[] = []; let x=m+b,y=m+b,page=0;
  for (const card of cards) {
    if (!['S','M','L'].includes(card.format) || !Number.isInteger(card.copies) || card.copies<1 || card.copies>50) throw new Error('Количество копий: от 1 до 50.');
    const w=cardWidth(card.format),h=CARD_HEIGHT;
    for(let i=0;i<card.copies;i++) {
      if(result.length>=200) throw new Error('Не больше 200 карточек в одном PDF.');
      if(x+w+b>210-m+.001) {x=m+b;y+=h+2*b+g;}
      if(y+h+b>297-m+.001) {x=m+b;y=m+b;page++;}
      result.push({id:card.id,page,x,y,w,h}); x+=w+2*b+g;
    }
  }
  return result;
}
export const backPlacement = (p: Placement, settings: PrintSettings): Placement => ({...p,x:210-p.x-p.w+settings.offsetX,y:p.y+settings.offsetY});
export function smallCardGrid(settings: PrintSettings) {
  const firstPage = packHandouts([{ id: 'capacity', format: 'S', copies: 50 }], settings).filter(p => p.page === 0);
  return { columns: new Set(firstPage.map(p => p.x)).size, rows: new Set(firstPage.map(p => p.y)).size, count: firstPage.length };
}

import { useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { ListChecks, X } from 'lucide-react';
import { toPng } from 'html-to-image';
import { jsPDF } from 'jspdf';
import { getCardCaptureOptions, waitForCardFonts, waitForCardImages } from '../utils/exportFonts';
import HandoutCard, { handoutOverflows } from './HandoutCard';
import { backPlacement, DEFAULT_PRINT, compactPrintLayout, packHandouts, restorePrintSettings, smallCardGrid, type HandoutDocument, type PrintSettings } from './model';

export function downloadHandoutJson(document: HandoutDocument) {
  const url=URL.createObjectURL(new Blob([JSON.stringify(document,null,2)],{type:'application/json'}));
  const a=window.document.createElement('a');a.href=url;a.download=`${document.name.replace(/[<>:"/\\|?*]/g,'-')}.handout.json`;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
export interface PrintCard { id: string; document: HandoutDocument; name?: string }
type Copies = Record<string, number>;
type Props = {
  cards: PrintCard[];
  copies?: Copies;
  setCopies?: Dispatch<SetStateAction<Copies>>;
  onExclude?: (id: string) => void;
};

async function checkFaces(root: HTMLElement) {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      Promise.all([waitForCardFonts(), waitForCardImages(root)]),
      new Promise<never>((_, reject) => {
        timeout = setTimeout(() => reject(new Error('Шрифты или изображения не успели загрузиться. Проверьте соединение и повторите проверку.')), 20000);
      }),
    ]);
  } finally { clearTimeout(timeout); }
  const nodes = [...root.querySelectorAll<HTMLElement>('[data-capture]')];
  const issues: string[] = [];
  for (const node of nodes) {
    const face = `«${node.dataset.name}» · ${node.dataset.side === 'front' ? 'лицо' : 'оборот'}`;
    if (handoutOverflows(node)) issues.push(`${face} — текст не помещается. Измените формат, шрифт или распределение блоков.`);
    if ([...node.querySelectorAll('img')].some(img => !img.complete || !img.naturalWidth)) {
      issues.push(`${face} — изображение не загрузилось.`);
    }
  }
  return { nodes, issues };
}
const numericFields: {key:keyof PrintSettings;label:string;min:number;max:number;step:number}[] = [
  {key:'bleedMm',label:'Вылет фона за рез, мм',min:0,max:4,step:.5},
  {key:'gapMm',label:'Зазор между вылетами, мм',min:0,max:8,step:.5},
  {key:'marginMm',label:'Поле листа, мм',min:6,max:20,step:1},
  {key:'offsetX',label:'Сдвиг оборота по X, мм',min:-3,max:3,step:.25},
  {key:'offsetY',label:'Сдвиг оборота по Y, мм',min:-3,max:3,step:.25},
];
function readPrintSettings():PrintSettings {
  try {
    return restorePrintSettings(JSON.parse(localStorage.getItem('handouts.print-settings')||'null'));
  }catch{/* Use safe defaults for unavailable storage or older invalid settings. */}
  return DEFAULT_PRINT;
}
export default function HandoutExport({ cards, copies: providedCopies, setCopies: updateCopies, onExclude }: Props) {
  const [settings,setSettings]=useState(readPrintSettings);
  const [localCopies,setLocalCopies]=useState<Copies>({});
  const copies = providedCopies ?? localCopies, setCopies = updateCopies ?? setLocalCopies;
  const [side,setSide]=useState<'front'|'back'>('front');
  const [page,setPage]=useState(0);
  const [busy,setBusy]=useState<'check' | 'export' | null>(null);
  const [status,setStatus]=useState('');
  const [error,setError]=useState('');
  const [issues,setIssues]=useState<string[]>([]);
  const capture=useRef<HTMLDivElement>(null);
  const packed=useMemo(()=>{
    try{return {placements:packHandouts(cards.map(c=>({id:c.id,format:c.document.format,copies:copies[c.id]??1})),settings),grid:smallCardGrid(settings),error:''};}
    catch(cause){return {placements:[],grid:null,error:(cause as Error).message};}
  },[cards,copies,settings]);
  useEffect(()=>{if(!packed.error)try{localStorage.setItem('handouts.print-settings',JSON.stringify(settings));}catch{/* Export works without saved printer calibration. */}},[settings,packed.error]);
  const pages=Math.max(1,...packed.placements.map(p=>p.page+1));
  const currentPage=Math.min(page,pages-1);
  useEffect(() => { setIssues([]); setError(''); setStatus(''); }, [copies, settings, cards]);
  const prepare=async(mode: 'check' | 'export')=>{
    if (!capture.current || busy) return;
    setBusy(mode);setError('');setIssues([]);setStatus('Проверяем обе стороны каждой раздатки…');
    try {
      if(packed.error)throw new Error(packed.error);
      const { nodes, issues } = await checkFaces(capture.current);
      if (!capture.current) return;
      if (issues.length) { setIssues(issues); setStatus(''); return; }
      if (mode === 'check') {
        setStatus(`Проверено сторон — ${nodes.length}. Текст помещается, все изображения загружены.`);
        return;
      }
      const images=new Map<string,string>();
      for(let i=0;i<nodes.length;i++) {
        if (!capture.current) return;
        const node=nodes[i];
        setStatus(`Подготовка стороны ${i+1} из ${nodes.length}…`);
        const options=await getCardCaptureOptions(node);
        images.set(node.dataset.capture!,await toPng(node,{...options,pixelRatio:5,backgroundColor:undefined,cacheBust:false}));
      }
      if (!capture.current) return;
      const pdf=new jsPDF({orientation:'portrait',unit:'mm',format:'a4',compress:true});
      pdf.setProperties({title:'Раздатки',subject:'Двусторонние карточки · 100% · переворот по длинной стороне'});
      pdf.viewerPreferences({Duplex:'DuplexFlipLongEdge',PrintScaling:'None'});
      const b=settings.bleedMm;
      for(let sheet=0;sheet<pages;sheet++)for(const face of ['front','back'] as const){
        if(sheet!==0 || face!=='front')pdf.addPage();
        for(const p of packed.placements.filter(p=>p.page===sheet)){
          const at=face==='front'?p:backPlacement(p,settings);
          pdf.addImage(images.get(`${p.id}:${face}`)!,'PNG',at.x-b,at.y-b,at.w+2*b,at.h+2*b,`${p.id}:${face}`,'FAST');
          if(settings.cropMarks){
            pdf.setDrawColor(70);pdf.setLineWidth(.08);
            const len=Math.min(.45,settings.gapMm/2+.1),start=b+.15;
            for(const x of [at.x,at.x+at.w])for(const y of [at.y,at.y+at.h]){
              const sx=x===at.x?-1:1,sy=y===at.y?-1:1;
              pdf.line(x+sx*start,y,x+sx*(start+len),y);
              pdf.line(x,y+sy*start,x,y+sy*(start+len));
            }
          }
        }
      }
      pdf.save('bag-of-holding-handouts-a4.pdf');setStatus(`Готово: ${pages} лист., ${pages*2} стр. Печать 100%, переворот по длинной стороне.`);
    }catch(cause){setError(cause instanceof Error?cause.message:'Не удалось подготовить PDF');setStatus('');}finally{setBusy(null);}
  };
  return <section className="h-panel h-print" aria-label="Экспорт раздаток">
    <h2>Листы для печати</h2>
    <p className="h-layout-explanation">А4, двусторонняя печать, масштаб 100%, переворот по длинной стороне. Вылет продолжает фон за линией реза, а безопасное поле внутри карточки защищает текст. Для проверки принтера сначала напечатайте один лист.</p>
    <fieldset disabled={!!busy} className="h-print-controls">
    <div className="h-toolbar"><button type="button" onClick={()=>setSettings(compactPrintLayout)}>Сетка 4×4 малых</button>
      {packed.grid&&<span>Малые: {packed.grid.columns}×{packed.grid.rows} · до {packed.grid.count} на листе</span>}</div>
    <p className="h-help">Сетка 4×4 сохраняет размер карточек 46,67 × 66 мм: вылет 0,5 мм, зазор 1 мм, поле листа 8 мм. Увеличение полей или вылетов уменьшает число карточек на листе.</p>
    <div className="h-form-grid">{numericFields.map(f=><label className="h-field" key={f.key}><span>{f.label}</span><input type="number" min={f.min} max={f.max} step={f.step} value={settings[f.key] as number} onChange={e=>setSettings(s=>({...s,[f.key]:Number(e.target.value)}))}/></label>)}</div>
    <label className="h-checkline"><input type="checkbox" checked={settings.cropMarks} onChange={e=>setSettings(s=>({...s,cropMarks:e.target.checked}))}/>Метки реза</label>
    <div className="h-print-selection">{cards.map(c=><div className="h-print-row" key={c.id}>
      <span>{c.name || c.document.name}</span>
      <input aria-label={`Копий: ${c.name || c.document.name}`} type="number" min={1} max={50} value={copies[c.id]??1} onChange={e=>{ const count=Number(e.target.value); setCopies(v=>({...v,[c.id]:count})); }}/>
      {onExclude && <button type="button" aria-label={`Исключить из печати: ${c.name || c.document.name}`} onClick={()=>onExclude(c.id)}><X size={15} aria-hidden /></button>}
    </div>)}</div>
    </fieldset>
    {(error||packed.error)&&<p role="alert" className="h-message h-message--error">{error||packed.error}</p>}
    {!!issues.length && <ul role="alert" className="h-message h-message--error">{issues.map((message, index) => <li key={index}>{message}</li>)}</ul>}
    <div className="h-toolbar">
      <button type="button" disabled={!!busy||!cards.length||!!packed.error} onClick={()=>void prepare('check')}><ListChecks size={17} aria-hidden />{busy==='check'?'Проверяем…':'Проверить перед печатью'}</button>
      <button type="button" className="h-primary" disabled={!!busy||!cards.length||!!packed.error} onClick={()=>void prepare('export')}>{busy==='export'?'Готовим PDF…':'Скачать PDF для печати'}</button><span>{packed.placements.length} карт. · {pages} лист.</span></div>
    <div role="status" className="h-status">{status}</div>
    <div className="h-sides"><button type="button" aria-pressed={side==='front'} onClick={()=>setSide('front')}>Лицо</button><button type="button" aria-pressed={side==='back'} onClick={()=>setSide('back')}>Оборот</button>
      <select aria-label="Лист" value={currentPage} onChange={e=>setPage(Number(e.target.value))}>{Array.from({length:pages},(_,i)=><option value={i} key={i}>Лист {i+1}</option>)}</select></div>
    <div className="h-a4-scroll"><div className="h-a4" aria-label={`Предпросмотр А4, ${side==='front'?'лицо':'оборот'}`}>{packed.placements.filter(p=>p.page===currentPage).map((p,i)=>{
      const at=side==='front'?p:backPlacement(p,settings);const card=cards.find(c=>c.id===p.id)!;const b=settings.bleedMm;
      return <div key={`${p.id}:${i}`} className="h-a4__card" style={{left:`${at.x-b}mm`,top:`${at.y-b}mm`}}><HandoutCard document={card.document} side={side} bleed={b}/>{settings.cropMarks&&<div className="h-crop" style={{left:`${b}mm`,top:`${b}mm`,width:`${p.w}mm`,height:`${p.h}mm`}}/>}</div>;
    })}</div></div>
    <div ref={capture} className="h-export-capture" aria-hidden>{cards.flatMap(c=>(['front','back'] as const).map(face=><div key={`${c.id}:${face}`} data-capture={`${c.id}:${face}`} data-side={face} data-name={c.name || c.document.name} style={{width:'max-content'}}><HandoutCard document={c.document} side={face} bleed={settings.bleedMm}/></div>))}</div>
  </section>;
}

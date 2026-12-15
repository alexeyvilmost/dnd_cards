import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { FileText, Image as ImageIcon, Link as LinkIcon, Palette, Printer, Type } from 'lucide-react';
import NavRail, { type NavRailItem } from '../components/NavRail';
import { apiClient } from '../api/client';
import { useAuth } from '../contexts/AuthContext';
import { FormattedTextarea } from '../components/FormattedTextarea';
import ImageLibraryModal from '../components/ImageLibraryModal';
import { LibraryPicker } from '../paper-sheet/LibraryPicker';
import CanonicalEntityPreview from '../components/CanonicalEntityPreview';
import { formatEntityEditorError } from '../utils/entityEditorError';
import HandoutCard from './HandoutCard';
import HandoutSourceChoice from './HandoutSourceChoice';
import HandoutExport, { downloadHandoutJson } from './HandoutExport';
import { handoutsApi } from './api';
import { block, cardWidth, DEFAULT_BACK_CATEGORY_SIZE, DEFAULT_BACK_FOOTER_SIZE, FORMAT_LABELS, handoutBlockKind, handoutFrontLabel, handoutFromEntity, isHandoutDocument, newHandout, safeImageUrl, type HandoutBlock, type HandoutDocument, type HandoutRecord, type HandoutSourceKind, type HandoutStyle } from './model';
import './handouts.css';

const SOURCE_KINDS=['spells','actions','effects'];
interface Draft { document: HandoutDocument; revision?: number; public: boolean }
function readDraft(key:string):Draft|null {
  try {const value=JSON.parse(localStorage.getItem(key)||'null') as Draft|null;return value&&isHandoutDocument(value.document)?value:null;}catch{return null;}
}
function RichField({label,value,onChange,rows=2}:{label:string;value:string;onChange:(value:string)=>void;rows?:number}){
  const id=useId();return <div className="h-field"><label htmlFor={id}>{label}</label><FormattedTextarea id={id} value={value} onChange={onChange} rows={rows}/></div>;
}
const numberFields:{key:keyof HandoutStyle;label:string;min:number;max:number;step:number;defaultValue?:number}[]=[
  {key:'fontSize',label:'Основной текст лица, пт',min:7,max:18,step:.5},{key:'titleSize',label:'Название на рубашке, пт',min:8,max:26,step:.5},
  {key:'backCategorySize',label:'Верхняя подпись рубашки, пт',min:5,max:14,step:.5,defaultValue:DEFAULT_BACK_CATEGORY_SIZE},
  {key:'backFooterSize',label:'Нижняя подпись рубашки, пт',min:5,max:14,step:.5,defaultValue:DEFAULT_BACK_FOOTER_SIZE},
  {key:'backFontSize',label:'Текст продолжения, пт',min:7,max:18,step:.5},
  {key:'smallSize',label:'Подписи лицевой стороны, пт',min:5,max:12,step:.5},{key:'safeMm',label:'Безопасное поле, мм',min:2,max:8,step:.5},
  {key:'lineHeight',label:'Межстрочный интервал',min:1,max:1.8,step:.05},{key:'blockGap',label:'Между блоками, мм',min:0,max:6,step:.5},
  {key:'imageScale',label:'Размер изображения, %',min:20,max:100,step:5},
];

export default function HandoutBuilder(){
  const {id}=useParams<{id:string}>();const [params]=useSearchParams();const navigate=useNavigate();const {user}=useAuth();
  const source=params.get('source')||'',sourceID=params.get('id')||'';
  const draftIdentity=id||(source&&sourceID?`${source}:${sourceID}`:'new');
  const draftKey=`handouts.draft:${user?.id||'guest'}:${draftIdentity}`;
  const guestDraftKey=`handouts.draft:guest:${draftIdentity}`;
  const [d,setD]=useState<HandoutDocument>(newHandout);
  const [record,setRecord]=useState<HandoutRecord|null>(null);
  const [visibility,setVisibility]=useState(false);
  const [dirty,setDirty]=useState(false);
  const [loading,setLoading]=useState(true);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');const [status,setStatus]=useState('');
  const [recover,setRecover]=useState<Draft|null>(null);
  const [storageError,setStorageError]=useState('');
  const [picker,setPicker]=useState(false);const [images,setImages]=useState(false);const [guides,setGuides]=useState(true);
  const [section,setSection]=useState('main');
  const [showPreview,setShowPreview]=useState(false);
  const [frontOverflow,setFrontOverflow]=useState(false);const [backOverflow,setBackOverflow]=useState(false);
  const [sourceEntity,setSourceEntity]=useState<Record<string,unknown>|null>(null);
  const input=useRef<HTMLInputElement>(null);
  const owned=!record || record.owner_id===user?.id;
  const sections: NavRailItem[] = [
    { id:'main', label:'Основное', icon:<FileText size={18}/> },
    { id:'front', label:'Лицевая сторона', icon:<Type size={18}/> },
    { id:'back', label:'Рубашка', icon:<ImageIcon size={18}/> },
    { id:'style', label:'Оформление', icon:<Palette size={18}/> },
    ...(d.source ? [{ id:'source', label:'Источник', icon:<LinkIcon size={18}/> }] : []),
    { id:'print', label:'Печать и экспорт', icon:<Printer size={18}/> },
  ];
  const update=useCallback((patch:Partial<HandoutDocument>)=>{setD(v=>({...v,...patch}));setDirty(true);setStatus('');},[]);
  const style=(key:keyof HandoutStyle,value:unknown)=>update({style:{...d.style,[key]:value}});
  useEffect(()=>{
    let active=true;setLoading(true);setDirty(false);setError('');setStatus('');setSourceEntity(null);setRecord(null);setRecover(null);
    const load=async()=>{
      try {
        if(id){const saved=await handoutsApi.get(id);if(!active)return;if(!isHandoutDocument(saved.document))throw new Error('Неизвестный формат раздатки');setRecord(saved);setD(saved.document);setVisibility(saved.public);}
        else if(source&&sourceID){
          if(!SOURCE_KINDS.includes(source))throw new Error('Этот тип сущности нельзя перенести в раздатку');
          const {data}=await apiClient.get<Record<string,unknown>>(`/api/${source}/${encodeURIComponent(sourceID)}`);
          if(!active)return;setD(handoutFromEntity(source as HandoutSourceKind,data));setVisibility(false);setSourceEntity(data);
        }else{setD(newHandout());setVisibility(false);}
        if(active)setRecover(readDraft(draftKey)||(user?readDraft(guestDraftKey):null));
      }catch(cause){if(active)setError(formatEntityEditorError(cause,'Не удалось загрузить раздатку'));}
      finally{if(active)setLoading(false);}
    };void load();return ()=>{active=false;};
  },[id,source,sourceID,draftKey,guestDraftKey,user?.id]);
  useEffect(()=>{
    if(loading||!dirty)return;
    try{localStorage.setItem(draftKey,JSON.stringify({document:d,revision:record?.revision,public:visibility}));setStorageError('');}
    catch{setStorageError('Не удалось сохранить черновик в браузере. Скачайте JSON, чтобы не потерять изменения.');}
  },[d,visibility,dirty,draftKey,loading,record?.revision]);
  useEffect(()=>{
    if(!dirty)return;const unload=(e:BeforeUnloadEvent)=>{e.preventDefault();};window.addEventListener('beforeunload',unload);return()=>window.removeEventListener('beforeunload',unload);
  },[dirty]);
  const save=async(asCopy=false)=>{
    if(!isHandoutDocument(d)){setError('Проверьте название, изображение и параметры оформления.');return;}
    setBusy(true);setError('');
    try{
      const saved=await handoutsApi.save(d,visibility,asCopy?null:record);setRecord(saved);setDirty(false);setStatus('Сохранено в библиотеке');
      try{localStorage.removeItem(draftKey);localStorage.removeItem(guestDraftKey);}catch{/* Server document is saved. */}
      if(saved.id!==id)navigate(`/handouts/${saved.id}`,{replace:true});
    }catch(cause){setError(formatEntityEditorError(cause,'Не удалось сохранить раздатку. Черновик сохранён в браузере.'));}finally{setBusy(false);}
  };
  const importJson=async(file:File|undefined)=>{
    if(!file)return;
    try{if(file.size>1_500_000)throw new Error('Файл должен быть меньше 1,5 МБ');const raw:unknown=JSON.parse(await file.text());if(!isHandoutDocument(raw))throw new Error('Файл не является раздаткой поддерживаемой версии');update(raw);setError('');}
    catch(cause){setError((cause as Error).message);}finally{if(input.current)input.current.value='';}
  };
  const uploadImage=async(file:File|undefined)=>{
    if(!file)return;
    try{
      if(!['image/png','image/jpeg','image/webp'].includes(file.type)||file.size>800000)throw new Error('Выберите PNG, JPEG или WebP до 800 КБ.');
      const url=await new Promise<string>((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve(String(r.result));r.onerror=reject;r.readAsDataURL(file);});
      update({imageUrl:url});setError('');
    }catch(cause){setError((cause as Error).message);}
  };
  const editBlock=(side:'front'|'back',index:number,patch:Partial<HandoutBlock>)=>update({[side]:d[side].map((b,i)=>i===index?{...b,...patch}:b)});
  const moveBlock=(side:'front'|'back',index:number,delta:number)=>{const items=[...d[side]];[items[index],items[index+delta]]=[items[index+delta],items[index]];update({[side]:items});};
  const transferBlock=(side:'front'|'back',index:number)=>{
    const other=side==='front'?'back':'front';update({format:'L',[side]:d[side].filter((_,i)=>i!==index),[other]:[...d[other],d[side][index]]});setSection(other);
  };
  const blockEditors=(side:'front'|'back')=><>
    {d[side].map((b,i)=><div className="h-block-editor" key={b.id}>
      <div className="h-toolbar"><strong>Блок {i+1}</strong><div className="h-block-tools">
        <button type="button" aria-label={`Блок ${i+1}: выше`} disabled={!i} onClick={()=>moveBlock(side,i,-1)}>↑</button>
        <button type="button" aria-label={`Блок ${i+1}: ниже`} disabled={i===d[side].length-1} onClick={()=>moveBlock(side,i,1)}>↓</button>
        <button type="button" onClick={()=>transferBlock(side,i)}>{side==='front'?'На оборот':'На лицо'}</button>
        <button type="button" className="h-danger" aria-label={`Удалить блок ${i+1}`} onClick={()=>update({[side]:d[side].filter((_,n)=>n!==i)})}>Удалить</button>
      </div></div>
      <label className="h-field"><span>Оформление блока {i+1}</span><select value={handoutBlockKind(b,i,d[side].length,side)} onChange={e=>editBlock(side,i,{kind:e.target.value as HandoutBlock['kind']})}><option value="text">Основной текст</option><option value="summary">Стоимость и условия · с разделителем</option><option value="callout">Выделенное правило</option></select></label>
      <RichField label={`Заголовок блока ${i+1}`} value={b.heading} onChange={v=>editBlock(side,i,{heading:v})} rows={1}/>
      <RichField label={`Текст блока ${i+1}`} value={b.text} onChange={v=>editBlock(side,i,{text:v})} rows={5}/>
    </div>)}<button type="button" disabled={d[side].length>=30} onClick={()=>update({[side]:[...d[side],block()]})}>+ Добавить блок</button>
  </>;
  if(loading)return <div className="handouts" role="status">Загрузка конструктора…</div>;
  if(id&&!record)return <div className="handouts"><Link to="/handouts">← Раздатки</Link><p role="alert">{error||'Раздатка не найдена'}</p></div>;
  return <div className="handouts h-handout-builder">
    <header className="h-head"><div><Link to="/handouts">← Библиотека раздаток</Link><h1>Конструктор раздатки</h1><p>Пергаментное лицо и тёмная рубашка. Размеры совпадают с предметами.</p></div>
      <div className="h-toolbar"><button type="button" onClick={()=>downloadHandoutJson(d)}>Скачать JSON</button>
        {section!=='print'&&<button type="button" className="h-preview-toggle" aria-expanded={showPreview} aria-controls="handout-builder-preview" onClick={()=>setShowPreview(value=>!value)}>{showPreview?'Скрыть предпросмотр':'Предпросмотр'}</button>}
        {user?<button type="button" className="h-primary" disabled={busy} onClick={()=>void save(!owned)}>{busy?'Сохраняем…':owned?'Сохранить раздатку':'Сохранить свою копию'}</button>:<Link className="h-button h-primary" to="/login" state={{from:{pathname:location.pathname,search:location.search}}}>Войти для сохранения</Link>}
      </div>
    </header>
    {recover&&<div className="h-message"><p>Есть несохранённый черновик этой раздатки в браузере.</p><div className="h-toolbar"><button type="button" onClick={()=>{setD(recover.document);setVisibility(recover.public);if(record&&recover.revision)setRecord({...record,revision:recover.revision});setDirty(true);setRecover(null);}}>Восстановить черновик</button><button type="button" onClick={()=>{try{localStorage.removeItem(draftKey);}catch{/* Dismiss remains possible. */}setRecover(null);}}>Оставить сохранённую версию</button></div></div>}
    {(error||storageError)&&<div role="alert" className="h-message h-message--error">{error||storageError}</div>}
    <div className="h-status" role="status">{status|| (dirty?'Есть изменения · черновик в этом браузере':'')}</div>
    <div className="h-builder-workspace" data-preview-expanded={showPreview}>
      <NavRail items={sections} active={section} onSelect={setSection} layout="compact" variant="dark" mobileDock="top" ariaLabel="Разделы конструктора раздатки" className="h-builder-rail"/>
    <div className="h-builder-content">
    {section==='print'?<HandoutExport cards={[{id:record?.id||'draft',document:d}]}/>:<div className="h-builder">
      <fieldset className="h-panel h-editor" disabled={busy}>
        <h2>{sections.find(item=>item.id===section)?.label}</h2>
        {section==='main'&&<>
        {!owned&&<p className="h-help">Открыта чужая опубликованная раздатка. Изменения сохранятся в вашу копию.</p>}
        <label className="h-field"><span>Название в библиотеке</span><input maxLength={300} value={d.name} onChange={e=>update({name:e.target.value})}/></label>
        <div className="h-form-grid"><label className="h-field"><span>Формат</span><select aria-label="Формат" value={d.format} onChange={e=>update({format:e.target.value as HandoutDocument['format']})}>{(['S','M','L'] as const).map(f=><option key={f} value={f} disabled={f!=='L'&&d.back.length>0}>{FORMAT_LABELS[f]}</option>)}</select></label>
          <label className="h-field"><span>Доступ в библиотеке</span><select value={visibility?'public':'private'} onChange={e=>{setVisibility(e.target.value==='public');setDirty(true);}}><option value="private">Только мне</option><option value="public">Всем на сайте</option></select></label></div>
        <p className="h-help">{cardWidth(d.format).toFixed(2)} × 66 мм. {d.back.length>0?'Чтобы уменьшить формат, перенесите блоки оборота на лицо.':'Большая карточка имеет размер средней; часть правил размещается на обороте рядом с изображением.'}</p>
        <div className="h-toolbar"><button type="button" onClick={()=>setPicker(true)}>Создать из сущности</button><button type="button" onClick={()=>input.current?.click()}>Загрузить JSON</button>{record&&user&&<button type="button" disabled={busy} onClick={()=>void save(true)}>Сохранить копию</button>}</div>
        </>}
        <input ref={input} type="file" accept="application/json,.json" hidden onChange={e=>void importJson(e.target.files?.[0])}/>
        {section==='front'&&<>
          <RichField label="Верхняя подпись лица" value={d.frontHeading} onChange={v=>update({frontHeading:v})}/>
          {blockEditors('front')}
          <RichField label="Нижняя подпись лица" value={d.frontFooter} onChange={v=>update({frontFooter:v})}/>
          <RichField label="Подпись под нижней линией" value={handoutFrontLabel(d)} onChange={v=>update({frontLabel:v})}/>
          <RichField label="Метка размера внизу" value={d.sizeLabel??d.format} onChange={v=>update({sizeLabel:v})} rows={1}/>
        </>}
        {section==='back'&&<>
          <RichField label="Тип / верхняя подпись рубашки" value={d.category} onChange={v=>update({category:v})}/>
          <RichField label="Название на рубашке" value={d.backName} onChange={v=>update({backName:v})}/>
          <RichField label="Нижняя подпись рубашки" value={d.backFooter} onChange={v=>update({backFooter:v})}/>
          <label className="h-field"><span>Адрес изображения</span><input value={d.imageUrl.startsWith('data:')?'':d.imageUrl} placeholder={d.imageUrl.startsWith('data:')?'Загружено из файла':'https://… или /images/…'} onChange={e=>{if(safeImageUrl(e.target.value)){update({imageUrl:e.target.value});setError('');}else setError('Используйте адрес HTTP(S) или путь /images/…');}}/></label>
          <label className="h-file">Изображение с компьютера · PNG, JPEG, WebP до 800 КБ<input type="file" accept="image/png,image/jpeg,image/webp" onChange={e=>void uploadImage(e.target.files?.[0])}/></label>
          <div className="h-toolbar"><button type="button" onClick={()=>setImages(true)}>Библиотека изображений</button><button type="button" onClick={()=>update({imageUrl:''})}>Убрать изображение</button></div>
          {d.format==='L'&&<><h2>Продолжение на обороте</h2><RichField label="Подпись продолжения на рубашке" value={d.backHeading??'Продолжение'} onChange={v=>update({backHeading:v})}/>{blockEditors('back')}<RichField label="Поле для заметок на обороте" value={d.backNote??''} onChange={v=>update({backNote:v})}/></>}
        </>}
        {section==='style'&&<>
          <p className="h-help">Верхняя и нижняя подписи рубашки настраиваются отдельно от лицевой стороны. Размеры указаны для печати в масштабе 100%.</p>
          <div className="h-form-grid">{numberFields.map(f=><label className="h-field" key={f.key}><span>{f.label}</span><input type="number" min={f.min} max={f.max} step={f.step} value={d.style[f.key]??f.defaultValue??d.style.fontSize} onChange={e=>style(f.key,Number(e.target.value))}/></label>)}
            <label className="h-field"><span>Шрифт текста</span><select value={d.style.font} onChange={e=>style('font',e.target.value)}><option value="sans">Без засечек</option><option value="serif">Книжный</option><option value="hand">Рукописный сайта</option></select></label>
            <label className="h-field"><span>Выравнивание</span><select value={d.style.align} onChange={e=>style('align',e.target.value)}><option value="left">По левому краю</option><option value="center">По центру</option><option value="justify">По ширине</option></select></label>
            {Object.entries({paper:'Пергамент',ink:'Текст лица',edge:'Кромка',night:'Фон рубашки',gold:'Золотая рамка и подписи',backInk:'Светлое название на рубашке'}).map(([key,label])=><label className="h-field" key={key}><span>{label}</span><input type="color" value={d.style[key as keyof HandoutStyle]??'#f1e4c3'} onChange={e=>style(key as keyof HandoutStyle,e.target.value)}/></label>)}
          </div>
        </>}
        {section==='source'&&d.source&&<><Link className="h-source" to={`/entity/${d.source.kind}/${d.source.id}`}>{d.source.name}</Link><p className="h-help">Раздатка хранит копию текста. Изменения исходной сущности не меняют напечатанные правила.</p>{sourceEntity&&<CanonicalEntityPreview kind={d.source.kind} entity={sourceEntity}/>}</>}
      </fieldset>
      <aside id="handout-builder-preview" className="h-panel h-builder__preview"><h2>Предпросмотр</h2><label className="h-checkline"><input type="checkbox" checked={guides} onChange={e=>setGuides(e.target.checked)}/><span><i className="h-safe-swatch" aria-hidden/>Безопасное поле текста</span></label>
        <div className="h-preview-scroll"><div className="h-preview-pair"><figure><figcaption>Лицевая сторона</figcaption><HandoutCard document={d} side="front" guides={guides} onOverflow={setFrontOverflow}/></figure><figure><figcaption>Рубашка{d.format==='L'?' и продолжение':''}</figcaption><HandoutCard document={d} side="back" guides={guides} onOverflow={setBackOverflow}/></figure></div></div>
        {(frontOverflow||backOverflow)&&<div role="alert" className="h-message h-message--error">Текст не помещается: {[frontOverflow&&'лицевая сторона',backOverflow&&'рубашка'].filter(Boolean).join(', ')}. Выберите больший формат, перенесите блок на оборот или сократите текст. PDF не будет обрезать текст молча.</div>}
        <p className="h-help">Все подписи необязательны. Очистите поле, чтобы убрать его с карточки. Пунктир не печатается. На вкладке экспорта можно настроить вылеты и поправку совмещения оборота.</p>
      </aside>
    </div>}
    </div></div>
    {picker&&<LibraryPicker initialType="spell" allowedTypes={['spell','action','effect']} className="h-source-picker" heading="Создать раздатку из сущности" description="Текст и изображение станут редактируемой копией. Исходная сущность сохранится." renderResult={(entity,select)=><HandoutSourceChoice entity={entity} select={select}/>} onClose={()=>setPicker(false)} onSelect={entity=>{setPicker(false);navigate(`/handouts/new?source=${entity.type}s&id=${encodeURIComponent(entity.id)}`);}}/>}
    {images&&<ImageLibraryModal isOpen onClose={()=>setImages(false)} onSelectImage={image=>{update({imageUrl:image.cloudinary_url});setImages(false);}}/>}
  </div>;
}

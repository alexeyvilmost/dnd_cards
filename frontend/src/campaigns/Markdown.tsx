import { newRequestId } from '../api/requestId';
import { useRef, useState } from 'react';
import ReactMarkdown, { defaultUrlTransform } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Dices, LockKeyhole } from 'lucide-react';
import { ReferenceItem } from '../components/EntityReferences';
import { REFERENCE_LABEL, type ReferenceEntityType } from '../api/entityReferences';
import { campaignsApi } from './api';
import type { FileSummary, RollResult } from './types';

function DiceButton({ formula, scope, fileId }: { formula: string; scope: string; fileId: string }) {
  const storageKey = `campaign-roll:${scope}:${fileId}:${formula}`;
  const persisted = useRef<{ result?: RollResult; command?: string }>((() => {
    try { return JSON.parse(localStorage.getItem(storageKey) || '{}'); } catch { return {}; }
  })());
  const [result, setResult] = useState<RollResult | undefined>(persisted.current.result);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const command = useRef<string | undefined>(persisted.current.command);
  function persist(value: { result?: RollResult; command?: string }) {
    try { localStorage.setItem(storageKey, JSON.stringify(value)); } catch { /* API receipt remains authoritative. */ }
  }
  async function cast() {
    if (busy) return;
    setBusy(true); setError('');
    command.current ??= newRequestId();
    persist({ result, command: command.current });
    try { const rolled = await campaignsApi.roll(scope, fileId, formula, command.current); setResult(rolled); command.current = undefined; persist({ result: rolled }); }
    catch (reason) { setError((reason as Error).message); }
    finally { setBusy(false); }
  }
  return <span className="campaign-dice"><button type="button" onClick={() => void cast()} disabled={busy} aria-label={`Бросить ${formula}`}><Dices size={16} />{formula}{result && <strong> = {result.total}</strong>}</button>
    {result && <small role="status">{result.dice.map(die => `к${die.sides}: ${die.result}`).join(' · ') || result.text}</small>}
    {error && <small role="alert">{error} Повторите бросок: результат команды будет восстановлен.</small>}
  </span>;
}

interface Props { text: string; scope: string; fileId: string; files: FileSummary[]; onNavigate: (id: string) => void; guest?: boolean }
export default function Markdown({ text, scope, fileId, files, onNavigate, guest }: Props) {
  // Keep raw HTML disabled. Only the explicit internal protocols pass through;
  // all ordinary URLs retain react-markdown's protocol allowlist.
  const render = (value: string) => <ReactMarkdown remarkPlugins={[remarkGfm]} urlTransform={url => /^(file|entity|roll|character):/.test(url) ? url : defaultUrlTransform(url)} components={{
    p: ({ children }) => <div className="campaign-paragraph">{children}</div>,
    a: ({ href = '', children }) => {
      if (href.startsWith('file:')) {
        const id = href.slice(5); const target = files.find(file => file.id === id);
        return target ? <button type="button" className="campaign-wikilink" onClick={() => onNavigate(id)}>{children}</button> : <span className="campaign-muted">Недоступный файл</span>;
      }
      if (href.startsWith('entity:')) {
        const [, type, id] = href.split(':');
        return Object.prototype.hasOwnProperty.call(REFERENCE_LABEL, type) && id ? <div className="campaign-entity"><ReferenceItem compact reference={{ entity_type: type as ReferenceEntityType, entity_id: id, paths: [] }} /></div> : <span>Некорректная ссылка</span>;
      }
      if (href.startsWith('character:')) return <a href={`/characters-v3/${encodeURIComponent(href.slice(10))}`} target="_blank" rel="noopener noreferrer">{children} ↗</a>;
      if (href.startsWith('roll:')) {
        try { return <DiceButton key={`${scope}:${fileId}:${href}`} formula={decodeURIComponent(href.slice(5))} scope={scope} fileId={fileId} />; }
        catch { return <span>Некорректная формула</span>; }
      }
      return <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>;
    },
    img: ({ src = '', alt = '' }) => {
      const target = src.startsWith('file:') ? files.find(file => file.id === src.slice(5)) : undefined;
      if (src.startsWith('file:') && !target) return <span>Изображение недоступно</span>;
      return <img src={target ? campaignsApi.media(scope, target.id) : src} alt={alt} loading="lazy" referrerPolicy="no-referrer" />;
    },
  }}>{value.replace(/\[\[([^|\]\n]+)\|([a-z]+):([^\]\n]+)\]\]/g, '[$1](entity:$2:$3)')
    .replace(/\{\{roll:([^}\n]+)\}\}/g, (_match, formula: string) => `[Бросок](roll:${encodeURIComponent(formula.trim())})`)}</ReactMarkdown>;
  const sections: { secret: boolean; value: string }[] = [];
  let depth = 0; let value = '';
  for (const line of text.split('\n')) {
    if (/^\s*:::secret\b/i.test(line)) { if (!depth && value) sections.push({ secret: false, value }); if (!depth) value = ''; depth++; }
    else if (depth && /^\s*:::\s*$/.test(line)) { depth--; if (!depth) { sections.push({ secret: true, value }); value = ''; } }
    else value += line + '\n';
  }
  if (value) sections.push({ secret: depth > 0, value });
  return <div className="campaign-markdown">{sections.map((section, index) => section.secret ? !guest && <aside className="campaign-secret" key={index}><div><LockKeyhole size={15} /> Секрет мастера</div>{render(section.value)}</aside> : <div key={index}>{render(section.value)}</div>)}</div>;
}

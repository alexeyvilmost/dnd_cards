import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Minus, Plus } from 'lucide-react';
import { getDocument, GlobalWorkerOptions, version, type PDFDocumentProxy, type RenderTask } from 'pdfjs-dist';
import workerSrc from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

GlobalWorkerOptions.workerSrc = workerSrc;

export default function PdfViewer({ url, name }: { url: string; name: string }) {
  const [document, setDocument] = useState<PDFDocumentProxy>();
  const [pageNumber, setPageNumber] = useState(1);
  const [scale, setScale] = useState(1);
  const [width, setWidth] = useState(600);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [text, setText] = useState('');
  const frame = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const element = frame.current!;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.max(160, entry.contentRect.width - 24)));
    observer.observe(element); return () => observer.disconnect();
  }, []);
  useEffect(() => {
    let disposed = false;
    setBusy(true); setError(''); setDocument(undefined); setPageNumber(1);
    const base = `/campaigns-pdf/${version}/`;
    const task = getDocument({ url, withCredentials: true, cMapUrl: `${base}cmaps/`, cMapPacked: true, standardFontDataUrl: `${base}standard_fonts/`, wasmUrl: `${base}wasm/` });
    task.onPassword = () => { if (!disposed) { setError('PDF защищён паролем. Скачайте оригинал и откройте его в своём просмотрщике.'); setBusy(false); } void task.destroy(); };
    void task.promise.then(pdf => { if (!disposed) setDocument(pdf); }).catch(reason => { if (!disposed) { setError(reason?.name === 'PasswordException' ? 'PDF защищён паролем. Скачайте оригинал для просмотра.' : 'Не удалось прочитать PDF. Скачайте оригинал или проверьте файл.'); setBusy(false); } });
    return () => { disposed = true; void task.destroy(); };
  }, [url]);
  useEffect(() => {
    if (!document) return;
    let disposed = false;
    let rendering: RenderTask | undefined;
    setBusy(true); setText(''); setError('');
    void document.getPage(pageNumber).then(async page => {
      if (disposed || !canvas.current) return;
      const original = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: Math.min(width / original.width, 1.5) * scale });
      const ratio = Math.min(window.devicePixelRatio || 1, 2, 4096 / Math.max(viewport.width, viewport.height));
      const element = canvas.current;
      element.width = Math.floor(viewport.width * ratio); element.height = Math.floor(viewport.height * ratio);
      element.style.width = `${Math.floor(viewport.width)}px`; element.style.height = `${Math.floor(viewport.height)}px`;
      rendering = page.render({ canvas: element, viewport, transform: ratio === 1 ? undefined : [ratio, 0, 0, ratio, 0, 0] });
      await rendering.promise;
      const content = await page.getTextContent();
      if (!disposed) { setText(content.items.map(item => 'str' in item ? `${item.str}${item.hasEOL ? '\n' : ' '}` : '').join('')); setBusy(false); }
    }).catch(reason => { if (!disposed && reason?.name !== 'RenderingCancelledException') { setError('Не удалось отобразить страницу PDF. Оригинал доступен для скачивания.'); setBusy(false); } });
    return () => { disposed = true; rendering?.cancel(); };
  }, [document, pageNumber, scale, width]);
  return <div className="campaign-pdf">
    <div className="campaign-canvas-toolbar"><button disabled={!document || pageNumber <= 1} onClick={() => setPageNumber(value => value - 1)} aria-label="Предыдущая страница PDF"><ChevronLeft size={16} /></button><span>Страница {pageNumber} из {document?.numPages || '…'}</span><button disabled={!document || pageNumber >= document.numPages} onClick={() => setPageNumber(value => value + 1)} aria-label="Следующая страница PDF"><ChevronRight size={16} /></button><button disabled={scale <= .5} onClick={() => setScale(value => Math.max(.5, value - .25))} aria-label="Уменьшить PDF"><Minus size={16} /></button><span>{Math.round(scale * 100)}%</span><button disabled={scale >= 3} onClick={() => setScale(value => Math.min(3, value + .25))} aria-label="Увеличить PDF"><Plus size={16} /></button><button onClick={() => setScale(1)}>По ширине</button></div>
    {busy && <p role="status">Открываю страницу PDF…</p>}{error && <p role="alert">{error}</p>}
    <div className="campaign-pdf-frame" ref={frame}><canvas ref={canvas} role="img" aria-label={`${name}, страница ${pageNumber}`} /></div>
    {text && <details className="campaign-pdf-text"><summary>Текст страницы PDF</summary><p>{text}</p></details>}
  </div>;
}

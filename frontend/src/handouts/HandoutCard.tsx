import { useLayoutEffect, useRef, type CSSProperties } from 'react';
import { FormattedText } from '../utils/formattedText';
import { CARD_HEIGHT, DEFAULT_BACK_CATEGORY_SIZE, DEFAULT_BACK_FOOTER_SIZE, cardWidth, handoutBlockKind, handoutFrontLabel, type HandoutDocument, type HandoutBlock } from './model';
import './HandoutCard.css';

export function handoutOverflows(node: HTMLElement): boolean {
  return [...node.querySelectorAll<HTMLElement>('[data-handout-fit]')].some(el => el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1);
}
export default function HandoutCard({ document: d, side, bleed = 0, guides = false, onOverflow }: {
  document: HandoutDocument; side: 'front' | 'back'; bleed?: number; guides?: boolean; onOverflow?: (overflow: boolean) => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const dark = side === 'back', split = dark && d.format === 'L' && d.back.length > 0;
  const s = d.style;
  const formatted = (value: string, onDark = dark) => <FormattedText text={value} emptyText="" useInlineStyles onDark={onDark} />;
  useLayoutEffect(() => {
    if (!root.current || !onOverflow) return;
    const node = root.current, check = () => onOverflow(handoutOverflows(node));
    const observer = new ResizeObserver(check); observer.observe(node);
    let active = true;
    void document.fonts.ready.then(() => { if (active) check(); }); check();
    return () => { active = false; observer.disconnect(); };
  }, [d, onOverflow]);
  const blocks = (items: HandoutBlock[]) => items.map((b, index) => {
    // Checkboxes are a printed counterpart of the editable plain-text marker.
    // Nested marks, icons and links still use the site's canonical formatter.
    const text = b.text.replace(/\n\n(?=\[ \] )/g, '\n').replace(/(^|\n)\[ \] /g, '$1☐ ');
    return <section className="handout-card__block" data-block-kind={handoutBlockKind(b, index, items.length, side)} key={b.id}>
      {b.heading && <h3>{formatted(b.heading, false)}</h3>}
      {text && <div className="handout-card__prose"><FormattedText text={text} emptyText="" useInlineStyles paragraphGap="var(--h-gap)" /></div>}
    </section>;
  });
  const style = {
    width: `${cardWidth(d.format) + 2 * bleed}mm`, height: `${CARD_HEIGHT + 2 * bleed}mm`, padding: `${bleed}mm`,
    '--h-paper': s.paper, '--h-ink': s.ink, '--h-edge': s.edge, '--h-night': s.night, '--h-gold': s.gold, '--h-back-ink': s.backInk ?? '#f1e4c3',
    '--h-safe': `${s.safeMm}mm`, '--h-font': `${s.fontSize}pt`, '--h-title': `${s.titleSize}pt`, '--h-small': `${s.smallSize}pt`,
    '--h-back-font': `${s.backFontSize ?? s.fontSize}pt`,
    '--h-back-category': `${s.backCategorySize ?? DEFAULT_BACK_CATEGORY_SIZE}pt`,
    '--h-back-footer': `${s.backFooterSize ?? DEFAULT_BACK_FOOTER_SIZE}pt`,
    '--h-leading': s.lineHeight, '--h-gap': `${s.blockGap}mm`, '--h-align': s.align,
    '--h-image-size': `${(d.format === 'S' ? 26 : split ? 23 : 32) * s.imageScale / 82}mm`,
    '--h-family': s.font === 'serif' ? 'Georgia, serif' : s.font === 'hand' ? 'Pangolin, cursive' : 'Arial, sans-serif',
  } as CSSProperties;
  const image = <div className="handout-card__image">{d.imageUrl && <img src={d.imageUrl} alt="" />}</div>;
  const category = d.category && <div className="handout-card__kicker">{formatted(d.category)}</div>;
  const name = d.backName && <h2 className="handout-card__name">{formatted(d.backName)}</h2>;
  const signature = d.backFooter && <div className="handout-card__signature"><span className="handout-card__seal" aria-hidden><i /></span><div className="handout-card__footer">{formatted(d.backFooter)}</div></div>;
  const frontLabel = handoutFrontLabel(d), sizeLabel = d.sizeLabel ?? d.format;
  return <div ref={root} className={`handout-card handout-card--${side}${split ? ' handout-card--continuation' : ''}`} style={style} data-handout-side={side} data-format={d.format}>
    <div className="handout-card__trim">
      <div className="handout-card__frame" aria-hidden />
      {!dark ? <div className="handout-card__safe" data-handout-fit>
        {d.frontHeading && <div className="handout-card__kicker">{formatted(d.frontHeading)}</div>}
        <div className="handout-card__body" data-handout-fit>{blocks(d.front)}
          {d.frontFooter && <div className="handout-card__note">{formatted(d.frontFooter)}</div>}
        </div>
        {(frontLabel || sizeLabel) && <div className="handout-card__folio"><span>{formatted(frontLabel)}</span><span>{formatted(sizeLabel)}</span></div>}
      </div> : split ? <div className="handout-card__safe handout-card__split" data-handout-fit>
        <div className="handout-card__identity" data-handout-fit>
          <div className="handout-card__identity-head">{category}{(d.backHeading ?? 'Продолжение') && <div className="handout-card__continuation-label">{formatted(d.backHeading ?? 'Продолжение')}</div>}</div>
          {image}{name}{signature}
        </div>
        <div className="handout-card__continuation" data-handout-fit><div className="handout-card__continuation-body" data-handout-fit>{blocks(d.back)}</div>{d.backNote && <div className="handout-card__note">{formatted(d.backNote,false)}</div>}</div>
      </div> : <div className="handout-card__safe handout-card__cover" data-handout-fit>
        <div className="handout-card__cover-head">{category}{name}</div>
        <div className="handout-card__art">{image}</div>{signature}
      </div>}
      {guides && <div className="handout-card__guide" aria-hidden />}
    </div>
  </div>;
}

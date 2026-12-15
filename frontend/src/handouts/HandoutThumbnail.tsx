import { useLayoutEffect, useRef, useState } from 'react';
import HandoutCard from './HandoutCard';
import { CARD_HEIGHT, cardWidth, type HandoutDocument } from './model';

// Scale only the on-screen container; the canonical card and its print sizes stay intact.
export default function HandoutThumbnail({ document, side = 'back' }: { document: HandoutDocument; side?: 'front' | 'back' }) {
  const root = useRef<HTMLDivElement>(null);
  const width = cardWidth(document.format) * 96 / 25.4;
  const [scale, setScale] = useState(1);
  useLayoutEffect(() => {
    const node = root.current;
    if (!node) return;
    node.setAttribute('inert', '');
    const measure = () => setScale(node.getBoundingClientRect().width / width);
    measure();
    const observer = new ResizeObserver(measure); observer.observe(node);
    return () => observer.disconnect();
  }, [width]);
  return <div ref={root} className="h-handout-thumbnail" aria-hidden="true" style={{ aspectRatio: `${cardWidth(document.format)} / ${CARD_HEIGHT}` }}>
    <div style={{ width, transform: `scale(${scale})` }}><HandoutCard document={document} side={side} /></div>
  </div>;
}

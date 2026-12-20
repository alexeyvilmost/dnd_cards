import { Children, isValidElement, type ReactNode } from 'react';

/** Reorder the actual sections, including keyboard navigation. Explicit keys
 * keep local state attached to each section when its position changes. */
export default function OrderedSheetBlocks({ order, children }: { order?: readonly string[]; children: ReactNode }) {
  if (!order) return <>{children}</>;
  const position = (node: ReactNode) => {
    const index = isValidElement(node) ? order.indexOf(String(node.key)) : -1;
    return index < 0 ? order.length : index;
  };
  const blocks: ReactNode[] = [];
  Children.forEach(children, node => { if (node != null) blocks.push(node); });
  return <>{blocks.sort((a, b) => position(a) - position(b))}</>;
}

import type {RuntimeState} from '../mvp/contracts';
import type {Card} from '../types';
import {containerTransferIssue} from './containerCapacity';
import {moveOutOfContainer, moveToContainer} from './inventory';

export interface InventoryLine {card_id: string; quantity: number}
export type InventoryMove = {direction: 'in' | 'out'; containerId: string; lines: InventoryLine[]};

/** Project against one evolving snapshot so two individually legal stacks
 * cannot overfill a container together. The original state stays untouched. */
export function projectInventoryMove(state: RuntimeState, cards: ReadonlyMap<string, Card>, move: InventoryMove): RuntimeState {
  const {containerId, direction, lines} = move;
  const container = cards.get(containerId);
  if (container?.type !== 'container' || !state.inventory.some(row => row.cardId === containerId && row.qty > 0)) {
    throw Error('Контейнер не найден');
  }
  if (!['in', 'out'].includes(direction) || !lines.length || lines.length > 64) throw Error('Выберите от 1 до 64 стопок');
  const seen = new Set<string>();
  let next = state;
  for (const {card_id: cardId, quantity} of lines) {
    if (!cards.has(cardId) || seen.has(cardId) || cardId === containerId || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > 10000) {
      throw Error('Проверьте количество и повторы предметов');
    }
    seen.add(cardId);
    if (direction === 'in') {
      const issue = containerTransferIssue(next, cards, containerId, cardId, quantity);
      if (issue) throw Error(issue);
    }
    const updated = direction === 'in'
      ? moveToContainer(next, cardId, containerId, quantity)
      : moveOutOfContainer(next, cardId, containerId, quantity);
    if (updated === next) throw Error('Проверьте количество предметов и вложенность контейнеров');
    next = updated;
  }
  // An inner bag may have room even when its outer bag is already full.
  if (direction === 'in') {
    const visited = new Set<string>();
    const check = (child: string) => {
      if (visited.has(child)) return;
      visited.add(child);
      for (const row of next.inventory) {
        if (row.cardId !== child || !row.containerId) continue;
        const issue = containerTransferIssue(next, cards, row.containerId, child, 0);
        if (issue) throw Error(issue);
        check(row.containerId);
      }
    };
    check(containerId);
  }
  return next;
}

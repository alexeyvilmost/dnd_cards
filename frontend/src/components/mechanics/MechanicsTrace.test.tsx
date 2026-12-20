// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import MechanicsTrace from './MechanicsTrace';

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
const render = (value: unknown, invalid = false) => act(() => {
  root.render(<MechanicsTrace value={value} invalid={invalid} kind="spell" />);
});
function select(index: number, value: number) {
  const field = host.querySelectorAll('select')[index];
  act(() => {
    field.value = String(value);
    field.dispatchEvent(new Event('change', {bubbles: true}));
  });
}
const activation = {mode: 'active', cost: [{resource: 'action'}]};

describe('Разбор механики', () => {
  it('показывает отдельные исходы, рост урона и СЛ без броска или изменения сущности', () => {
    const damage = {kind: 'damage', type: 'fire', dice: '1d6', scaling: {per: 'cantrip', dice: '1d6'}};
    const value = {activation, effects: [{resolution: 'save', ability: 'dex', dc: 'spell_save_dc',
      on_fail: [damage], on_success: [{...damage, on_success: 'half'}]}]};
    const before = JSON.stringify(value);
    render(value);
    expect(host.querySelector('[role=alert]')?.textContent).toBeUndefined();
    expect(host.textContent).toContain('Ловкость · СЛ 13');
    expect(host.querySelectorAll('.mechanics-trace__outcomes b')).toHaveLength(2);
    expect(host.textContent).toContain('Половина');
    select(0, 11);
    select(1, 4);
    expect(host.textContent).toContain('СЛ 16');
    expect(host.querySelector('.mechanics-trace__outcomes')?.textContent).toContain('1к6 + 1к6 + 1к6');
    expect(JSON.stringify(value)).toBe(before);
  });

  it('изменяет формулу лечения при выборе более высокой ячейки', () => {
    render({activation, effects: [{resolution: 'auto', result: [
      {kind: 'healing', amount: '2d8 + spellcasting', scaling: {per: 'spell_slot_above', dice: '2d8'}},
    ]}]});
    expect(host.querySelector('[role=alert]')?.textContent).toBeUndefined();
    expect(host.textContent).toContain('лечение 2к8 + 3');
    select(2, 1);
    expect(host.textContent).toContain('лечение 2к8 + 3 + 2к8');
  });

  it('не оставляет прошлый результат при неверной структуре или синтаксической ошибке', () => {
    render({activation, effects: [{resolution: 'auto', result: [{kind: 'healing', amount: '2d4'}]}]});
    expect(host.textContent).toContain('лечение');
    render({activation, effects: [null]});
    expect(host.querySelector('[role=alert]')).toBeTruthy();
    expect(host.textContent).not.toContain('лечение');
    render({activation}, true);
    expect(host.textContent).toContain('Исправьте ошибку');
    expect(host.querySelector('section')).toBeNull();
  });
});

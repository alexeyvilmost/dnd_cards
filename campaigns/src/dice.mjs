import { randomInt } from 'node:crypto';
import { rollFormula } from '../../frontend/src/engine/formula.ts';
import { assert } from './content.mjs';

// A bounded worldbuilding roll uses the same parser and calculation as the sheet.
// It does not execute a combat command or change character resources.
export function roll(formula) {
  assert(typeof formula === 'string' && formula.length <= 120 && /^[\d\s.dк+*/()\-]+$/i.test(formula), 'Пример формулы: 2d6 + 3. Допустимы числа, кости, скобки и + − * /');
  let dice = 0;
  for (const match of formula.matchAll(/(\d*)[dк](\d+)/gi)) {
    dice += Number(match[1] || 1);
    assert(dice <= 200 && Number(match[2]) >= 2 && Number(match[2]) <= 1000000, 'Допускается до 200 костей с 2–1000000 гранями');
  }
  try {
    const result = rollFormula(formula.toLowerCase().replace(/к/g, 'd'), { rng: () => randomInt(0, 2 ** 32) / 2 ** 32 });
    assert(Number.isFinite(result.total), 'Формула не даёт конечного числа');
    return result;
  } catch (error) { throw Object.assign(error, { status: 400 }); }
}

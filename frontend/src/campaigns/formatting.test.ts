import { describe, expect, it } from 'vitest';
import { formatMarkdown } from './formatting';

describe('campaign Markdown formatting', () => {
  it('formats only the selected text and returns the insertion caret', () => {
    const result = formatMarkdown('До крепости — день пути.', { start: 3, end: 11 }, 'bold');
    expect(result.text).toBe('До **крепости** — день пути.');
    expect(result.start).toBe(15);
    expect(result.end).toBe(result.start);
  });
  it('preserves both lines of a quote and the surrounding prose', () => {
    expect(formatMarkdown('До\nРаз\nДва\nПосле', { start: 3, end: 10 }, 'quote').text).toBe('До\n\n> Раз\n> Два\n\nПосле');
  });
  it('turns separate selected lines into a numbered list', () => {
    expect(formatMarkdown('Лес\nПорт\nХрам', { start: 0, end: 13 }, 'numbered').text).toBe('\n1. Лес\n2. Порт\n3. Храм\n');
  });
  it('uses a secret block without losing the selected text', () => {
    expect(formatMarkdown('Пароль: рассвет', { start: 0, end: 15 }, 'secret').text).toBe('\n:::secret\nПароль: рассвет\n:::\n');
  });
  it('wraps a selected formula and supplies a default at an empty caret', () => {
    expect(formatMarkdown('Урон 3d8 + 2!', { start: 5, end: 12 }, 'dice').text).toBe('Урон {{roll:3d8 + 2}}!');
    expect(formatMarkdown('', { start: 0, end: 0 }, 'dice').text).toBe('{{roll:2d6 + 3}}');
  });
});

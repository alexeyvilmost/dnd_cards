export type TextFormat = 'bold' | 'italic' | 'strike' | 'heading' | 'subheading' | 'quote' | 'bullet' | 'numbered' | 'secret' | 'code' | 'dice';
export const TEXT_FORMATS: { id: TextFormat; label: string }[] = [
  { id: 'bold', label: 'Жирный' }, { id: 'italic', label: 'Курсив' }, { id: 'strike', label: 'Зачёркнутый' },
  { id: 'heading', label: 'Заголовок' }, { id: 'subheading', label: 'Подзаголовок' },
  { id: 'quote', label: 'Цитата' }, { id: 'bullet', label: 'Маркированный список' }, { id: 'numbered', label: 'Нумерованный список' },
  { id: 'secret', label: 'Секрет мастера' }, { id: 'code', label: 'Код' }, { id: 'dice', label: 'Бросок костей' },
];
export function formatMarkdown(text: string, selection: { start: number; end: number }, format: TextFormat) {
  const start = Math.max(0, Math.min(text.length, selection.start));
  const end = Math.max(start, Math.min(text.length, selection.end));
  const selected = text.slice(start, end);
  let value: string;
  if (format === 'dice') value = `{{roll:${selected || '2d6 + 3'}}}`;
  else if (format === 'secret') value = `\n:::secret\n${selected || 'Только для мастера'}\n:::\n`;
  else if (['heading', 'subheading', 'quote', 'bullet', 'numbered'].includes(format)) {
    const prefix = { heading: '## ', subheading: '### ', quote: '> ', bullet: '- ', numbered: '1. ' }[format as 'heading'];
    value = '\n' + (selected || (format === 'heading' || format === 'subheading' ? 'Заголовок' : 'Текст')).split('\n').map((line, i) => `${format === 'numbered' ? `${i + 1}. ` : prefix}${line}`).join('\n') + '\n';
  } else {
    const marker = { bold: '**', italic: '*', strike: '~~', code: '`' }[format as 'bold'];
    value = `${marker}${selected || 'текст'}${marker}`;
  }
  return { text: text.slice(0, start) + value + text.slice(end), start: start + value.length, end: start + value.length };
}

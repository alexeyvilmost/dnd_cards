import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getSettings } from './settings';

describe('фоновая музыка', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('выключена без сохранённой громкости и сохраняет выбор пользователя', () => {
    const getItem = vi.fn<() => string | null>().mockReturnValue(null);
    vi.stubGlobal('localStorage', { getItem });
    expect(getSettings().audioMusic).toBe(0);
    getItem.mockReturnValue(JSON.stringify({ audioEffects: .6 }));
    expect(getSettings()).toMatchObject({ audioMusic: 0, audioEffects: .6, audioEnabled: true });
    getItem.mockReturnValue(JSON.stringify({ audioMusic: .3 }));
    expect(getSettings().audioMusic).toBe(.3);
  });
});

describe('настройка ручного добавления в лист', () => {
  let stored: string | null;

  beforeEach(() => {
    stored = null;
    vi.stubGlobal('localStorage', {
      getItem: () => stored,
      setItem: (_key: string, value: string) => { stored = value; },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('включена по умолчанию, включая старый localStorage без нового поля', () => {
    expect(getSettings().allowSheetEntityAdditions).toBe(true);
    stored = JSON.stringify({ diceDialog: false });
    expect(getSettings().allowSheetEntityAdditions).toBe(true);
  });

  it('уважает явное отключение', () => {
    stored = JSON.stringify({ allowSheetEntityAdditions: false });
    expect(getSettings().allowSheetEntityAdditions).toBe(false);
  });
});

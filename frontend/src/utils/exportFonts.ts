import { getFontEmbedCSS } from 'html-to-image';

// html-to-image не реэкспортирует Options — выводим тип из сигнатуры getFontEmbedCSS
type Options = NonNullable<Parameters<typeof getFontEmbedCSS>[1]>;

const CARD_FONT = 'Pangolin';
/** Размеры, встречающиеся на карточке (заголовок, описание, футер). */
const CARD_FONT_SIZES_PX = [10, 11, 12, 13, 14, 16, 18, 20, 22, 24];

/** Дожидается загрузки Pangolin — document.fonts.ready этого не гарантирует для webfont. */
export async function waitForCardFonts(): Promise<void> {
  await document.fonts.ready;
  await Promise.all(
    CARD_FONT_SIZES_PX.map((size) => document.fonts.load(`400 ${size}px ${CARD_FONT}`))
  );
}

export async function waitForCardImages(container: HTMLElement): Promise<void> {
  await Promise.all(
    Array.from(container.querySelectorAll('img')).map((img) =>
      img.complete
        ? Promise.resolve()
        : new Promise<void>((resolve) => {
            img.addEventListener('load', () => resolve(), { once: true });
            img.addEventListener('error', () => resolve(), { once: true });
          })
    )
  );
}

/** ~400+ DPI при захвате карты 198×280 px (реальный размер 52.5×74.25 mm). */
export const CARD_EXPORT_PIXEL_RATIO = 5;

/** Fit only a print capture, preserving the configured font whenever it fits.
 * The region clips at its padding box, so measure the actual visible bottom
 * rather than subtracting decorative bottom padding a second time. */
export function fitCardCaptureText(node: HTMLElement): void {
  for (const text of node.querySelectorAll<HTMLElement>('[data-card-capture-text]')) {
    const region = text.closest<HTMLElement>('[data-card-description-region]');
    if (!region) continue;
    let fontSize = parseFloat(getComputedStyle(text).fontSize);
    const minimum = Math.min(7, fontSize);
    const fits = () => text.scrollHeight <= region.getBoundingClientRect().bottom - text.getBoundingClientRect().top + 0.5
      && text.scrollWidth <= text.clientWidth + 1;
    while (!fits() && fontSize > minimum) {
      fontSize = Math.max(minimum, fontSize - 0.25);
      text.style.fontSize = `${fontSize}px`;
    }
    if (!fits()) throw new Error('Описание карточки не помещается в печатный формат. Уменьшите текст или выберите расширенную карточку.');
  }
}

export async function getCardCaptureOptions(node: HTMLElement): Promise<Options> {
  await waitForCardFonts();
  await waitForCardImages(node);
  const fontEmbedCSS = await getFontEmbedCSS(node);
  return {
    pixelRatio: CARD_EXPORT_PIXEL_RATIO,
    backgroundColor: '#ffffff',
    cacheBust: true,
    fontEmbedCSS,
  };
}

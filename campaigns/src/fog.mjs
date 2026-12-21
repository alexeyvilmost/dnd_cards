import { join } from 'node:path';
import sharp from 'sharp';
import appearance from '../../frontend/src/campaigns/appearanceCatalog.json' with { type: 'json' };
import { assert } from './content.mjs';

// Obscure the source at full resolution *before* resizing. Scaling the original
// first can mix hidden pixels into the edges of visible cells.
async function render(uploads, row, cells) {
  const side = appearance.fogSide;
  const { width, height } = row;
  const blocks = cells.map(cell => {
    const column = cell % side, line = Math.floor(cell / side);
    const x = Math.floor(column * width / side), y = Math.floor(line * height / side);
    const w = Math.ceil((column + 1) * width / side) - x, h = Math.ceil((line + 1) * height / side) - y;
    return `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="#101813"/>`;
  });
  const input = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${blocks.join('')}</svg>`);
  const masked = await sharp(join(uploads, row.blob, 'original')).rotate()
    .composite([{ input }]).png({ compressionLevel: 1 }).toBuffer();
  return sharp(masked).resize({ width: 2048, height: 2048, fit: 'inside', withoutEnlargement: true }).webp().toBuffer();
}

export function mapPreview(uploads) {
  const cache = new Map();
  let queue = Promise.resolve();
  return row => {
    // Two links may show different parts of the exact same map revision.
    // Reuse a render only when the effective hidden pixels match.
    const cells = JSON.parse(row.content).fog;
    const key = row.blob + ':' + row.revision + ':' + cells.join(',');
    if (cache.has(key)) return cache.get(key);
    assert(cache.size < 12, 'Карты готовятся, повторите запрос немного позже', 429);
    const promise = queue.then(() => render(uploads, row, cells));
    cache.set(key, promise);
    // At most one full-resolution operation in memory. Drop failed entries.
    queue = promise.then(() => {
      if (cache.size > 6) cache.delete(cache.keys().next().value);
    }, () => { cache.delete(key); });
    return promise;
  };
}

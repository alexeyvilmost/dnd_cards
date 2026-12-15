import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Keep PDF decoding assets local, including CJK maps and image codecs. Uploaded
// documents are never sent to an external viewer or CDN.
export function campaignPdfAssets() {
  const root = new URL('../node_modules/pdfjs-dist/', import.meta.url);
  const { version } = JSON.parse(readFileSync(new URL('package.json', root), 'utf8'));
  const files = new Map();
  for (const folder of ['cmaps', 'standard_fonts', 'wasm']) {
    const directory = new URL(`${folder}/`, root);
    for (const file of readdirSync(directory, { withFileTypes: true })) {
      if (file.isFile()) files.set(`campaigns-pdf/${version}/${folder}/${file.name}`, fileURLToPath(new URL(file.name, directory)));
    }
  }
  return {
    name: 'campaign-pdf-assets',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const source = files.get((req.url || '').split('?')[0].slice(1));
        if (!source) return next();
        res.setHeader('Content-Type', source.endsWith('.wasm') ? 'application/wasm' : 'application/octet-stream');
        res.end(readFileSync(source));
      });
    },
    generateBundle() {
      for (const [fileName, source] of files) this.emitFile({ type: 'asset', fileName, source: readFileSync(source) });
    },
  };
}

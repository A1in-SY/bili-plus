import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { build } from 'esbuild';

const { version } = JSON.parse(await readFile('package.json', 'utf8'));
const manifest = JSON.parse(await readFile('manifest.json', 'utf8'));

await build({
  entryPoints: {
    background: 'src/background.js',
    dynamic: 'src/dynamic/index.js',
    'dynamic-page': 'src/dynamic/page.js',
    im: 'src/im/index.js',
    ip: 'src/ip/index.js',
    'ip-page': 'src/ip/page.js',
    popup: 'src/popup/index.js',
    share: 'src/share/index.js',
    subtitle: 'src/subtitle/index.js',
  },
  bundle: true,
  format: 'iife',
  target: `chrome${manifest.minimum_chrome_version}`,
  outdir: 'dist',
});

await mkdir('dist', { recursive: true });
await mkdir('dist/licenses', { recursive: true });
await Promise.all([
  writeFile('dist/manifest.json', JSON.stringify({ ...manifest, version }, null, 2) + '\n'),
  cp('src/popup/popup.html', 'dist/popup.html'),
  cp('src/popup/popup.css', 'dist/popup.css'),
  cp('src/icons', 'dist/icons', { recursive: true }),
  cp('node_modules/qrcode/license', 'dist/licenses/qrcode.txt'),
  cp('node_modules/dijkstrajs/LICENSE.md', 'dist/licenses/dijkstrajs.txt'),
]);

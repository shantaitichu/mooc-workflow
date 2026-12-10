import { build } from 'esbuild';
import { copyFile } from 'node:fs/promises';
import path from 'node:path';
const out = path.join(process.env.MOOC_BUILD_ROOT ?? '.', 'dist-server');
await build({
  entryPoints: ['server/index.ts'],
  outfile: path.join(out, 'index.mjs'),
  platform: 'node',
  format: 'esm',
  bundle: true,
  packages: 'external',
  sourcemap: true,
});
await copyFile('server/plugins/local-presenter/local-model.py', path.join(out, 'local-model.py'));

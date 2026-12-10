import { build } from 'esbuild';
import path from 'node:path';
const out = path.join(process.env.MOOC_BUILD_ROOT ?? '.', 'dist-desktop');
await build({
  entryPoints: ['desktop/main.ts'],
  outfile: path.join(out, 'main.cjs'),
  platform: 'node',
  format: 'cjs',
  bundle: true,
  packages: 'external',
  sourcemap: true,
});
await build({
  entryPoints: ['desktop/preload.ts'],
  outfile: path.join(out, 'preload.cjs'),
  platform: 'node',
  format: 'cjs',
  bundle: true,
  external: ['electron'],
});

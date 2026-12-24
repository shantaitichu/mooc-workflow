import { build } from 'esbuild';
import { copyFile } from 'node:fs/promises';
await build({
  entryPoints: ['server/index.ts'],
  outfile: 'dist-server/index.mjs',
  platform: 'node',
  format: 'esm',
  bundle: true,
  packages: 'external',
  sourcemap: true,
});
await copyFile('server/plugins/local-presenter/minimax-motion.py', 'dist-server/minimax-motion.py');
await copyFile('server/plugins/local-presenter/local-model.py', 'dist-server/local-model.py');

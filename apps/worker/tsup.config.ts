import { defineConfig } from 'tsup';

// Bundle workspace packages into plain JavaScript; keep npm dependencies external.
export default defineConfig({
  entry: { main: 'src/main.ts', migrate: '../../packages/db/src/migrate.ts', seed: '../../packages/db/src/seed.ts' },
  format: ['esm'],
  platform: 'node',
  target: 'node24',
  outDir: 'dist',
  clean: true,
  noExternal: [/^@kin\//, /^better-auth/, /^@better-auth\//, /^@noble\//],
  splitting: false,
  sourcemap: true,
});

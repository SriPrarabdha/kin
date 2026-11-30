import { defineConfig } from 'tsup';

export default defineConfig({
  entry: { main: 'src/main.ts' },
  format: ['esm'],
  platform: 'node',
  target: 'node24',
  outDir: 'dist',
  clean: true,
  noExternal: [/^@kin\//, /^better-auth/, /^@better-auth\//, /^@noble\//],
  external: ['sherpa-onnx-node'],
  splitting: false,
  sourcemap: true,
});

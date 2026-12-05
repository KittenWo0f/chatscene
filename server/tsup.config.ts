import { defineConfig } from 'tsup';

// Общий пакет @chatscene/shared (TS-исходники) вшивается в бандл; остальные зависимости — из node_modules.
export default defineConfig({
  entry: ['src/main.ts'],
  format: ['esm'],
  target: 'node20',
  clean: true,
  splitting: false,
  noExternal: ['@chatscene/shared'],
});

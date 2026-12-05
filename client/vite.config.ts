import { defineConfig } from 'vite';

// VITE_BASE — подпуть GitHub Pages (например, /repo-name/); задаётся в GitHub Actions.
export default defineConfig({
  base: process.env.VITE_BASE ?? './',
  server: { port: 5173 },
  build: { target: 'es2022', chunkSizeWarningLimit: 1500 },
});

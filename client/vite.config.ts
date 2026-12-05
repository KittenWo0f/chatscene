import { defineConfig } from 'vite';

// VITE_BASE — подпуть GitHub Pages (например, /repo-name/); задаётся в GitHub Actions.
export default defineConfig({
  base: process.env.VITE_BASE ?? './',
  server: { host: '0.0.0.0', port: 3000 },
  build: { target: 'es2022', chunkSizeWarningLimit: 1500 },
});

import { defineConfig } from 'vite';

const apiTarget = `http://127.0.0.1:${process.env.VITE_API_PORT ?? process.env.PORT ?? 3000}`;

// VITE_BASE — подпуть GitHub Pages (например, /repo-name/); задаётся в GitHub Actions.
export default defineConfig({
  base: process.env.VITE_BASE ?? './',
  server: {
    host: '0.0.0.0',
    port: 3000,
    proxy: {
      '/api': apiTarget,
      '/auth': apiTarget,
      '/emote': apiTarget,
      '/yt-meta': apiTarget,
      '/tweet-meta': apiTarget,
      '/tg-meta': apiTarget,
      '/img-check': apiTarget,
    },
  },
  build: { target: 'es2022', chunkSizeWarningLimit: 1500 },
});

import { defineConfig } from 'vite';

// base './' makes the built site work from any GitHub Pages path (https://<user>.github.io/<repo>/).
export default defineConfig({
  base: './',
  build: {
    target: 'es2022',
    outDir: 'dist',
    sourcemap: false,
    modulePreload: { polyfill: false },
    chunkSizeWarningLimit: 2500,
  },
  preview: {
    // Used only by the automated tests: a fake GitHub API on the same address.
    proxy: process.env.JIF_MOCK_API ? { '/mockapi': { target: process.env.JIF_MOCK_API, rewrite: (p) => p.replace(/^\/mockapi/, '') } } : undefined,
  },
});

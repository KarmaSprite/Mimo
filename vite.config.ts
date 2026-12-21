import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

import { version } from './package.json';

export default defineConfig({
  define: { 'import.meta.env.MIMO_VERSION': JSON.stringify(version.replace(/-alpha\.(\d+)$/, '（α$1）')) },
  plugins: [react()],
  clearScreen: false,
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (/\/node_modules\/(react|react-dom|scheduler)\//.test(id)) return 'react';
          if (/\/node_modules\/(@tiptap\/|prosemirror-)/.test(id)) return 'editor';
        },
      },
    },
  },
  server: {
    host: 'localhost',
    port: 1420,
    strictPort: true,
    watch: { ignored: ['**/src-tauri/**', '**/target/**'] },
  },
});

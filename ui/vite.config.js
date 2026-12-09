import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import path from 'node:path';

const root = path.resolve(__dirname);

export default defineConfig({
  root,
  base: './',
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@': path.join(root, 'src'),
      // 样式继续用现有那份，避免两份 CSS 漂移
      '@styles': path.resolve(root, '..', 'renderer', 'styles.css'),
    },
  },
  server: {
    port: 5273,
    strictPort: true,
    fs: { allow: [path.resolve(root, '..')] },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'chrome142',
    sourcemap: false,
  },
});
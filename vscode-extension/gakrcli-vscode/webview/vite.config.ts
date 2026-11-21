import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'path';

/**
 * Single entry: the terminal webview.
 *
 * The extension's CSP allows scripts by nonce only, so the bundle must be
 * self-contained — hence inlineDynamicImports and one JS file.
 */
export default defineConfig({
  plugins: [react()],
  root: __dirname,
  build: {
    outDir: resolve(__dirname, '..', 'dist', 'webview'),
    emptyOutDir: true,
    rollupOptions: {
      input: resolve(__dirname, 'terminal.html'),
      output: {
        entryFileNames: 'terminal.js',
        assetFileNames: 'terminal.[ext]',
        inlineDynamicImports: true,
      },
    },
  },
});

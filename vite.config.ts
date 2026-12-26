import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Relative base keeps every asset working on GitHub Pages project sites
// (https://<user>.github.io/nano-opus/) and on localhost.
export default defineConfig({
  base: './',
  plugins: [react()],
  build: {
    target: 'es2022',
    sourcemap: false,
  },
  optimizeDeps: {
    exclude: ['onnxruntime-web'],
  },
});

import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  plugins: [react()],
  optimizeDeps: { include: ['saxes'] },
  build: {
    rolldownOptions: {
      input: ['index.html', 'google-calendar-callback.html'].map(file => fileURLToPath(new URL(file, import.meta.url))),
    },
  },
});

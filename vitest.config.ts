import { defineConfig } from 'vitest/config';

// Keep Vitest in plain Node so it does not load the Cloudflare Vite plugin
// (which is only needed for the app dev server and production build).
export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
  },
});

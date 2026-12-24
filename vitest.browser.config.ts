import { defineConfig } from 'vitest/config';

// Layout and scrolling, which jsdom doesn't do: the built page in the Chrome this machine has.
export default defineConfig({
  test: {
    include: ['tests/browser/**/*.test.ts'],
    globalSetup: 'tests/browser/build.ts',
    testTimeout: 30_000,
    // Longer than Chrome gets to start, so that says why when it doesn't.
    hookTimeout: 90_000,
  },
});

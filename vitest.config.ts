import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: process.env.DOCKER ? ['test/docker/**/*.test.ts'] : ['test/*.test.ts'],
  },
});

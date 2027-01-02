import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: process.env.DOCKER ? ['test/docker/**/*.test.ts'] : ['test/*.test.ts'],
    // Each file builds the sandbox image it needs, which removes the one another file uses.
    fileParallelism: !process.env.DOCKER,
  },
});

import { defineConfig } from 'vitest/config';

export default defineConfig({
  root: __dirname,
  cacheDir: '../../node_modules/.vite/infra-hub',
  test: {
    name: 'hub-infra',
    watch: false,
    environment: 'node',
    include: ['src/**/*.spec.ts'],
    reporters: ['default'],
    // Synthesizing the three stacks with cdk-nag can pass the default 5 s on a cold run.
    testTimeout: 60_000,
  },
});

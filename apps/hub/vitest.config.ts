import { defineConfig } from 'vite';
import { nxViteTsPaths } from '@nx/vite/plugins/nx-tsconfig-paths.plugin';

// Not vite.config.ts, so @nx/vite does not infer a build target; webpack builds the hub.
export default defineConfig({
  root: __dirname,
  cacheDir: '../../node_modules/.vite/apps/hub',
  plugins: [nxViteTsPaths()],
  test: {
    name: 'hub',
    watch: false,
    globals: true,
    environment: 'node',
    include: ['src/**/*.{test,spec}.{js,mjs,cjs,ts,mts,cts}'],
    reporters: ['default'],
    coverage: {
      reportsDirectory: '../../coverage/apps/hub',
      provider: 'v8',
      // Who gets in, for how long, and what they may do at a site is the hub's whole job.
      include: [
        'src/app/auth/**',
        'src/app/people/**',
        'src/app/identity/**',
        'src/app/tickets/**',
        'src/app/sites/**',
        'src/app/proxy/**',
        'src/app/system/**',
      ],
      exclude: [
        '**/*.module.ts',
        '**/*.controller.ts',
        '**/dto/**',
        '**/models.ts',
        '**/*.fixtures.ts',
      ],
      thresholds: { lines: 90, functions: 90, branches: 85, statements: 90 },
    },
  },
});

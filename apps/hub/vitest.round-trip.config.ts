import { defineConfig } from 'vite';
import { nxViteTsPaths } from '@nx/vite/plugins/nx-tsconfig-paths.plugin';
import swc from 'unplugin-swc';

// Borrows the server's throwaway Postgres by path, so both apps test against the same container setup.
export default defineConfig({
  root: __dirname,
  cacheDir: '../../node_modules/.vite/apps/hub-round-trip',
  // SWC, not esbuild, because the API spec boots the real AppModule and Nest injects by decorator metadata.
  plugins: [nxViteTsPaths(), swc.vite({ module: { type: 'es6' } })],
  test: {
    name: 'hub-migration-round-trip',
    watch: false,
    globals: true,
    environment: 'node',
    include: [
      'src/migrations/round-trip/**/*.round-trip.ts',
      'src/**/*.postgres.ts',
    ],
    globalSetup: ['../server/src/migrations/round-trip/throwaway-postgres.ts'],
    bail: 1,
    testTimeout: 60_000,
    reporters: ['default'],
  },
});

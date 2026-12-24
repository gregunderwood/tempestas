import nx from '@nx/eslint-plugin';

export default [
  ...nx.configs['flat/base'],
  ...nx.configs['flat/typescript'],
  ...nx.configs['flat/javascript'],
  {
    ignores: [
      '**/dist',
      '**/sandbox/run',
      '**/vite.config.*.timestamp*',
      '**/vitest.config.*.timestamp*',
    ],
  },
  {
    files: ['**/*.ts', '**/*.tsx', '**/*.js', '**/*.jsx'],
    rules: {
      '@nx/enforce-module-boundaries': [
        'error',
        {
          enforceBuildableLibDependency: true,
          allow: ['^.*/eslint(\\.base)?\\.config\\.[cm]?[jt]s$'],
          depConstraints: [
            {
              // A browser bundle takes only the shared contract and logic with no framework, never a Node library.
              sourceTag: 'platform:browser',
              onlyDependOnLibsWithTags: ['type:domain', 'type:shared-library'],
            },
            {
              sourceTag: 'type:app',
              onlyDependOnLibsWithTags: [
                'type:domain',
                'type:node-library',
                'type:shared-library',
              ],
            },
            {
              sourceTag: 'type:node-library',
              onlyDependOnLibsWithTags: ['type:domain', 'type:node-library'],
            },
            {
              // Plain logic both a browser and the server run, so no framework and nothing of Node's.
              sourceTag: 'type:shared-library',
              onlyDependOnLibsWithTags: ['type:domain'],
              bannedExternalImports: [
                '@angular/*',
                '@nestjs/*',
                'typeorm',
                'class-validator',
                'class-transformer',
                'mqtt',
                'socket.io',
                'socket.io-client',
                'rxjs',
                'node:*',
              ],
            },
            {
              sourceTag: 'type:e2e',
              onlyDependOnLibsWithTags: ['type:domain'],
            },
            {
              // Interfaces and consts only, so the web app, API and Python agents can all consume it.
              sourceTag: 'type:domain',
              onlyDependOnLibsWithTags: ['type:domain'],
              bannedExternalImports: [
                '@angular/*',
                '@nestjs/*',
                'typeorm',
                'class-validator',
                'class-transformer',
                'mqtt',
                'socket.io',
                'socket.io-client',
                'rxjs',
              ],
            },
          ],
        },
      ],
    },
  },
];

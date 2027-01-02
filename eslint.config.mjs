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
              // A browser bundle takes only the shared contract, logic with no framework and Angular pieces, never a Node library.
              sourceTag: 'platform:browser',
              onlyDependOnLibsWithTags: [
                'type:domain',
                'type:shared-library',
                'type:util-library',
                'type:ui-library',
                'type:data-library',
                'type:feature-library',
              ],
            },
            {
              sourceTag: 'platform:node',
              onlyDependOnLibsWithTags: [
                'type:domain',
                'type:node-library',
                'type:shared-library',
              ],
            },
            {
              // The only kind of app that may load the web app's features and data.
              sourceTag: 'type:web-shell',
              onlyDependOnLibsWithTags: [
                'type:domain',
                'type:shared-library',
                'type:util-library',
                'type:ui-library',
                'type:data-library',
                'type:feature-library',
              ],
            },
            {
              // Never another feature, so a host can leave one out without breaking the rest.
              sourceTag: 'type:feature-library',
              onlyDependOnLibsWithTags: [
                'type:domain',
                'type:shared-library',
                'type:util-library',
                'type:ui-library',
                'type:data-library',
              ],
            },
            {
              sourceTag: 'type:data-library',
              onlyDependOnLibsWithTags: [
                'type:domain',
                'type:shared-library',
                'type:util-library',
              ],
            },
            {
              sourceTag: 'type:app',
              onlyDependOnLibsWithTags: [
                'type:domain',
                'type:node-library',
                'type:shared-library',
                'type:ui-library',
              ],
            },
            {
              sourceTag: 'type:ui-library',
              onlyDependOnLibsWithTags: [
                'type:domain',
                'type:shared-library',
                'type:util-library',
              ],
            },
            {
              sourceTag: 'type:util-library',
              onlyDependOnLibsWithTags: [
                'type:domain',
                'type:shared-library',
                'type:util-library',
              ],
            },
            {
              sourceTag: 'type:node-library',
              onlyDependOnLibsWithTags: [
                'type:domain',
                'type:node-library',
                'type:shared-library',
              ],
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

import nx from '@nx/eslint-plugin';

const plainBrowserLogic = [
  'type:domain',
  'type:shared-library',
  'type:util-library',
];

const whatAFeatureIsBuiltFrom = [
  ...plainBrowserLogic,
  'type:ui-library',
  'type:data-library',
];

const everyBrowserLibrary = [
  ...whatAFeatureIsBuiltFrom,
  'type:feature-library',
];

const everyNodeLibrary = [
  'type:domain',
  'type:node-library',
  'type:shared-library',
];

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
              onlyDependOnLibsWithTags: everyBrowserLibrary,
            },
            {
              sourceTag: 'platform:node',
              onlyDependOnLibsWithTags: everyNodeLibrary,
            },
            {
              // The only kind of app that may load the web app's features and data.
              sourceTag: 'type:web-shell',
              onlyDependOnLibsWithTags: everyBrowserLibrary,
            },
            {
              // Never another feature, so a host can leave one out without breaking the rest.
              sourceTag: 'type:feature-library',
              onlyDependOnLibsWithTags: whatAFeatureIsBuiltFrom,
            },
            {
              sourceTag: 'type:data-library',
              onlyDependOnLibsWithTags: plainBrowserLogic,
            },
            {
              sourceTag: 'type:app',
              onlyDependOnLibsWithTags: [
                ...everyNodeLibrary,
                'type:ui-library',
              ],
            },
            {
              sourceTag: 'type:ui-library',
              onlyDependOnLibsWithTags: plainBrowserLogic,
            },
            {
              sourceTag: 'type:util-library',
              onlyDependOnLibsWithTags: plainBrowserLogic,
            },
            {
              sourceTag: 'type:node-library',
              onlyDependOnLibsWithTags: everyNodeLibrary,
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

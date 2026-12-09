import playwright from 'eslint-plugin-playwright';
import baseConfig from '../../eslint.config.mjs';

// Captures of the e2e app are public by URL, so its fixtures name made-up nodes instead of these.
const REAL_HOST_NAMES = ['elantris', 'patji', 'braize', 'taldain'];
const REAL_HOST_NAME_PATTERN = `/${REAL_HOST_NAMES.join('|')}/i`;
const REAL_HOST_NAME_MESSAGE =
  'Name a made-up node, such as north-pi, from the sandbox sample site: a real host name would reach PR captures.';

export default [
  {
    ...playwright.configs['flat/recommended'],
    files: ['src/**/*.ts'],
    rules: {
      ...playwright.configs['flat/recommended'].rules,
      'playwright/expect-expect': [
        'warn',
        { assertFunctionPatterns: ['^should[A-Z]', '^recordWalkthrough$'] },
      ],
    },
  },
  ...baseConfig,
  {
    files: ['**/*.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: `Literal[value=${REAL_HOST_NAME_PATTERN}]`,
          message: REAL_HOST_NAME_MESSAGE,
        },
        {
          selector: `TemplateElement[value.raw=${REAL_HOST_NAME_PATTERN}]`,
          message: REAL_HOST_NAME_MESSAGE,
        },
      ],
    },
  },
];

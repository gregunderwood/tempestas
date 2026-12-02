import playwright from 'eslint-plugin-playwright';
import baseConfig from '../../eslint.config.mjs';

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
];

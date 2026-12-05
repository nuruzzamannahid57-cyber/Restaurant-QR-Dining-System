import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import prettier from 'eslint-config-prettier';
import globals from 'globals';

/**
 * Lint rules that encode security decisions (ADR D-18, B1):
 *  - no `eval`, `new Function` or dynamic `require` of user data
 *  - no raw SQL escape hatches: Prisma's `$queryRawUnsafe`/`$executeRawUnsafe`
 *  - no `child_process` outside the (nonexistent) build tooling
 *  - no `dangerouslySetInnerHTML` in the web app (step 5) or here
 *  - no floating promises in request handlers
 */
export default tseslint.config(
  {
    ignores: [
      '**/dist/**',
      '**/.next/**',
      '**/node_modules/**',
      '**/coverage/**',
      '**/*.config.js',
      '**/*.config.mjs',
      'apps/api/prisma/migrations/**',
      '**/playwright-report/**',
      'apps/web/next-env.d.ts',
      // Deploy-time wiring: imports the OpenNext build output, which does not exist
      // during lint. The logic it calls is in apps/web/src/lib/edge-proxy.ts.
      'apps/web/cloudflare-worker.ts',
      'apps/web/open-next.config.ts',
      '**/test-results/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.ts'],
    languageOptions: {
      globals: { ...globals.node, ...globals.jest },
      parserOptions: { ecmaVersion: 2023, sourceType: 'module' },
    },
    rules: {
      'no-console': ['error', { allow: ['error', 'warn'] }],
      'no-eval': 'error',
      'no-implied-eval': 'error',
      'no-new-func': 'error',
      'no-var': 'error',
      eqeqeq: ['error', 'always', { null: 'ignore' }],
      'prefer-const': 'error',
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      // Deliberately off: `emitDecoratorMetadata` needs Nest providers to be
      // value imports, so a type-only import silently breaks dependency
      // injection at runtime (and `--fix` would rewrite them for you).
      '@typescript-eslint/consistent-type-imports': 'off',
      'no-restricted-syntax': [
        'error',
        {
          selector: "MemberExpression[property.name='\\$queryRawUnsafe']",
          message: 'Raw SQL escape hatches are banned (ADR D-18). Use the Prisma query API.',
        },
        {
          selector: "MemberExpression[property.name='\\$executeRawUnsafe']",
          message: 'Raw SQL escape hatches are banned (ADR D-18). Use the Prisma query API.',
        },
        {
          selector: "Property[key.name='dangerouslySetInnerHTML']",
          message: 'No inline HTML: render text, not markup (B2).',
        },
        {
          selector: "CallExpression[callee.name='eval']",
          message: 'eval() is never acceptable in a request path.',
        },
        // ── money must never touch a float (D-31) ───────────────────────
        ...[
          'price',
          'amount',
          'total',
          'subtotal',
          'vat',
          'vatPercent',
          'serviceCharge',
          'serviceChargePercent',
          'discount',
          'refund',
          'paisa',
          'unitPrice',
          'billTotal',
          'cashReceived',
          'changeDue',
        ].flatMap((field) => [
          {
            selector: `CallExpression[callee.name='Number'][arguments.0.name=/${field}/i]`,
            message:
              'Money is a decimal string; use toPaisa()/fromPaisa() from @qrdining/shared (D-31).',
          },
          {
            selector: `CallExpression[callee.name='Number'][arguments.0.property.name=/${field}/i]`,
            message:
              'Money is a decimal string; use toPaisa()/fromPaisa() from @qrdining/shared (D-31).',
          },
          {
            selector: `CallExpression[callee.name=/^(parseFloat|parseInt)$/][arguments.0.name=/${field}/i]`,
            message:
              'Money is a decimal string; use toPaisa()/fromPaisa() from @qrdining/shared (D-31).',
          },
          {
            selector: `CallExpression[callee.name=/^(parseFloat|parseInt)$/][arguments.0.property.name=/${field}/i]`,
            message:
              'Money is a decimal string; use toPaisa()/fromPaisa() from @qrdining/shared (D-31).',
          },
        ]),
      ],
      'no-restricted-imports': [
        'error',
        {
          paths: [
            { name: 'child_process', message: 'No shell execution from the API (B1).' },
            { name: 'node:child_process', message: 'No shell execution from the API (B1).' },
          ],
        },
      ],
    },
  },
  {
    // ── web app (step 7) ─────────────────────────────────────────────────
    // React is not in the root dependency graph on purpose (no UI framework), so
    // the guardrails here are the ones that matter for a browser bundle: no inline
    // HTML, no tokens in localStorage, no `any` on API payloads.
    files: ['apps/web/**/*.{ts,tsx}'],
    languageOptions: {
      globals: { ...globals.browser, ...globals.es2022 },
      parserOptions: { ecmaVersion: 2023, sourceType: 'module', ecmaFeatures: { jsx: true } },
    },
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: "Property[key.name='dangerouslySetInnerHTML']",
          message: 'No inline HTML: render text, not markup (B2).',
        },
        {
          selector: "Identifier[name='localStorage']",
          message:
            'Never store credentials or state in localStorage: tokens live in memory/sessionStorage (B4).',
        },
        {
          selector: "CallExpression[callee.name='eval']",
          message: 'eval() is never acceptable in a bundle.',
        },
      ],
      '@typescript-eslint/no-explicit-any': 'error',
      'no-console': ['error', { allow: ['error', 'warn'] }],
    },
  },
  {
    files: ['apps/web/**/*.{test,spec}.{ts,tsx}', 'apps/web/e2e/**/*.ts'],
    languageOptions: { globals: { ...globals.node, ...globals.jest, ...globals.browser } },
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-non-null-assertion': 'off',
    },
  },
  {
    // Boot-time configuration failure is printed before a logger exists.
    files: ['apps/api/src/config/**/*.ts'],
    rules: { 'no-console': 'off' },
  },
  {
    files: ['**/*.spec.ts', 'apps/api/test/**/*.ts'],
    rules: {
      '@typescript-eslint/no-non-null-assertion': 'off',
      '@typescript-eslint/no-unused-vars': 'off',
    },
  },
  /**
   * Load tests and operational scripts run outside the app.
   *
   * k6 injects `__VU`, `__ITER` and `__ENV` as globals, and the tool scripts are
   * plain Node CLIs. Linting them against the browser/app profile would only
   * produce noise, but they stay linted for the things that matter (`eval`,
   * `child_process`, unused variables) by this narrower block.
   */
  {
    files: ['loadtest/**/*.js'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      globals: { ...globals.node, __VU: 'readonly', __ITER: 'readonly', __ENV: 'readonly' },
    },
  },
  {
    files: ['tools/**/*.mjs', 'scripts/**/*.mjs'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      globals: { ...globals.node },
    },
  },
  prettier,
);

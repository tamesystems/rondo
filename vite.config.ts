import { resolve } from 'node:path'

import { defineConfig } from 'vite-plus'

import { UNKNOWN_VERSION } from './packages/rondo-packager/src/index.ts'

const ROOT = import.meta.dirname

const baseRestrictedImports = [
  {
    name: 'vitest',
    message: 'Import test utilities from vite-plus/test instead of vitest.',
  },
]

export default defineConfig({
  define: {
    __PLAYER_VERSION__: JSON.stringify(UNKNOWN_VERSION),
    __STACKS_VERSION__: JSON.stringify(UNKNOWN_VERSION),
  },
  resolve: {
    alias: {
      '@tamesystems/rondo-host/testing': resolve(ROOT, 'packages/rondo-host/src/testing.ts'),
      '@tamesystems/rondo-host': resolve(ROOT, 'packages/rondo-host/src/index.ts'),
      '@tamesystems/rondo-ignition-web/runtime': resolve(
        ROOT,
        'packages/rondo-ignition-web/src/runtime-env.ts',
      ),
      '@tamesystems/rondo-ignition-web': resolve(ROOT, 'packages/rondo-ignition-web/src/index.ts'),
      '@tamesystems/rondo-orchestrator/core': resolve(
        ROOT,
        'packages/rondo-orchestrator/src/core.ts',
      ),
      '@tamesystems/rondo-orchestrator': resolve(ROOT, 'packages/rondo-orchestrator/src/index.ts'),
      '@tamesystems/rondo-packager/android': resolve(
        ROOT,
        'packages/rondo-packager/src/android-project.ts',
      ),
      '@tamesystems/rondo-packager/browser': resolve(
        ROOT,
        'packages/rondo-packager/src/browser-zip.ts',
      ),
      '@tamesystems/rondo-packager/ignition': resolve(
        ROOT,
        'packages/rondo-packager/src/ignition-project.ts',
      ),
      '@tamesystems/rondo-packager/vite': resolve(ROOT, 'packages/rondo-packager/src/vite.ts'),
      '@tamesystems/rondo-packager': resolve(ROOT, 'packages/rondo-packager/src/index.ts'),
      '@tamesystems/rondo-stacks/core': resolve(ROOT, 'packages/rondo-stacks/src/core.ts'),
      '@tamesystems/rondo-stacks/scripts': resolve(
        ROOT,
        'packages/rondo-stacks/src/script-runner.ts',
      ),
      '@tamesystems/rondo-stacks': resolve(ROOT, 'packages/rondo-stacks/src/index.ts'),
      '@tamesystems/rondo-ui-native/renderer': resolve(
        ROOT,
        'packages/rondo-ui-native/src/NativeStackRenderer.tsx',
      ),
      '@tamesystems/rondo-ui-native': resolve(ROOT, 'packages/rondo-ui-native/src/index.ts'),
      '@tamesystems/rondo-ui/format': resolve(ROOT, 'packages/rondo-ui/src/format.ts'),
      '@tamesystems/rondo-ui/links': resolve(ROOT, 'packages/rondo-ui/src/links.ts'),
      '@tamesystems/rondo-ui': resolve(ROOT, 'packages/rondo-ui/src/index.ts'),
    },
  },
  oxc: {
    jsx: { runtime: 'automatic', importSource: 'remix/component' },
  },
  fmt: {
    ignorePatterns: [
      'docs/**',
      '.agents/**',
      '**/dist/**',
      'kento-audit-baseline.json',
      'packages/rondo-ui/redwood-tokens.css',
      'packages/rondo-ui/src/kento-tokens.ts',
      'packages/rondo-ui-native/src/kento-tokens.ts',
      'packages/rondo-ui/tokens/**',
    ],
    singleQuote: true,
    semi: false,
    printWidth: 100,
    sortPackageJson: true,
  },
  lint: {
    ignorePatterns: [
      'docs/**',
      '.agents/**',
      '**/dist/**',
      'packages/rondo-ui/src/kento-tokens.ts',
      'packages/rondo-ui-native/src/kento-tokens.ts',
    ],
    jsPlugins: [
      {
        name: 'e1-rules',
        specifier: import.meta.resolve('./scripts/oxlint-e1-rules-plugin.mjs'),
      },
      {
        name: 'kento',
        specifier: import.meta.resolve('@tamesystems/kento/lint'),
      },
    ],
    options: {
      reportUnusedDisableDirectives: 'error',
      typeAware: true,
      typeCheck: true,
    },
    rules: {
      // Intentionally ignored promises must say so with `void`, e.g. `void handle.update()`.
      'typescript/no-floating-promises': 'error',
      'typescript/no-misused-promises': 'error',
      'typescript/switch-exhaustiveness-check': 'error',
      'typescript/ban-ts-comment': [
        'error',
        {
          minimumDescriptionLength: 10,
          'ts-expect-error': 'allow-with-description',
          'ts-ignore': true,
          'ts-nocheck': true,
        },
      ],
      'import/no-cycle': 'error',
      'import/no-duplicates': 'error',
      'no-restricted-imports': ['error', { paths: baseRestrictedImports }],
      // Failures must reach the user; `console.error` may only accompany that.
      'no-console': ['error', { allow: ['error'] }],
      'no-nested-ternary': 'error',
      'prefer-const': 'error',
      curly: ['error', 'all'],
      'typescript/no-explicit-any': 'error',
      'typescript/no-non-null-assertion': 'error',
      'typescript/no-unsafe-argument': 'error',
      'typescript/no-unsafe-assignment': 'error',
      'typescript/no-unsafe-call': 'error',
      'typescript/no-unsafe-member-access': 'error',
      'typescript/no-unsafe-return': 'error',
      complexity: ['error', { max: 12 }],
      'max-lines-per-function': ['error', { max: 150, skipBlankLines: true, skipComments: true }],
      'e1-rules/no-tls-disable': 'error',
    },
    overrides: [
      {
        files: [
          'apps/*/app/**/*.{ts,tsx}',
          'apps/player-android/src/**/*.{ts,tsx}',
          'packages/rondo-host/src/**/*.ts',
          'packages/rondo-ignition-web/src/**/*.{ts,tsx}',
          'packages/rondo-orchestrator/src/**/*.{ts,tsx}',
          'packages/rondo-stacks/src/**/*.{ts,tsx}',
          'packages/rondo-ui/src/**/*.{ts,tsx}',
          'packages/rondo-ui-native/src/**/*.{ts,tsx}',
        ],
        excludeFiles: ['**/*.test.{ts,tsx}', '**/testing.{ts,tsx}'],
        rules: {
          'e1-rules/no-process-env': 'error',
        },
      },
      {
        files: [
          'apps/**/*.tsx',
          'packages/rondo-orchestrator/src/**/*.tsx',
          'packages/rondo-stacks/src/**/*.tsx',
          'packages/rondo-ui/src/**/*.tsx',
          'packages/rondo-ui-native/src/**/*.tsx',
        ],
        excludeFiles: ['**/*.test.tsx', '**/testing.tsx'],
        rules: {
          'e1-rules/operator-copy-hygiene': 'error',
          'e1-rules/no-hidden-file-input': 'error',
        },
      },
      {
        files: [
          'apps/player-android/src/**/*.{ts,tsx}',
          'packages/rondo-ignition-web/src/**/*.{ts,tsx}',
          'packages/rondo-ui-native/src/**/*.{ts,tsx}',
        ],
        excludeFiles: ['**/*.test.{ts,tsx}', '**/testing.{ts,tsx}'],
        rules: {
          'kento/no-invalid-css-var': 'error',
          'kento/no-raw-color': 'error',
          'kento/no-raw-font-size': 'error',
          'kento/no-raw-z-index': 'error',
        },
      },
      {
        files: [
          'apps/player/app/**/*.{ts,tsx}',
          'apps/studio/app/**/*.{ts,tsx}',
          'packages/rondo-orchestrator/src/**/*.{ts,tsx}',
          'packages/rondo-stacks/src/**/*.{ts,tsx}',
          'packages/rondo-ui/src/**/*.{ts,tsx}',
        ],
        excludeFiles: [
          'packages/rondo-ui/src/tokens.ts',
          '**/*.test.{ts,tsx}',
          '**/testing.{ts,tsx}',
        ],
        rules: {
          'kento/no-invalid-css-var': 'error',
        },
      },
      {
        files: ['packages/rondo-ui/src/**/*.{ts,tsx}'],
        excludeFiles: [
          'packages/rondo-ui/src/tokens.ts',
          '**/*.test.{ts,tsx}',
          '**/testing.{ts,tsx}',
        ],
        rules: {
          'e1-rules/no-raw-hex-colors': 'error',
        },
      },
      {
        files: ['scripts/oxlint-*-plugin.mjs'],
        rules: {
          'typescript/no-unsafe-argument': 'off',
          'typescript/no-unsafe-assignment': 'off',
          'typescript/no-unsafe-call': 'off',
          'typescript/no-unsafe-member-access': 'off',
          'typescript/no-unsafe-return': 'off',
        },
      },
      // A `describe` block is a list of cases, not a unit of logic.
      // Tests assert on what they just built, so a bad `!` fails the test that wrote it.
      {
        files: ['**/*.test.{ts,tsx}', '**/testing.{ts,tsx}'],
        rules: {
          'max-lines-per-function': 'off',
          'typescript/no-explicit-any': 'off',
          'typescript/no-non-null-assertion': 'off',
          'typescript/no-unsafe-argument': 'off',
          'typescript/no-unsafe-assignment': 'off',
          'typescript/no-unsafe-call': 'off',
          'typescript/no-unsafe-member-access': 'off',
          'typescript/no-unsafe-return': 'off',
        },
      },
    ],
  },
  staged: {
    '*': 'vp check --fix',
  },
  test: {
    alias: {
      'react-native': resolve(ROOT, 'packages/rondo-ui-native/src/testing.ts'),
    },
    include: ['apps/**/*.test.{ts,tsx}', 'packages/**/*.test.{ts,tsx}', 'scripts/**/*.test.ts'],
    setupFiles: ['scripts/test-locale.ts'],
    // No test asserts on elapsed time, so this only catches a hang, on however slow a machine.
    testTimeout: 30_000,
  },
})

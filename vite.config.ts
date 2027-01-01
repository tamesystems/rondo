import { resolve } from 'node:path'

import { defineConfig } from 'vite-plus'
import { playwright } from 'vite-plus/test/browser-playwright'
import { configDefaults } from 'vite-plus/test/config'

import { findChrome } from './packages/jde-classic-page/src/e1-shell.ts'
import { UNKNOWN_VERSION } from './packages/rondo-packager/src/index.ts'

const BROWSER_EXECUTABLE = findChrome()
const BROWSER_PROJECT_REQUESTED = process.argv.some(
  (arg, index) =>
    arg === '--project=browser' ||
    (arg === '--project' && process.argv[index + 1] === 'browser') ||
    arg.includes('.browser.test.'),
)

// Explicitly allowlisted pure Node unit test packages that never mutate DOM or module mocks.
// New, `.tsx`, `apps/`, `scripts/`, and module-mocking test files stay isolated in `unit`.
const STATELESS_UNIT_INCLUDE = [
  'packages/jde-wire/src/**/*.test.ts',
  'packages/floor-io/src/**/*.test.ts',
  'packages/durable-effects/src/**/*.test.ts',
  'packages/jde-ais/src/**/*.test.ts',
  'packages/jde-testing/src/**/*.test.ts',
  'packages/rondo-host/src/**/*.test.ts',
  'packages/rondo-stacks/src/**/*.test.ts',
  'packages/rondo-ui-native/src/**/*.test.ts',
  'packages/jde-orchestrator/src/**/!(analyze-scenarios).test.ts',
  'packages/rondo-orchestrator/src/**/!(r8-p1-live-ports).test.ts',
]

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
      '@tamesystems/durable-effects/expo-sqlite': resolve(
        ROOT,
        'packages/durable-effects/src/expo-sqlite.ts',
      ),
      '@tamesystems/durable-effects/indexeddb': resolve(
        ROOT,
        'packages/durable-effects/src/indexeddb.ts',
      ),
      '@tamesystems/durable-effects/node-sqlite': resolve(
        ROOT,
        'packages/durable-effects/src/node-sqlite.ts',
      ),
      '@tamesystems/durable-effects/testing': resolve(
        ROOT,
        'packages/durable-effects/src/testing.ts',
      ),
      '@tamesystems/durable-effects': resolve(ROOT, 'packages/durable-effects/src/index.ts'),
      '@tamesystems/floor-io/geo': resolve(ROOT, 'packages/floor-io/src/geo.ts'),
      '@tamesystems/floor-io/rfid': resolve(ROOT, 'packages/floor-io/src/rfid.ts'),
      '@tamesystems/floor-io/scale': resolve(ROOT, 'packages/floor-io/src/scale.ts'),
      '@tamesystems/floor-io/signature': resolve(ROOT, 'packages/floor-io/src/signature.ts'),
      '@tamesystems/floor-io/zpl': resolve(ROOT, 'packages/floor-io/src/zpl.ts'),
      '@tamesystems/floor-io': resolve(ROOT, 'packages/floor-io/src/index.ts'),
      '@tamesystems/floor-native': resolve(ROOT, 'packages/floor-native/src/index.ts'),
      '@tamesystems/jde-ais/app-stack': resolve(ROOT, 'packages/jde-ais/src/app-stack.ts'),
      '@tamesystems/jde-ais/auth': resolve(ROOT, 'packages/jde-ais/src/auth.ts'),
      '@tamesystems/jde-ais/data-service': resolve(ROOT, 'packages/jde-ais/src/data-service.ts'),
      '@tamesystems/jde-ais/dev-proxy': resolve(ROOT, 'packages/jde-ais/src/dev-proxy.ts'),
      '@tamesystems/jde-ais/discover': resolve(ROOT, 'packages/jde-ais/src/discover.ts'),
      '@tamesystems/jde-ais/form-service': resolve(ROOT, 'packages/jde-ais/src/form-service.ts'),
      '@tamesystems/jde-ais/jargon': resolve(ROOT, 'packages/jde-ais/src/jargon.ts'),
      '@tamesystems/jde-ais/media-objects': resolve(ROOT, 'packages/jde-ais/src/media-objects.ts'),
      '@tamesystems/jde-ais/reconcile': resolve(ROOT, 'packages/jde-ais/src/reconcile.ts'),
      '@tamesystems/jde-ais/testing': resolve(ROOT, 'packages/jde-ais/src/testing.ts'),
      '@tamesystems/jde-ais/ube': resolve(ROOT, 'packages/jde-ais/src/ube.ts'),
      '@tamesystems/jde-ais/udc': resolve(ROOT, 'packages/jde-ais/src/udc.ts'),
      '@tamesystems/jde-ais/watchlist': resolve(ROOT, 'packages/jde-ais/src/watchlist.ts'),
      '@tamesystems/jde-ais': resolve(ROOT, 'packages/jde-ais/src/index.ts'),
      '@tamesystems/jde-classic-page/testing': resolve(
        ROOT,
        'packages/jde-classic-page/src/testing.ts',
      ),
      '@tamesystems/jde-classic-page/vite': resolve(ROOT, 'packages/jde-classic-page/src/vite.ts'),
      '@tamesystems/jde-classic-page': resolve(ROOT, 'packages/jde-classic-page/src/index.ts'),
      '@tamesystems/jde-jas': resolve(ROOT, 'packages/jde-jas/src/index.ts'),
      '@tamesystems/jde-orchestrator/analyze': resolve(
        ROOT,
        'packages/jde-orchestrator/src/analyze.ts',
      ),
      '@tamesystems/jde-orchestrator/studio/read': resolve(
        ROOT,
        'packages/jde-orchestrator/src/studio-read.ts',
      ),
      '@tamesystems/jde-orchestrator/studio': resolve(
        ROOT,
        'packages/jde-orchestrator/src/studio.ts',
      ),
      '@tamesystems/jde-orchestrator': resolve(ROOT, 'packages/jde-orchestrator/src/index.ts'),
      '@tamesystems/jde-testing/msw': resolve(ROOT, 'packages/jde-testing/src/msw.ts'),
      '@tamesystems/jde-testing/node': resolve(ROOT, 'packages/jde-testing/src/node.ts'),
      '@tamesystems/jde-testing': resolve(ROOT, 'packages/jde-testing/src/index.ts'),
      '@tamesystems/jde-wire/zod': resolve(ROOT, 'packages/jde-wire/src/zod.ts'),
      '@tamesystems/jde-wire': resolve(ROOT, 'packages/jde-wire/src/index.ts'),
      '@tamesystems/jde/ais/reconcile': resolve(ROOT, 'packages/jde/src/ais-reconcile.ts'),
      '@tamesystems/jde/ais': resolve(ROOT, 'packages/jde/src/ais.ts'),
      '@tamesystems/jde/durable/node-sqlite': resolve(
        ROOT,
        'packages/jde/src/durable-node-sqlite.ts',
      ),
      '@tamesystems/jde/durable': resolve(ROOT, 'packages/jde/src/durable.ts'),
      '@tamesystems/jde/floor/geo': resolve(ROOT, 'packages/jde/src/floor-geo.ts'),
      '@tamesystems/jde/floor/rfid': resolve(ROOT, 'packages/jde/src/floor-rfid.ts'),
      '@tamesystems/jde/floor/scale': resolve(ROOT, 'packages/jde/src/floor-scale.ts'),
      '@tamesystems/jde/floor/signature': resolve(ROOT, 'packages/jde/src/floor-signature.ts'),
      '@tamesystems/jde/floor/zpl': resolve(ROOT, 'packages/jde/src/floor-zpl.ts'),
      '@tamesystems/jde/floor': resolve(ROOT, 'packages/jde/src/floor.ts'),
      '@tamesystems/jde/jas': resolve(ROOT, 'packages/jde/src/jas.ts'),
      '@tamesystems/jde/orchestrator/analyze': resolve(
        ROOT,
        'packages/jde/src/orchestrator-analyze.ts',
      ),
      '@tamesystems/jde/orchestrator/studio/read': resolve(
        ROOT,
        'packages/jde/src/orchestrator-studio-read.ts',
      ),
      '@tamesystems/jde/orchestrator/studio': resolve(
        ROOT,
        'packages/jde/src/orchestrator-studio.ts',
      ),
      '@tamesystems/jde/orchestrator': resolve(ROOT, 'packages/jde/src/orchestrator.ts'),
      '@tamesystems/jde/testing': resolve(ROOT, 'packages/jde/src/testing.ts'),
      '@tamesystems/jde/wire/zod': resolve(ROOT, 'packages/jde/src/wire-zod.ts'),
      '@tamesystems/jde/wire': resolve(ROOT, 'packages/jde/src/wire.ts'),
      '@tamesystems/jde': resolve(ROOT, 'packages/jde/src/index.ts'),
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
      '@tamesystems/rondo-studio/workbench': resolve(ROOT, 'apps/studio/app/workbench.ts'),
      '@tamesystems/rondo-stacks/core': resolve(ROOT, 'packages/rondo-stacks/src/core.ts'),
      '@tamesystems/rondo-stacks/scripts': resolve(
        ROOT,
        'packages/rondo-stacks/src/script-runner.ts',
      ),
      '@tamesystems/rondo-stacks/testing': resolve(ROOT, 'packages/rondo-stacks/src/testing.ts'),
      '@tamesystems/rondo-stacks': resolve(ROOT, 'packages/rondo-stacks/src/index.ts'),
      '@tamesystems/rondo-ui-native/renderer': resolve(
        ROOT,
        'packages/rondo-ui-native/src/NativeStackRenderer.tsx',
      ),
      '@tamesystems/rondo-ui-native': resolve(ROOT, 'packages/rondo-ui-native/src/index.ts'),
      '@tamesystems/rondo-ui/format': resolve(ROOT, 'packages/rondo-ui/src/format.ts'),
      '@tamesystems/rondo-ui/links': resolve(ROOT, 'packages/rondo-ui/src/links.ts'),
      '@tamesystems/rondo-ui/testing': resolve(ROOT, 'packages/rondo-ui/src/testing.ts'),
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
      'packages/*/etc/*.api.md',
      'packages/rondo-ui/redwood-tokens.css',
      'packages/rondo-ui/src/kento-tokens.ts',
      'packages/rondo-ui-native/src/kento-tokens.ts',
      'packages/rondo-ui/tokens/**',
      'packages/rondo-ui/src/redwood-icons.ts',
      'packages/rondo-ui/icons/**',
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
      'packages/*/etc/*.api.md',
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
          'packages/durable-effects/src/**/*.ts',
          'packages/floor-io/src/**/*.ts',
          'packages/jde-ais/src/**/*.ts',
          'packages/jde-jas/src/**/*.ts',
          'packages/jde-orchestrator/src/**/*.ts',
          'packages/jde-wire/src/**/*.ts',
          'packages/jde/src/**/*.ts',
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
          'e1-rules/no-blocking-multi-fetch-in-ui': 'error',
          'e1-rules/no-hidden-loading-in-empty-branch': 'error',
        },
      },
      {
        files: [
          'apps/**/*.tsx',
          'packages/rondo-ignition-web/src/**/*.tsx',
          'packages/rondo-orchestrator/src/**/*.tsx',
          'packages/rondo-stacks/src/**/*.tsx',
        ],
        excludeFiles: ['**/*.test.tsx', '**/testing.tsx'],
        rules: {
          'e1-rules/no-raw-native-controls': 'error',
        },
      },
      {
        files: [
          'packages/rondo-ignition-web/src/**/*.tsx',
          'packages/rondo-orchestrator/src/**/*.tsx',
        ],
        excludeFiles: ['**/*.test.tsx', '**/testing.tsx'],
        rules: {
          'e1-rules/no-adhoc-toggle-or-tab': 'error',
        },
      },
      {
        files: [
          'apps/player/app/**/*.{ts,tsx}',
          'apps/player-android/src/**/*.{ts,tsx}',
          'apps/studio/app/**/*.{ts,tsx}',
          'apps/web/app/**/*.{ts,tsx}',
          'packages/rondo-ignition-web/src/**/*.{ts,tsx}',
          'packages/rondo-orchestrator/src/**/*.{ts,tsx}',
          'packages/rondo-stacks/src/**/*.{ts,tsx}',
          'packages/rondo-ui/src/**/*.{ts,tsx}',
          'packages/rondo-ui-native/src/**/*.{ts,tsx}',
        ],
        excludeFiles: [
          'packages/rondo-ui/src/tokens.ts',
          '**/*.test.{ts,tsx}',
          '**/testing.{ts,tsx}',
        ],
        rules: {
          'kento/no-invalid-css-var': 'error',
          'kento/no-raw-color': 'error',
          'kento/no-raw-font-size': 'error',
          'kento/no-raw-z-index': 'error',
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
  run: {
    tasks: {
      'check:all': {
        command: 'vp check --continue-on-error',
        cache: {
          input: [{ auto: true }, '!**/dist/**', '!.verifiability-cache/**', '!release/**'],
          output: [],
        },
      },
      'theme:cached': {
        command: ['kento check', 'kento lint', 'kento test', 'kento build --check', 'kento audit'],
        cache: {
          input: [{ auto: true }, '!**/dist/**', '!.verifiability-cache/**', '!release/**'],
          output: [],
        },
      },
      'statecharts:cached': {
        command: 'node scripts/check-statecharts.ts',
        cache: { output: [] },
      },
    },
  },
  test: {
    alias: {
      'react-native': resolve(ROOT, 'packages/rondo-ui-native/src/testing.ts'),
    },
    forceRerunTriggers: [
      ...configDefaults.forceRerunTriggers,
      'pnpm-workspace.yaml',
      'kento.toml',
      'scripts/test-locale.ts',
      'fixtures/**',
      'docs/verifiability/**',
      'docs/models/**',
      'docs/GUARANTEES.md',
      'docs/ARCHITECTURE.md',
      'docs/ECOSYSTEM_PACKAGES.md',
      'docs/BEHAVIOR.md',
      'WRITING_STYLE.md',
      'e2e/inventory/**',
      'packages/*/schema/**',
      'packages/*/etc/*.api.md',
      'packages/rondo-ui/tokens/**',
      '.agents/delegation/**',
      '.github/workflows/**',
    ],
    isolate: true,
    pool: 'threads',
    setupFiles: ['scripts/test-locale.ts'],
    // No test asserts on elapsed time, so this only catches a hang, on however slow a machine.
    testTimeout: 30_000,
    ...(BROWSER_PROJECT_REQUESTED ? {} : { project: ['unit', 'unit-stateless'] }),
    projects: [
      {
        extends: true,
        test: {
          name: 'unit-stateless',
          include: STATELESS_UNIT_INCLUDE,
          exclude: [...configDefaults.exclude, '**/*.browser.test.{ts,tsx}'],
          isolate: false,
        },
      },
      {
        extends: true,
        test: {
          name: 'unit',
          include: [
            'apps/**/*.test.{ts,tsx}',
            'packages/**/*.test.{ts,tsx}',
            'scripts/**/*.test.ts',
          ],
          exclude: [
            ...configDefaults.exclude,
            '**/*.browser.test.{ts,tsx}',
            ...STATELESS_UNIT_INCLUDE,
          ],
        },
      },
      {
        extends: true,
        plugins: [
          {
            name: 'rondo-browser-project-include',
            config(userConfig) {
              if (userConfig.test !== undefined) {
                userConfig.test.include = [
                  'apps/**/*.browser.test.{ts,tsx}',
                  'packages/**/*.browser.test.{ts,tsx}',
                ]
              }
            },
          },
        ],
        optimizeDeps: {
          entries: ['apps/**/*.browser.test.{ts,tsx}', 'packages/**/*.browser.test.{ts,tsx}'],
          holdUntilCrawlEnd: true,
          include: [
            'fast-check',
            'remix/component',
            'xlsx',
            'xstate',
            'xstate/fsm',
            'xstate/graph',
          ],
        },
        test: {
          name: 'browser',
          include: ['apps/**/*.browser.test.{ts,tsx}', 'packages/**/*.browser.test.{ts,tsx}'],
          exclude: [...configDefaults.exclude],
          browser: {
            enabled: true,
            headless: true,
            screenshotFailures: false,
            viewport: { width: 1280, height: 800 },
            provider: playwright({
              launchOptions: {
                ...(BROWSER_EXECUTABLE === undefined ? {} : { executablePath: BROWSER_EXECUTABLE }),
                args: ['--no-sandbox', '--disable-dev-shm-usage'],
              },
            }),
            instances: [{ browser: 'chromium' }],
          },
        },
      },
    ],
  },
})

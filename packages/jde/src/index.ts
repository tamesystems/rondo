/**
 * Subpath catalog exposed by the cohesive `@tamesystems/jde` umbrella package.
 * Import concrete capabilities from explicit subpaths (for example `@tamesystems/jde/wire`,
 * `@tamesystems/jde/ais`, `@tamesystems/jde/jas`, or `@tamesystems/jde/durable`) so browser
 * or Node-only types never leak across runtimes.
 *
 * @public
 */
export const JDE_SUBPATHS: readonly string[] = [
  '@tamesystems/jde/wire',
  '@tamesystems/jde/wire/zod',
  '@tamesystems/jde/ais',
  '@tamesystems/jde/ais/auth',
  '@tamesystems/jde/ais/form-service',
  '@tamesystems/jde/ais/app-stack',
  '@tamesystems/jde/ais/ube',
  '@tamesystems/jde/ais/media-objects',
  '@tamesystems/jde/ais/data-service',
  '@tamesystems/jde/ais/discover',
  '@tamesystems/jde/ais/watchlist',
  '@tamesystems/jde/ais/udc',
  '@tamesystems/jde/ais/jargon',
  '@tamesystems/jde/ais/dev-proxy',
  '@tamesystems/jde/ais/reconcile',
  '@tamesystems/jde/ais/testing',
  '@tamesystems/jde/jas',
  '@tamesystems/jde/durable',
  '@tamesystems/jde/durable/node-sqlite',
  '@tamesystems/jde/durable/indexeddb',
  '@tamesystems/jde/durable/expo-sqlite',
  '@tamesystems/jde/durable/testing',
  '@tamesystems/jde/floor',
  '@tamesystems/jde/floor/geo',
  '@tamesystems/jde/floor/rfid',
  '@tamesystems/jde/floor/scale',
  '@tamesystems/jde/floor/signature',
  '@tamesystems/jde/floor/zpl',
  '@tamesystems/jde/orchestrator',
  '@tamesystems/jde/orchestrator/analyze',
  '@tamesystems/jde/orchestrator/studio',
  '@tamesystems/jde/orchestrator/studio/read',
  '@tamesystems/jde/testing',
  '@tamesystems/jde/testing/msw',
  '@tamesystems/jde/testing/node',
  '@tamesystems/jde/classic-page',
  '@tamesystems/jde/classic-page/vite',
  '@tamesystems/jde/classic-page/testing',
] as const

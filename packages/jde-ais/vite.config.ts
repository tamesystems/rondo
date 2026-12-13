import { defineConfig } from 'vite-plus'

export default defineConfig({
  pack: {
    entry: {
      index: 'src/index.ts',
      auth: 'src/auth.ts',
      'form-service': 'src/form-service.ts',
      'app-stack': 'src/app-stack.ts',
      ube: 'src/ube.ts',
      'media-objects': 'src/media-objects.ts',
      'data-service': 'src/data-service.ts',
      discover: 'src/discover.ts',
      watchlist: 'src/watchlist.ts',
      udc: 'src/udc.ts',
      jargon: 'src/jargon.ts',
      'dev-proxy': 'src/dev-proxy.ts',
      reconcile: 'src/reconcile.ts',
      testing: 'src/testing.ts',
    },
    format: ['esm'],
    platform: 'neutral',
    fixedExtension: true,
    dts: {
      oxc: {},
      sourcemap: true,
    },
    sourcemap: true,
    clean: true,
    deps: {
      neverBundle: ['@tamesystems/jde-wire'],
    },
    outputOptions: {
      chunkFileNames: 'chunks/[name].mjs',
    },
  },
})

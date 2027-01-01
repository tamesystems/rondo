import { defineConfig } from 'vite-plus'

export default defineConfig({
  pack: {
    entry: {
      index: 'src/index.ts',
      studio: 'src/studio.ts',
      'studio-read': 'src/studio-read.ts',
      analyze: 'src/analyze.ts',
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
      neverBundle: ['@tamesystems/jde-ais', '@tamesystems/jde-wire', '@statelyai/graph', 'xstate'],
    },
    outputOptions: {
      chunkFileNames: 'chunks/[name].mjs',
    },
  },
})

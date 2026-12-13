import { defineConfig } from 'vite-plus'

export default defineConfig({
  pack: {
    entry: {
      index: 'src/index.ts',
    },
    format: ['esm'],
    platform: 'browser',
    fixedExtension: true,
    dts: {
      oxc: {},
      sourcemap: true,
    },
    sourcemap: true,
    clean: true,
    deps: {
      neverBundle: ['@tamesystems/jde-ais', '@tamesystems/jde-wire'],
    },
    outputOptions: {
      chunkFileNames: 'chunks/[name].mjs',
    },
  },
})

import { defineConfig } from 'vite-plus'

export default defineConfig({
  pack: {
    entry: {
      index: 'src/index.ts',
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
      neverBundle: ['@tamesystems/floor-io', 'react-native'],
    },
    outputOptions: {
      chunkFileNames: 'chunks/[name].mjs',
    },
  },
})

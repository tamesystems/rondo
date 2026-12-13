import { defineConfig } from 'vite-plus'

export default defineConfig({
  pack: {
    entry: {
      index: 'src/index.ts',
      vite: 'src/vite.ts',
      testing: 'src/testing.ts',
    },
    format: ['esm'],
    platform: 'node',
    fixedExtension: true,
    dts: {
      oxc: {},
      sourcemap: true,
    },
    sourcemap: true,
    clean: true,
    deps: {
      neverBundle: ['vite'],
    },
    outputOptions: {
      chunkFileNames: 'chunks/[name].mjs',
    },
  },
})

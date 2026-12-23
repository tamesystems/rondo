import { defineConfig } from 'vite-plus'

export default defineConfig({
  pack: {
    entry: {
      index: 'src/index.ts',
      zod: 'src/zod.ts',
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
      neverBundle: ['zod'],
    },
    outputOptions: {
      chunkFileNames: 'chunks/[name].mjs',
      comments: { legal: true, jsdoc: false, annotation: true },
    },
  },
})

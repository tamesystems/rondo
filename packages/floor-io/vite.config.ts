import { defineConfig } from 'vite-plus'

export default defineConfig({
  pack: {
    entry: {
      index: 'src/index.ts',
      zpl: 'src/zpl.ts',
      rfid: 'src/rfid.ts',
      scale: 'src/scale.ts',
      signature: 'src/signature.ts',
      geo: 'src/geo.ts',
    },
    format: ['esm'],
    platform: 'neutral',
    // Keep the root entry within 5,120 B gz and retain source maps and .d.mts.
    minify: true,
    fixedExtension: true,
    dts: {
      oxc: {},
      sourcemap: true,
    },
    sourcemap: true,
    clean: true,
    outputOptions: {
      chunkFileNames: 'chunks/[name].mjs',
    },
  },
})

import { defineConfig } from 'tsdown'

export default defineConfig({
  entry: ['src/index.ts'],
  format: ['esm'],
  // Emit index.js and index.d.ts rather than tsdown's .mjs/.d.mts: the package
  // is "type": "module", and package.json's exports point at .js and .d.ts.
  fixedExtension: false,
  dts: true,
  sourcemap: false,
  clean: true,
})

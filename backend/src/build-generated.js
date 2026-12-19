import { build } from 'vite'
import vue from '@vitejs/plugin-vue'

const root = process.argv[2]
if (!root) throw new Error('build root is required')

try {
  await build({
    configFile: false, root, plugins: [vue()], logLevel: 'silent', base: './',
    build: { outDir: 'dist', emptyOutDir: true, sourcemap: false, modulePreload: { polyfill: false }, assetsInlineLimit: 600000, rollupOptions: { output: { inlineDynamicImports: true } } },
  })
} catch (error) {
  console.error(String(error?.message || error).slice(0, 3500))
  process.exitCode = 1
}

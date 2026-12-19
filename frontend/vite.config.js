import { readFileSync } from 'node:fs'
import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

export default defineConfig({
  base: './',
  server: {
    proxy: {
      '/api-proxy': {
        target: 'https://atoms-demo-api.onrender.com',
        changeOrigin: true,
        rewrite: path => path.replace('/api-proxy', ''),
      },
    },
  },
  define: {
    __EXPORT_SERVER_TEMPLATE__: JSON.stringify(
      readFileSync(new URL('../backend/src/export-server.txt', import.meta.url), 'utf8')
    ),
  },
  plugins: [vue(), {
    name: 'shared-preview',
    resolveId(id) { if (id === 'virtual:preview') return '\0virtual:preview' },
    load(id) {
      if (id === '\0virtual:preview') return readFileSync(new URL('../backend/src/preview.js', import.meta.url), 'utf8')
    }
  }],
  optimizeDeps: { noDiscovery: true, include: ['dayjs', 'js-beautify/js/lib/beautifier.min.js'] },
  test: {
    environment: 'jsdom',
    globals: true,
    restoreMocks: true,
  },
})

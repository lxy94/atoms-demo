import { readFileSync } from 'node:fs'
import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

export default defineConfig({
  base: './',
  define: {
    __EXPORT_SERVER_TEMPLATE__: JSON.stringify(
      readFileSync(new URL('../backend/src/export-server.txt', import.meta.url), 'utf8')
    ),
  },
  plugins: [vue()],
  optimizeDeps: { noDiscovery: true, include: ['dayjs'] },
  test: {
    environment: 'jsdom',
    globals: true,
    restoreMocks: true,
  },
})

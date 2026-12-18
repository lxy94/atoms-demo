import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

export default defineConfig({
  base: './',
  server: { fs: { allow: ['.', '../backend/src/export-server.txt'] } },
  plugins: [vue()],
  optimizeDeps: { noDiscovery: true, include: ['dayjs'] },
  test: {
    environment: 'jsdom',
    globals: true,
    restoreMocks: true,
  },
})

import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

export default defineConfig({
  base: './',
  plugins: [vue()],
  build: {
    outDir: 'harness-dist',
    emptyOutDir: true,
    rollupOptions: { input: 'harness/index.html' }
  }
})

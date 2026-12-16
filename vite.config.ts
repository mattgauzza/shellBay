import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({ root: 'ui', base: './', plugins: [react()], build: { outDir: '../dist', emptyOutDir: true, target: 'chrome140', chunkSizeWarningLimit: 2000 } })

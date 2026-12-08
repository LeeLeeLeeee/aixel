import { defineConfig } from 'electron-vite'
import { resolve } from 'node:path'
import react from '@vitejs/plugin-react'

export default defineConfig({
  main: {
    build: {
      rollupOptions: {
        // The headless CLI ships next to the main process: out/main/cli.js. It never imports electron.
        input: { index: 'src/main/index.ts', cli: 'src/cli/aixel.ts' }
      }
    }
  },
  preload: {
    build: { rollupOptions: { input: {
      index: resolve('src/preload/index.ts'),
      sceneRender: resolve('src/preload/sceneRender.ts')
    } } }
  },
  renderer: {
    plugins: [react()],
    build: { rollupOptions: { input: {
      index: resolve('src/renderer/index.html'),
      sceneRender: resolve('src/renderer/sceneRender.html')
    } } }
  }
})

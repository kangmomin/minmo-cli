import { fileURLToPath, URL } from 'node:url'

import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, normalizePath } from 'vite'
import { viteStaticCopy } from 'vite-plugin-static-copy'

const pdfjs = normalizePath(fileURLToPath(new URL('.', import.meta.resolve('pdfjs-dist/package.json'))))

// Tauri devUrl 과 맞추기 위해 1420 고정(strictPort)
export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    viteStaticCopy({
      targets: [
        ...['cmaps', 'standard_fonts', 'iccs', 'wasm'].map((dir) => ({
          src: pdfjs + dir + '/*',
          dest: 'pdfjs/' + dir,
          rename: { stripBase: true as const },
        })),
        { src: pdfjs + 'LICENSE', dest: 'pdfjs', rename: { stripBase: true } },
      ],
    }),
  ],
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    // Why: Cargo가 빌드 중 생성·교체하는 파일을 Windows에서 감시하면 EBUSY로 dev 서버가 멈춘다.
    watch: { ignored: ['**/src-tauri/target/**'] },
  },
  envPrefix: ['VITE_', 'TAURI_ENV_'],
})

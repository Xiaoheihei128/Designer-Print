import { defineConfig } from 'vite'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.dirname(fileURLToPath(import.meta.url))
const designerSrc = path.resolve(root, '../report-designer/src')

/**
 * SSR 打包：产物是 Node 22 可直接 `node dist/x.js` 的 ESM。
 * - `@op` / `@` 指向 report-designer 源码（该包没有 exports 入口，layout() 也未对外导出）
 * - 其余依赖全部内联（noExternal），运行时只保留 `canvas` 这个原生模块
 */
export default defineConfig({
  root,
  resolve: {
    alias: {
      '@op': path.join(designerSrc, 'op'),
      '@': designerSrc,
    },
  },
  build: {
    ssr: true,
    outDir: 'dist',
    emptyOutDir: true,
    target: 'node22',
    minify: false,
    sourcemap: true,
    rollupOptions: {
      input: {
        index: path.join(root, 'src/index.ts'),
        cli: path.join(root, 'src/cli.ts'),
        server: path.join(root, 'src/server/main.ts'),
        'server-api': path.join(root, 'src/server/index.ts'),
      },
      external: ['canvas'],
      output: {
        entryFileNames: '[name].js',
        chunkFileNames: 'chunks/[name]-[hash].js',
      },
    },
  },
  ssr: {
    noExternal: true,
  },
})

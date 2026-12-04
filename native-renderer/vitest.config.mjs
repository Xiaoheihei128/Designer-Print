import { defineConfig } from 'vitest/config'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.dirname(fileURLToPath(import.meta.url))
const designerSrc = path.resolve(root, '../report-designer/src')

export default defineConfig({
  resolve: {
    alias: {
      '@op': path.join(designerSrc, 'op'),
      '@': designerSrc,
    },
  },
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts'],
    testTimeout: 120_000,
    hookTimeout: 120_000,
    // 原生渲染写进程级字体注册与 canvas 缓存：单 worker、文件串行，避免相互干扰
    pool: 'forks',
    maxWorkers: 1,
    fileParallelism: false,
  },
})

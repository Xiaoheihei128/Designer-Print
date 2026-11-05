import { fileURLToPath, URL } from 'node:url'

import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import unocss from 'unocss/vite'

/**
 * 聚合入口库模式构建 —— 一次性引入所有 4 个视图
 *
 * 宿主用法:
 *   import { PrintPreview, TemplateList, TemplateMatcher, OpenPrintDesigner }
 *     from 'report-designer-all'
 *   import 'report-designer-all/style.css'
 *
 * 与 vite.config.ts(应用模式)互不影响
 *
 * 优点: 一个包名搞定
 * 缺点: 产物最大(包含 element-plus + naive-ui + fabric + Konva 等所有依赖)
 */
export default defineConfig({
  plugins: [vue(), unocss()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
      '@op': fileURLToPath(new URL('./src/op', import.meta.url)),
    },
    dedupe: [
      '@codemirror/state',
      '@codemirror/view',
      '@codemirror/language',
      '@codemirror/commands',
      '@lezer/common',
      '@lezer/highlight',
      '@lezer/lr',
      '@lezer/json',
    ],
  },
  build: {
    outDir: 'dist-lib-all',
    emptyOutDir: true,
    cssCodeSplit: false,
    lib: {
      entry: fileURLToPath(new URL('./src/lib-entry/all.ts', import.meta.url)),
      name: 'ReportDesignerAll',
      formats: ['es'],
      fileName: () => 'report-designer-all.es.js',
    },
    rollupOptions: {
      // vue/pinia 由宿主提供, 保证单例
      external: ['vue', 'pinia'],
      output: {
        inlineDynamicImports: true,
        assetFileNames: (info) => {
          const name = info.names?.[0] || 'asset'
          return name.endsWith('.css') ? 'report-designer-all.css' : name
        },
      },
    },
  },
})

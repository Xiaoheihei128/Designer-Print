import { fileURLToPath, URL } from 'node:url'

import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import unocss from 'unocss/vite'

/**
 * TemplateList 视图库模式构建 —— 供宿主应用以组件形式引入模板管理
 *
 * 宿主用法:
 *   import { TemplateList } from 'report-designer-templates'
 *   import 'report-designer-templates/style.css'
 *
 * 与 vite.config.ts(应用模式)互不影响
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
    outDir: 'dist-lib-templates',
    emptyOutDir: true,
    cssCodeSplit: false,
    lib: {
      entry: fileURLToPath(new URL('./src/lib-entry/templates.ts', import.meta.url)),
      name: 'ReportDesignerTemplates',
      formats: ['es'],
      fileName: () => 'report-designer-templates.es.js',
    },
    rollupOptions: {
      // vue/pinia 由宿主提供, 保证单例
      external: ['vue', 'pinia'],
      output: {
        inlineDynamicImports: true,
        assetFileNames: (info) => {
          const name = info.names?.[0] || 'asset'
          return name.endsWith('.css') ? 'report-designer-templates.css' : name
        },
      },
    },
  },
})

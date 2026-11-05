import { fileURLToPath, URL } from 'node:url'

import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import unocss from 'unocss/vite'

/**
 * Print 视图库模式构建 —— 供宿主应用以组件形式引入打印预览
 *
 * 宿主用法:
 *   import { PrintPreview } from 'report-designer-print'
 *   import 'report-designer-print/style.css'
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
    // CodeMirror 6 子包必须单例, 否则 instanceof 检查失败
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
    outDir: 'dist-lib-print',
    emptyOutDir: true,
    cssCodeSplit: false,
    lib: {
      entry: fileURLToPath(new URL('./src/lib-entry/print.ts', import.meta.url)),
      name: 'ReportDesignerPrint',
      formats: ['es'],
      fileName: () => 'report-designer-print.es.js',
    },
    rollupOptions: {
      // vue/pinia 由宿主提供, 保证单例; 其余依赖全部打入产物
      external: ['vue', 'pinia'],
      output: {
        // 禁用代码分割, 产出单文件 ES 模块
        inlineDynamicImports: true,
        // globals: {
        //   vue: 'Vue',
        //   pinia: 'Pinia',
        // },
        assetFileNames: (info) => {
          const name = info.names?.[0] || 'asset'
          return name.endsWith('.css') ? 'report-designer-print.css' : name
        },
      },
    },
  },
})

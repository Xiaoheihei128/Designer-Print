import { fileURLToPath, URL } from 'node:url'

import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import unocss from 'unocss/vite'

/**
 * OpenPrintDesigner 视图库模式构建 —— 供宿主应用以组件形式引入可视化设计器
 *
 * 宿主用法:
 *   import OpenPrintDesigner from 'report-designer-designer'
 *   import 'report-designer-designer/style.css'
 *
 * 与 vite.config.ts(应用模式)互不影响
 *
 * 注意: 设计器使用 naive-ui, 产物会比较大(约 5~8MB)
 *
 * 图标合并: `public/icons.css`(scripts/build-icons.mjs 预生成的 carbon icon 静态 CSS)
 *   在 vite build 完成后由 scripts/post-merge-icons.mjs 合并进主 css 并清理独立文件,
 *   不要在 vite 插件中处理(unocss 66.8.1 在 lib build 末尾会触发 ACCESS_VIOLATION)。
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
    outDir: 'dist-lib-designer',
    emptyOutDir: true,
    cssCodeSplit: false,
    lib: {
      entry: fileURLToPath(new URL('./src/lib-entry/designer.ts', import.meta.url)),
      name: 'ReportDesignerDesigner',
      formats: ['es'],
      fileName: () => 'report-designer-designer.es.js',
    },
    rollupOptions: {
      // 共享依赖由宿主提供, 保证单例 (Symbol/inject 跨 bundle 共享)
      // - vue: h/inject 都来自同一份, Symbol.for('router location') 等也单例
      // - vue-router: useRoute/useRouter 拿宿主 app 注入的 router instance
      // - pinia: useXxxStore 走宿主 setActivePinia
      // - naive-ui: NConfigProvider 上下文跨 OpenPrint 边界, 必须同一份
      // - @vueuse/core: 大量的 useStorage/useEventListener 等共用了 ref/computed
      // - element-plus: openprint 内部还在用 el-icon (独立组件), 防止双份 css 重复
      // - vueuc / @css-render/vue3-ssr / @juggle/resize-observer / async-validator /
      //   date-fns / date-fns-tz / evtd / highlight.js / iconify-icon / vooks:
      //   naive-ui / @vueuse 的传递依赖,external 一并对齐,避免双份
      external: [
        'vue',
        'vue-router',
        'pinia',
        'naive-ui',
        '@vueuse/core',
        'element-plus',
        // naive-ui / @vueuse 的关键传递依赖
        'vueuc',
        '@css-render/vue3-ssr',
        '@juggle/resize-observer',
        'async-validator',
        'date-fns',
        'date-fns-tz',
        'evtd',
        'highlight.js',
        'iconify-icon',
        'vooks',
      ],
      output: {
        inlineDynamicImports: true,
        assetFileNames: (info) => {
          const name = info.names?.[0] || 'asset'
          return name.endsWith('.css') ? 'report-designer-designer.css' : name
        },
      },
    },
  },
})
import { fileURLToPath, URL } from 'node:url'

import { defineConfig } from 'vite'

/**
 * Headless ESM 构建 —— 零 Vue/Pinia/UI 依赖
 *
 * 输出: dist-lib-headless/report-designer-headless.es.js
 *
 * 体积预估: 3.5~4.5 MB minified,1.2~1.8 MB gzipped
 * (jspdf ~1MB + svg2pdf ~700KB + fabric ~500KB + html2canvas ~250KB +
 *  katex ~300KB + xlsx ~700KB + qrcode ~120KB + bwip-js ~400KB + jsbarcode ~200KB +
 *  ajv ~300KB + dompurify ~100KB + opentype.js ~100KB)
 *
 * 推荐宿主用 dynamic import: `await import('report-designer-headless')` 放在"导出 PDF"按钮 click handler 里。
 */
export default defineConfig({
  // 不装 vue() / unocss() —— headless 不需要 SFC 编译也不产 CSS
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
    outDir: 'dist-lib-headless',
    emptyOutDir: true,
    cssCodeSplit: false,
    lib: {
      entry: fileURLToPath(new URL('./src/lib-entry/headless.ts', import.meta.url)),
      name: 'ReportDesignerHeadless',
      formats: ['es'],
      fileName: () => 'report-designer-headless.es.js',
    },
    rollupOptions: {
      // 关键: 不外置任何依赖
      external: [],
      output: {
        inlineDynamicImports: true,
        assetFileNames: (info) => {
          const name = info.names?.[0] || 'asset'
          return name.endsWith('.css') ? 'report-designer-headless.css' : name
        },
      },
    },
  },
})
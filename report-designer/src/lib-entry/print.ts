/**
 * Print 视图库入口 —— 供宿主应用以组件形式引入打印预览
 *
 * 宿主用法:
 *   import { PrintPreview } from 'report-designer-print'
 *   import 'report-designer-print/style.css'
 *
 *   <PrintPreview />
 *
 * 数据来源:通过 URL query 传递(mode/templateId/jobId/data/ts/token)
 * 详见 src/views/print/types.ts
 */
import 'virtual:uno.css'
import '../style.css'
import 'element-plus/dist/index.css'

export { default } from '../views/print/index.vue'
export { default as PrintPreview } from '../views/print/index.vue'

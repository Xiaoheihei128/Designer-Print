/**
 * 聚合入口 —— 一次性引入所有 4 个视图
 *
 * 宿主用法:
 *   import {
 *     PrintPreview,
 *     TemplateList,
 *     TemplateMatcher,
 *     OpenPrintDesigner,
 *   } from 'report-designer-all'
 *   import 'report-designer-all/style.css'
 *
 * 优点: 一个包名搞定所有视图
 * 缺点: 产物体积最大(包含所有依赖,约 10~15MB)
 *
 * 如果只需要其中 1~2 个视图,推荐用独立入口:
 *   - report-designer-print
 *   - report-designer-templates
 *   - report-designer-matcher
 *   - report-designer-designer
 */
import 'virtual:uno.css'
// ★ 不要 import '../style.css'（独立 demo 样式：#app 居中/flex 等），会全局污染宿主。
import 'element-plus/dist/index.css'

export { default as PrintPreview } from '../views/print/index.vue'
export { default as TemplateList } from '../views/report-templates/index.vue'
export { default as TemplateMatcher } from '../views/template-matcher/index.vue'
export { default as OpenPrintDesigner } from '../views/openprint-designer/index.vue'

// 同时默认导出聚合对象(用法: <OpenPrint.PrintPreview />)
import PrintPreview from '../views/print/index.vue'
import TemplateList from '../views/report-templates/index.vue'
import TemplateMatcher from '../views/template-matcher/index.vue'
import OpenPrintDesigner from '../views/openprint-designer/index.vue'
export default {
  PrintPreview,
  TemplateList,
  TemplateMatcher,
  OpenPrintDesigner,
}

// 宿主桥接 facade(详见 ./installer.ts)
export {
  installReportDesigner,
  setTemplateRepository,
  setDataSourceRepository,
  type InstallReportDesignerOptions,
} from './installer'

// 仓库创建器子入口
export {
  createHttpRepository,
  createDataSourceHttp,
} from './repository'
export type { HttpOptions } from './repository'

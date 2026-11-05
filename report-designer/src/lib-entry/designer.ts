/**
 * OpenPrintDesigner 视图库入口 —— 供宿主应用以组件形式引入可视化设计器
 *
 * 宿主用法:
 *   import OpenPrintDesigner from 'report-designer-designer'
 *   import 'report-designer-designer/style.css'
 *
 *   <OpenPrintDesigner />
 *
 * 注意: 设计器使用 naive-ui,需要 NConfigProvider 上下文;
 * 宿主如果已经用了 naive-ui,确保 App.vue 已经包裹 NConfigProvider
 */
import 'virtual:uno.css'
import '../style.css'

export { default } from '../views/openprint-designer/index.vue'
export { default as OpenPrintDesigner } from '../views/openprint-designer/index.vue'

// 宿主桥接 facade(详见 ./installer.ts)
export {
  installReportDesigner,
  setTemplateRepository,
  setDataSourceRepository,
  type InstallReportDesignerOptions,
} from './installer'

// 仓库创建器子入口(避免宿主再多引一个文件)
export {
  createHttpRepository,
  createDataSourceHttp,
  createUMCRepository,
  createUMCDataSourceRepository,
  UMCError,
  UMCDataSourceError,
} from './repository'
export type {
  HttpOptions,
  UMCRepositoryOptions,
  UMCDataSourceOptions,
} from './repository'

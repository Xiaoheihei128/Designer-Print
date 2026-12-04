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
// ★ 2026-11-27 禁止在此 import '../style.css'：
//   那是独立 demo 应用的样式（#app{text-align:center;display:flex;...}、h1/h2、#center 等），
//   会被打进库 CSS，宿主加载后全局生效 —— front-main 所有页面被「顶格变居中」就是它造成的。
//   独立运行需要时由 src/main.ts 自己引入。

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

// 未完善功能的 UI 可见性开关（宿主可按需 showFeature / setHiddenFeatures 覆盖默认值）
export {
  DEFAULT_HIDDEN_FEATURES,
  hideFeature,
  isFeatureVisible,
  setHiddenFeatures,
  showFeature,
  type UiFeatureKey,
} from '../op/config/ui-features'

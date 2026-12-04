/**
 * TemplateMatcher 视图库入口 —— 供宿主应用以组件形式引入模板匹配引擎
 *
 * 宿主用法:
 *   import { TemplateMatcher } from 'report-designer-matcher'
 *   import 'report-designer-matcher/style.css'
 *
 *   <TemplateMatcher />
 */
import 'virtual:uno.css'
// ★ 不要 import '../style.css'（独立 demo 样式：#app 居中/flex 等），会全局污染宿主。
import 'element-plus/dist/index.css'

export { default } from '../views/template-matcher/index.vue'
export { default as TemplateMatcher } from '../views/template-matcher/index.vue'

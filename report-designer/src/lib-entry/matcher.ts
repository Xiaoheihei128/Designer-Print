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
import '../style.css'
import 'element-plus/dist/index.css'

export { default } from '../views/template-matcher/index.vue'
export { default as TemplateMatcher } from '../views/template-matcher/index.vue'

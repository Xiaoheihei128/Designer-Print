/**
 * TemplateList 视图库入口 —— 供宿主应用以组件形式引入模板管理
 *
 * 宿主用法:
 *   import { TemplateList } from 'report-designer-templates'
 *   import 'report-designer-templates/style.css'
 *
 *   <TemplateList />
 */
import 'virtual:uno.css'
import '../style.css'
import 'element-plus/dist/index.css'

export { default } from '../views/report-templates/index.vue'
export { default as TemplateList } from '../views/report-templates/index.vue'

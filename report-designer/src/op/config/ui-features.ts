/**
 * 设计器「未完善功能」可见性开关（2026-11-30）
 *
 * 背景：部分入口尚未达到可交付状态，先在页面上隐藏，避免用户点进去得到预期之外的结果。
 * 做法：集中登记功能 key + 默认隐藏列表；TopToolbar / ControlLibrary 统一读取
 *       isFeatureVisible(key) 决定是否渲染。
 *
 * 恢复方式（任选其一）：
 * - 从 DEFAULT_HIDDEN_FEATURES 删掉对应 key（改源码）；
 * - 宿主调用 showFeature('template-market') 恢复单个；
 * - 宿主调用 setHiddenFeatures([...]) 整组覆盖（传空数组 = 全部显示）。
 *
 * 只隐藏 UI 入口，不删除底层能力：store 的 API、渲染引擎、控件模型都不受影响，
 * 已有模板里用到的图表等控件仍能正常打开/渲染/打印。
 */
import { shallowRef } from 'vue'

export type UiFeatureKey =
  /** 顶栏「模板市场」 */
  | 'template-market'
  /** 顶栏「流水标签」批量打印工作台 */
  | 'flow-label'
  /** 顶栏「打印机连接自测」状态灯按钮 */
  | 'printer-probe'
  /** 顶栏「AI 设计助手」 */
  | 'ai-assistant'
  /** 顶栏「设置」齿轮 */
  | 'settings'
  /** 「载入示例模板」（原文件菜单入口，文件下拉移除后不再有 UI 入口；键保留兼容） */
  | 'demo-template'
  /** 组件库 · 图表组件 · 条形图 */
  | 'chart-bar'
  /** 组件库 · 图表组件 · 折线图 */
  | 'chart-line'
  /** 组件库 · 图表组件 · 饼图 */
  | 'chart-pie'
  /** 组件库 · 业务组件 · 条件块 */
  | 'cond-block'
  /** 组件库 · 业务组件 · 数据块 */
  | 'data-block'
  /** 组件库 · 业务组件 · 分页符（占位卡片，未实现） */
  | 'page-break'
  /** 组件库 · 高级组件（富文本 / 公式 / 签名）整组 */
  | 'advanced-components'
  /** 组件库 · 布局组件 · 标签网格（附录图片入口保留） */
  | 'label-grid'
  /** 顶栏「导出」按钮（四格式导出对话框入口） */
  | 'export'
  /** 顶栏后端模式徽标（云端 / 本地存储） */
  | 'backend-badge'
  /** 顶栏返回上一页 / 关闭设计器按钮 */
  | 'back-button'

/** 默认隐藏的功能（功能完善后从这里删除即可恢复） */
export const DEFAULT_HIDDEN_FEATURES: readonly UiFeatureKey[] = [
  'template-market',
  'flow-label',
  'printer-probe',
  'ai-assistant',
  'settings',
  'demo-template',
  'chart-bar',
  'chart-line',
  'chart-pie',
  'cond-block',
  'data-block',
  'page-break',
  'advanced-components',
  'label-grid',
  'export',
  'backend-badge',
  'back-button',
]

/**
 * 模块级 shallowRef：宿主可在任意时机调用 setHiddenFeatures / showFeature / hideFeature，
 * 使用 isFeatureVisible 的模板/computed 会自动重渲染。
 */
const hiddenFeatures = shallowRef<ReadonlySet<UiFeatureKey>>(new Set(DEFAULT_HIDDEN_FEATURES))

/** 某个入口当前是否可见（渲染期读取会被跟踪） */
export function isFeatureVisible(key: UiFeatureKey): boolean {
  return !hiddenFeatures.value.has(key)
}

/** 整组覆盖隐藏列表（传空数组 = 全部恢复显示） */
export function setHiddenFeatures(keys: readonly UiFeatureKey[]): void {
  hiddenFeatures.value = new Set(keys)
}

/** 恢复单个入口 */
export function showFeature(key: UiFeatureKey): void {
  if (!hiddenFeatures.value.has(key)) return
  const next = new Set(hiddenFeatures.value)
  next.delete(key)
  hiddenFeatures.value = next
}

/** 隐藏单个入口 */
export function hideFeature(key: UiFeatureKey): void {
  if (hiddenFeatures.value.has(key)) return
  const next = new Set(hiddenFeatures.value)
  next.add(key)
  hiddenFeatures.value = next
}

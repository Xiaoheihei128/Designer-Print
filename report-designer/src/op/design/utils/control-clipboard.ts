/**
 * 控件剪贴板（跨模板复制 / 粘贴的载体）
 *
 * 设计约束：
 * - 模块级 shallowRef：切模板（loadTemplate 清空画布与历史）、组件重挂都不会丢；
 *   整页刷新丢失（本期不做 localStorage —— 控件可能内嵌 Base64 图片，容易触发配额；
 *   与「手动保存才持久化」的既有铁律也保持一致）。
 * - 只存协议层的纯对象（AnyControl 的 JSON 快照），不存 Fabric 对象、不依赖 window。
 * - 粘贴时统一走 cloneControlTree 重新发 id：顶层控件、标签网格 children、
 *   childOf 全部换新，避免跨模板/重复粘贴造成画布 id 冲突。
 * - 表格列 id（TableColumn.id）**不重生成**：vMerge.columns /
 *   dynamicColumns.columnId(s) 引用的是本表内部列 id，没有全局唯一约束，
 *   保持原值才能让表格配置原样搬运。
 */
import { shallowRef, type ShallowRef } from 'vue'
import type { AnyControl, LabelGridControl } from '@op/types/control'
import { genId } from '@op/utils/id'

export type ZoneKind = 'header' | 'footer'

export interface ControlClipboardItem {
  /** 协议层控件快照（含 labelgrid 的整个 children 树） */
  control: AnyControl
  /** 仅页眉 / 页脚色带的子控件需要记录：粘贴时找目标模板同类型色带 */
  zoneType?: ZoneKind
}

export interface ControlClipboardSource {
  templateId: string | null
  templateName: string
  /** 当前文档实例标识（loadTemplate / newBlankTemplate 时重置），用于区分「同模板再粘贴」 */
  docKey: string
}

export interface ControlClipboardPayload {
  version: 1
  at: number
  source: ControlClipboardSource
  items: ControlClipboardItem[]
}

/**
 * 全局控件剪贴板。用 shallowRef 避免把大体积控件（Base64 图片等）深度代理，
 * 同时保证工具栏按钮的 canPaste 能响应式更新。
 */
export const clipboardPayload: ShallowRef<ControlClipboardPayload | null> =
  shallowRef<ControlClipboardPayload | null>(null)

export function setControlClipboard(payload: ControlClipboardPayload): void {
  clipboardPayload.value = payload
}

export function clearControlClipboard(): void {
  clipboardPayload.value = null
}

export function clipboardHasItems(): boolean {
  return (clipboardPayload.value?.items.length ?? 0) > 0
}

/** 纯深拷贝快照（不换 id）：保证剪贴板内容与后续对源控件的编辑隔离 */
export function snapshotControl<T extends AnyControl>(control: T): T {
  return JSON.parse(JSON.stringify(control)) as T
}

/**
 * 深拷贝一棵控件树并重新发 id：
 * - 顶层：新 id，清掉 childOf（从标签网格卡片里复制出的控件不再挂在旧宿主上）；
 * - 标签网格：grid + 每个 children 都换新 id，并让 childOf 指回新 grid id；
 * - 表格等其它控件：内部字段原样保留（列 id / vMerge / dynamicColumns 自洽）。
 */
export function cloneControlTree(control: AnyControl): AnyControl {
  return cloneWithNewIds(control, undefined)
}

function cloneWithNewIds(control: AnyControl, parentId: string | undefined): AnyControl {
  const clone = snapshotControl(control)
  clone.id = genId()
  if (parentId) clone.childOf = parentId
  else delete clone.childOf
  if (clone.type === 'labelgrid') {
    const grid = clone as LabelGridControl
    const newGridId = clone.id
    grid.children = (grid.children ?? []).map((child) => cloneWithNewIds(child, newGridId))
  }
  return clone
}

/**
 * 是否为「同一个文档」：
 * - docKey 相同（没切过模板）；
 * - 或已保存模板的 id 相同（切到别的模板后又切回来）。
 * 两种情况粘贴都按「同模板」处理（+10mm 偏移），其余按跨模板处理（保持原坐标）。
 */
export function isSameSourceDocument(
  source: ControlClipboardSource,
  current: { docKey: string; templateId: string | null },
): boolean {
  if (source.docKey === current.docKey) return true
  return source.templateId !== null && source.templateId === current.templateId
}

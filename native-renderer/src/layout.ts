/**
 * 原生布局入口 —— 与浏览器预览、分页预算共用同一个 layout() 引擎，
 * 只把 TextMeasurer 换成 CanvasMeasurer（无 DOM）。
 *
 * 规格：docs/native-renderer-spec.md §2.6（rowSpanHeight 默认 'expand'）。
 */
import { layout as engineLayout } from '@op/core/layout-engine/pagination-engine'
import type { LayoutResult, RowSpanHeightMode } from '@op/core/layout-engine/types'
import type { TextMeasurer } from '@op/core/layout-engine/measure'
import type { AnyControl } from '@op/types/control'
import type { TemplateData } from '@op/types/template'
import { getDefaultMeasurer } from './measurer'

export interface LayoutOptions {
  /** 缺省用进程级 CanvasMeasurer 单例（与绘制同一实例） */
  measurer?: TextMeasurer
  /** 最大页数保护（默认由引擎决定） */
  maxPages?: number
  /** 默认 'expand'；'model' 仅用于回归对比 */
  rowSpanHeight?: RowSpanHeightMode
}

export async function layoutTemplate(
  template: TemplateData<AnyControl>,
  data: Record<string, unknown>,
  options: LayoutOptions = {},
): Promise<LayoutResult> {
  return engineLayout(template, data, {
    measurer: options.measurer ?? getDefaultMeasurer(),
    maxPages: options.maxPages,
    rowSpanHeight: options.rowSpanHeight ?? 'expand',
  })
}

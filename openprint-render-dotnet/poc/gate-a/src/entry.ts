import type { TextMeasurer } from '@op/core/layout-engine/measure'
import { layout } from '@op/core/layout-engine/pagination-engine'

type HostMeasure = (
  text: string,
  fontSize: number,
  fontWeight: string,
  widthMm: number,
  wrap: boolean,
) => string

function getHostMeasure(): HostMeasure {
  const fn = (globalThis as any).__op_measure
  if (typeof fn !== 'function') throw new Error('HOST_MEASURE_MISSING')
  return fn
}

function makeMeasurer(): TextMeasurer {
  return {
    measure(text, opts) {
      const encoded = String(
        getHostMeasure()(
          text,
          opts.fontSize,
          opts.fontWeight,
          opts.widthMm,
          opts.wrap !== false,
        ),
      )
      const sep = encoded.indexOf('|')
      if (sep < 0) throw new Error(`HOST_MEASURE_BAD:${encoded}`)
      const heightMm = Number(encoded.slice(0, sep))
      const lineCount = Math.max(1, Math.floor(Number(encoded.slice(sep + 1)) || 1))
      if (!isFinite(heightMm)) throw new Error(`HOST_MEASURE_BAD:${encoded}`)
      const lines: string[] = []
      for (let i = 0; i < lineCount; i++) lines.push('')
      return { heightMm, lines }
    },
  }
}

/**
 * 把 async layout() 的结果同步取出来。同步 Promise 下 then() 会立即执行；
 * 如果 Jint 把 then 排到微任务队列，这里会明确失败，而不是返回半成品。
 */
function resolveSync<T>(value: any): T {
  if (!value || typeof value.then !== 'function') return value as T
  let settled = 0
  let result: any
  let failure: any
  value.then(
    (v: any) => {
      settled = 1
      result = v
    },
    (e: any) => {
      settled = 2
      failure = e
    },
  )
  if (settled === 2) throw failure
  if (settled !== 1) throw new Error('ASYNC_BRIDGE_UNRESOLVED')
  return result as T
}

/**
 * 布局引擎里的 genId 会用 Date.now()/Math.random() 生成动态列 id，
 * 随机会破坏 LayoutResult 的可重复性（golden/hash/缓存键）。
 *
 * 在同步边界内临时替换为确定性实现，调用结束后恢复；因为 layout() 在同步
 * Promise 下全程同步，不存在跨请求泄漏。
 */
function withDeterministicIds<T>(fn: () => T): T {
  const math = Math as unknown as { random: () => number }
  const date = Date as unknown as { now: () => number }
  const origRandom = math.random
  const origNow = date.now
  let seed = 0x9e3779b9
  math.random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 4294967296
  }
  date.now = () => 1735689600000 // 2025-01-01T00:00:00Z，固定值
  try {
    return fn()
  } finally {
    math.random = origRandom
    date.now = origNow
  }
}

function opLayout(templateJson: string, dataJson: string, optionsJson?: string): string {
  const template = JSON.parse(String(templateJson))
  const data = dataJson ? JSON.parse(String(dataJson)) : {}
  const options = optionsJson ? JSON.parse(String(optionsJson)) : {}
  return withDeterministicIds(() => {
    const result = layout(template, data, {
      measurer: makeMeasurer(),
      maxPages: Number.isFinite(options.maxPages) ? options.maxPages : 50,
      rowSpanHeight: options.rowSpanHeight === 'model' ? 'model' : 'expand',
    })
    return JSON.stringify(resolveSync(result))
  })
}

;(globalThis as any).__op_layout = opLayout
;(globalThis as any).__op_version = 'poc-gate-a-1'
;(globalThis as any).OpenPrintLayout = {
  layout: opLayout,
  version: 'poc-gate-a-1',
}

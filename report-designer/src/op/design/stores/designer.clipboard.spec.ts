/**
 * designer store —— 控件复制 / 粘贴 / 再制
 *
 * 覆盖：
 * - 复制不 dirty、不进历史；快照与源控件隔离
 * - 同文档粘贴：新 id、+10mm、一步撤销、选中第一个
 * - 跨模板粘贴：保持原坐标；切走再切回同一已保存模板仍按同模板偏移
 * - 模块级剪贴板跨 Pinia 实例存活
 * - 页眉/页脚子控件：粘进目标同类型 zone；目标无 zone 降级 body
 * - zone 本体 / 标签网格卡片内子控件：跳过且不破坏旧剪贴板
 * - 整张标签网格：grid + children 全换 id，addControl 只调一次
 * - duplicateSelection：+10mm、一步撤销、不读写剪贴板
 * - loadTemplate / newBlankTemplate：清 pendingBindCell、重置 docKey
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useDesignerStore, DEFAULT_WATERMARK } from './designer'
import { useHistoryStore } from './history'
import {
  clearControlClipboard,
  clipboardPayload,
} from '@op/design/utils/control-clipboard'
import type { AnyControl, LabelGridControl, TextControl } from '@op/types/control'
import type { TemplateData } from '@op/types/template'

function makeText(over: Partial<TextControl> = {}): TextControl {
  return { id: 'txt-1', type: 'text', left: 10, top: 20, width: 40, height: 8, value: 'hello', ...over }
}

function makeGrid(over: Partial<LabelGridControl> = {}): LabelGridControl {
  return {
    id: 'grid-1',
    type: 'labelgrid',
    left: 5,
    top: 5,
    width: 120,
    height: 60,
    columns: 3,
    children: [
      { id: 'img-1', type: 'image', left: 0, top: 0, width: 20, height: 20, childOf: 'grid-1' },
      { id: 'txt-2', type: 'text', left: 0, top: 22, width: 20, height: 5, childOf: 'grid-1' },
    ],
    ...over,
  }
}

type Section = {
  type: 'header' | 'footer' | 'body'
  height?: number
  repeat?: boolean
  components: AnyControl[]
}

function makeData(
  components: AnyControl[] = [],
  opts: { header?: AnyControl[]; footer?: AnyControl[] } = {},
): TemplateData<AnyControl> {
  const sections: Section[] = []
  if (opts.header) sections.push({ type: 'header', height: 20, repeat: true, components: opts.header })
  if (opts.footer) sections.push({ type: 'footer', height: 15, repeat: true, components: opts.footer })
  sections.push({ type: 'body', components })
  return {
    version: '1.0',
    document: {
      type: 'report',
      page: {
        width: 210,
        height: 297,
        unit: 'mm',
        orientation: 'portrait',
        margin: { top: 10, bottom: 10, left: 10, right: 10 },
        backgroundColor: '#ffffff',
        watermark: { ...DEFAULT_WATERMARK },
      },
      sections,
    },
  } as unknown as TemplateData<AnyControl>
}

function makeFakeDesigner() {
  return {
    effectivePageCount: 1,
    setPage: vi.fn(),
    setManualPageCount: vi.fn(),
    setPageBackground: vi.fn(),
    setWatermark: vi.fn(),
    clearControls: vi.fn(),
    addControl: vi.fn(),
    removeControl: vi.fn(),
    setActiveControl: vi.fn(),
    setGridVisible: vi.fn(),
    setGridSize: vi.fn(),
    setGridColor: vi.fn(),
  }
}

/** 把 fake designer 挂到 store，并返回它 */
function attachDesigner(store: ReturnType<typeof useDesignerStore>) {
  const fake = makeFakeDesigner()
  store.designer = fake as unknown as typeof store.designer
  return fake
}

beforeEach(() => {
  setActivePinia(createPinia())
  clearControlClipboard()
})

describe('copySelection', () => {
  it('复制不标脏、不进历史栈，剪贴板有内容', () => {
    const store = useDesignerStore()
    const fake = attachDesigner(store)
    store.controls.push(makeText())
    store.selectedIds = ['txt-1']

    const res = store.copySelection()

    expect(res).toEqual({ ok: true, count: 1, skipped: 0 })
    expect(store.dirty).toBe(false)
    expect(useHistoryStore().canUndo).toBe(false)
    expect(store.canPaste).toBe(true)
    expect(store.clipboardItemCount).toBe(1)
    expect(fake.addControl).not.toHaveBeenCalled()
  })

  it('复制后修改源控件，粘贴仍是复制时的快照', () => {
    const store = useDesignerStore()
    attachDesigner(store)
    store.controls.push(makeText({ left: 30, top: 40 }))
    store.selectedIds = ['txt-1']
    store.copySelection()

    // 复制后继续编辑源控件
    store.controls[0]!.left = 999
    ;(store.controls[0] as TextControl).value = 'changed'

    const res = store.pasteControls()
    expect(res.ok).toBe(true)
    const pasted = store.controls[1] as TextControl
    // 同一文档 → +10mm（基于复制时的 30/40）
    expect(pasted.left).toBe(40)
    expect(pasted.top).toBe(50)
    expect(pasted.value).toBe('hello')
  })

  it('空选择 / 不可复制项不覆盖旧剪贴板', () => {
    const store = useDesignerStore()
    attachDesigner(store)
    store.controls.push(makeText())
    store.selectedIds = ['txt-1']
    store.copySelection()
    const keep = clipboardPayload.value

    // 空选择
    store.selectedIds = []
    expect(store.copySelection().ok).toBe(false)
    expect(clipboardPayload.value).toBe(keep)

    // 选中 zone 本体（不支持单独复制）
    store.zones.push({
      id: 'zone-h',
      type: 'zone',
      zone: 'header',
      left: 0,
      top: 0,
      width: 210,
      height: 20,
      zoneHeight: 20,
      repeat: true,
      printable: true,
      children: [],
    })
    store.selectedIds = ['zone-h']
    const res = store.copySelection()
    expect(res.ok).toBe(false)
    expect(res.skipped).toBe(1)
    expect(clipboardPayload.value).toBe(keep)
  })
})

describe('pasteControls —— 同文档', () => {
  it('新 id、+10mm、标脏、选中第一个、一步撤销', () => {
    const store = useDesignerStore()
    const fake = attachDesigner(store)
    store.controls.push(makeText({ id: 'a', left: 30, top: 40 }), makeText({ id: 'b', left: 60, top: 70 }))
    store.selectedIds = ['a', 'b']
    store.copySelection()

    const res = store.pasteControls()

    expect(res.ok).toBe(true)
    expect(res.count).toBe(2)
    expect(res.sourceName).toBeTruthy()
    expect(store.controls).toHaveLength(4)
    const clones = store.controls.slice(2) as TextControl[]
    expect(clones.map((c) => c.id)).not.toContain('a')
    expect(clones.map((c) => c.id)).not.toContain('b')
    expect(clones.map((c) => [c.left, c.top])).toEqual([
      [40, 50],
      [70, 80],
    ])
    expect(store.dirty).toBe(true)
    expect(store.selectedIds).toEqual([clones[0]!.id])
    expect(fake.setActiveControl).toHaveBeenLastCalledWith(clones[0]!.id)
    // 一次粘贴 = 一步历史
    expect(useHistoryStore().undoStack).toHaveLength(1)

    store.undo()
    expect(store.controls.map((c) => c.id)).toEqual(['a', 'b'])

    store.redo()
    expect(store.controls).toHaveLength(4)
    expect(store.controls.slice(2).map((c) => c.id)).toEqual(clones.map((c) => c.id))
  })

  it('剪贴板为空 → ok=false，不产生任何副作用', () => {
    const store = useDesignerStore()
    attachDesigner(store)
    const res = store.pasteControls()
    expect(res).toEqual({ ok: false, count: 0, skipped: 0, fallbackToBody: 0, sourceName: null })
    expect(store.controls).toHaveLength(0)
    expect(store.dirty).toBe(false)
  })
})

describe('pasteControls —— 跨模板', () => {
  it('复制 → 打开另一模板 → 粘贴：坐标原样保留', () => {
    const store = useDesignerStore()
    attachDesigner(store)
    store.controls.push(makeText({ id: 'txt-a', left: 30, top: 40 }))
    store.selectedIds = ['txt-a']
    store.copySelection()

    store.loadTemplate({ id: 'tpl-b', name: '模板B', data: makeData() })
    expect(store.controls).toHaveLength(0)

    const res = store.pasteControls()
    expect(res.ok).toBe(true)
    // 来源名是复制时所在模板（此处是 store 默认模板名）
    expect(res.sourceName).toBe('销售出库单模板')
    const pasted = store.controls[0] as TextControl
    expect(pasted.id).not.toBe('txt-a')
    expect(pasted.left).toBe(30)
    expect(pasted.top).toBe(40)
    expect(store.dirty).toBe(true)
  })

  it('切到别的模板再切回同一已保存模板（templateId 相同）→ 仍按同模板 +10mm', () => {
    const store = useDesignerStore()
    attachDesigner(store)
    const dataA = makeData([makeText({ id: 'txt-a', left: 30, top: 40 })])
    store.loadTemplate({ id: 'tpl-a', name: '模板A', data: dataA })
    store.selectedIds = ['txt-a']
    store.copySelection()

    store.loadTemplate({ id: 'tpl-b', name: '模板B', data: makeData() })
    store.loadTemplate({ id: 'tpl-a', name: '模板A', data: dataA })

    const res = store.pasteControls()
    expect(res.ok).toBe(true)
    const pasted = store.controls.find((c) => c.id !== 'txt-a') as TextControl
    expect(pasted.left).toBe(40)
    expect(pasted.top).toBe(50)
  })

  it('新空白模板会重置 docKey：未保存模板之间粘贴不偏移', () => {
    const store = useDesignerStore()
    attachDesigner(store)
    store.controls.push(makeText({ id: 'txt-a', left: 30, top: 40 }))
    store.selectedIds = ['txt-a']
    store.copySelection()

    store.newBlankTemplate()
    store.pasteControls()

    const pasted = store.controls[0] as TextControl
    expect(pasted.left).toBe(30)
    expect(pasted.top).toBe(40)
  })

  it('模块级剪贴板跨 Pinia 实例存活', () => {
    const store1 = useDesignerStore()
    attachDesigner(store1)
    store1.controls.push(makeText({ left: 10, top: 20 }))
    store1.selectedIds = ['txt-1']
    expect(store1.copySelection().ok).toBe(true)

    setActivePinia(createPinia())
    const store2 = useDesignerStore()
    expect(store2.canPaste).toBe(true)

    const res = store2.pasteControls()
    expect(res.ok).toBe(true)
    expect(store2.controls).toHaveLength(1)
    // 不同 Pinia 实例 = 新文档（docKey 不同、均未保存）→ 视为跨模板
    expect(store2.controls[0]!.left).toBe(10)
  })
})

describe('页眉 / 页脚子控件', () => {
  it('粘进目标模板的同类型 zone，并传 zoneHostId', () => {
    const store = useDesignerStore()
    const fake = attachDesigner(store)
    const dataA = makeData([], { header: [makeText({ id: 'hdr-a', left: 5, top: 2 })] })
    store.loadTemplate({ id: 'tpl-a', name: '模板A', data: dataA })
    expect(store.zones).toHaveLength(1)
    store.selectedIds = ['hdr-a']
    expect(store.copySelection()).toEqual({ ok: true, count: 1, skipped: 0 })

    const dataB = makeData([], { header: [] })
    store.loadTemplate({ id: 'tpl-b', name: '模板B', data: dataB })
    const zoneId = store.zones[0]!.id

    const res = store.pasteControls()
    expect(res.ok).toBe(true)
    expect(res.fallbackToBody).toBe(0)
    expect(store.controls).toHaveLength(0)
    expect(store.zones[0]!.children).toHaveLength(1)
    const clone = store.zones[0]!.children[0]!
    expect(clone.id).not.toBe('hdr-a')
    expect(clone.left).toBe(5)
    expect(clone.top).toBe(2)
    expect(fake.addControl).toHaveBeenLastCalledWith(clone, { select: false, zoneHostId: zoneId })
    // 撤销 → zone 子控件被移除
    store.undo()
    expect(store.zones[0]!.children).toHaveLength(0)
  })

  it('目标模板没有 zone → 降级到 body，fallbackToBody=1', () => {
    const store = useDesignerStore()
    const fake = attachDesigner(store)
    const dataA = makeData([], { footer: [makeText({ id: 'ftr-a', left: 5, top: 2 })] })
    store.loadTemplate({ id: 'tpl-a', name: '模板A', data: dataA })
    store.selectedIds = ['ftr-a']
    store.copySelection()

    store.loadTemplate({ id: 'tpl-c', name: '模板C', data: makeData() })
    const res = store.pasteControls()

    expect(res.ok).toBe(true)
    expect(res.fallbackToBody).toBe(1)
    expect(store.controls).toHaveLength(1)
    expect(fake.addControl).toHaveBeenLastCalledWith(store.controls[0], { select: false })
  })
})

describe('标签网格', () => {
  it('整张网格复制 → 粘贴：grid 与 children 全换 id，addControl 只调一次', () => {
    const store = useDesignerStore()
    const fake = attachDesigner(store)
    store.controls.push(makeGrid())
    store.selectedIds = ['grid-1']

    expect(store.copySelection()).toEqual({ ok: true, count: 1, skipped: 0 })
    fake.addControl.mockClear()

    const res = store.pasteControls()
    expect(res.ok).toBe(true)
    expect(res.count).toBe(1)

    const grid = store.controls[1] as LabelGridControl
    expect(grid.type).toBe('labelgrid')
    expect(grid.id).not.toBe('grid-1')
    expect(grid.children).toHaveLength(2)
    for (const child of grid.children) {
      expect(child.childOf).toBe(grid.id)
      expect(['img-1', 'txt-2']).not.toContain(child.id)
    }
    // 网格整体一个画布对象（children 由 CanvasDesigner.syncGridChildren 内部处理）
    expect(fake.addControl).toHaveBeenCalledTimes(1)
    expect(fake.addControl).toHaveBeenCalledWith(grid, { select: false })
  })

  it('只选中卡片内子控件（父网格未选中）→ 跳过，不破坏旧剪贴板', () => {
    const store = useDesignerStore()
    attachDesigner(store)
    store.controls.push(makeGrid())
    // 先复制一个普通控件，确认旧剪贴板不被误清
    store.controls.push(makeText({ id: 'keep-me' }))
    store.selectedIds = ['keep-me']
    store.copySelection()
    const keep = clipboardPayload.value

    store.selectedIds = ['img-1']
    const res = store.copySelection()
    expect(res.ok).toBe(false)
    expect(res.skipped).toBe(1)
    expect(clipboardPayload.value).toBe(keep)
  })
})

describe('duplicateSelection（Ctrl+D 再制）', () => {
  it('+10mm、标脏、一步撤销、不读写剪贴板', () => {
    const store = useDesignerStore()
    attachDesigner(store)
    store.controls.push(makeText({ left: 30, top: 40 }))
    store.selectedIds = ['txt-1']
    store.copySelection()
    const clip = clipboardPayload.value

    const res = store.duplicateSelection()
    expect(res).toEqual({ ok: true, count: 1, skipped: 0 })
    expect(store.controls).toHaveLength(2)
    expect(store.controls[1]!.left).toBe(40)
    expect(store.controls[1]!.top).toBe(50)
    expect(store.dirty).toBe(true)
    // 不读写用户剪贴板
    expect(clipboardPayload.value).toBe(clip)
    // 一步撤销
    expect(useHistoryStore().undoStack).toHaveLength(1)
    store.undo()
    expect(store.controls).toHaveLength(1)
  })

  it('空选择 → ok=false，无副作用', () => {
    const store = useDesignerStore()
    attachDesigner(store)
    const res = store.duplicateSelection()
    expect(res).toEqual({ ok: false, count: 0, skipped: 0 })
    expect(store.dirty).toBe(false)
  })
})

describe('loadTemplate / newBlankTemplate 清理', () => {
  it('loadTemplate 清待绑态与单元格编辑态', () => {
    const store = useDesignerStore()
    attachDesigner(store)
    store.controls.push(makeText())
    store.setPendingBind('txt-1', 0, 0)
    expect(store.pendingBindCell).not.toBeNull()
    store.loadTemplate({ id: 'tpl-x', name: 'X', data: makeData() })
    expect(store.pendingBindCell).toBeNull()

    store.openCellEditor('txt-1', 0, 0)
    expect(store.editingCell).not.toBeNull()
    store.loadTemplate({ id: 'tpl-x', name: 'X', data: makeData() })
    expect(store.editingCell).toBeNull()
  })

  it('newBlankTemplate 清待绑态', () => {
    const store = useDesignerStore()
    attachDesigner(store)
    store.setPendingBind('txt-1', 0, 0)
    store.newBlankTemplate()
    expect(store.pendingBindCell).toBeNull()
    expect(store.controls).toHaveLength(0)
  })

  it('loadTemplate 不触碰剪贴板（仍可粘贴回刚离开的模板）', () => {
    const store = useDesignerStore()
    attachDesigner(store)
    store.controls.push(makeText())
    store.selectedIds = ['txt-1']
    store.copySelection()

    store.loadTemplate({ id: 'tpl-y', name: 'Y', data: makeData() })
    expect(store.canPaste).toBe(true)
  })
})

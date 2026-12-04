/**
 * 控件剪贴板工具单测
 *
 * 覆盖：
 * - snapshotControl 深拷贝隔离
 * - cloneControlTree 重新发 id（顶层 / 标签网格 children / childOf），表列 id 保持不变
 * - isSameSourceDocument 同文档判定
 * - 模块级剪贴板 set/clear/hasItems
 */
import { beforeEach, describe, expect, it } from 'vitest'
import {
  clearControlClipboard,
  clipboardHasItems,
  clipboardPayload,
  cloneControlTree,
  isSameSourceDocument,
  setControlClipboard,
  snapshotControl,
  type ControlClipboardPayload,
} from './control-clipboard'
import type { AnyControl, ImageControl, LabelGridControl, TableControl, TextControl } from '@op/types/control'

function makeText(over: Partial<TextControl> = {}): TextControl {
  return { id: 'txt-1', type: 'text', left: 10, top: 20, width: 40, height: 8, value: 'hello', ...over }
}

function makeGrid(): LabelGridControl {
  return {
    id: 'grid-1',
    type: 'labelgrid',
    left: 0,
    top: 0,
    width: 120,
    height: 60,
    columns: 3,
    children: [
      { id: 'img-1', type: 'image', left: 0, top: 0, width: 20, height: 20, childOf: 'grid-1' },
      { id: 'txt-2', type: 'text', left: 0, top: 22, width: 20, height: 5, childOf: 'grid-1' },
    ],
  }
}

function makeTable(): TableControl {
  return {
    id: 'tbl-1',
    type: 'table',
    left: 0,
    top: 0,
    width: 180,
    height: 40,
    columns: [
      { id: 'col-a', title: '名称', field: 'name', width: 90 },
      { id: 'col-b', title: '数量', field: 'qty', width: 90 },
    ],
    options: { borders: 'all', verticalAlign: 'middle' },
    headerRows: 1,
    designRows: 1,
    staticRows: 0,
    cells: [
      [
        { text: '名称', contentType: 'fixed' },
        { text: '数量', contentType: 'fixed' },
      ],
      [
        { text: '默认', contentType: 'fixed' },
        { text: '1', contentType: 'fixed' },
      ],
    ],
  }
}

function makePayload(items: ControlClipboardPayload['items']): ControlClipboardPayload {
  return {
    version: 1,
    at: 0,
    source: { templateId: null, templateName: 'A', docKey: 'doc-a' },
    items,
  }
}

beforeEach(() => {
  clearControlClipboard()
})

describe('snapshotControl', () => {
  it('深拷贝：改源控件不影响快照（嵌套对象也隔离）', () => {
    const src = makeText({ style: { fontSize: 12 } })
    const snap = snapshotControl(src)
    src.value = 'changed'
    src.style!.fontSize = 30
    src.left = 99
    expect(snap.value).toBe('hello')
    expect(snap.style!.fontSize).toBe(12)
    expect(snap.left).toBe(10)
    expect(snap).not.toBe(src)
  })
})

describe('cloneControlTree', () => {
  it('顶层控件：新 id、原对象不变、childOf 被清除', () => {
    const src = makeText({ childOf: 'stale-host' })
    const clone = cloneControlTree(src)
    expect(clone.id).not.toBe(src.id)
    expect(src.id).toBe('txt-1')
    expect(clone.childOf).toBeUndefined()
    expect(clone.left).toBe(src.left)
    expect(clone.value).toBe('hello')
  })

  it('标签网格：grid 与 children 全部换新 id，childOf 指向新 grid', () => {
    const src = makeGrid()
    const clone = cloneControlTree(src) as LabelGridControl
    expect(clone.id).not.toBe(src.id)
    expect(clone.children).toHaveLength(2)
    const oldIds = src.children.map((c) => c.id)
    for (const child of clone.children) {
      expect(oldIds).not.toContain(child.id)
      expect(child.childOf).toBe(clone.id)
    }
    // 子控件 id 互不相同
    expect(new Set(clone.children.map((c) => c.id)).size).toBe(2)
    // 原网格 children 保持原 id
    expect(src.children.map((c) => c.id)).toEqual(['img-1', 'txt-2'])
  })

  it('嵌套标签网格：递归换 id', () => {
    const inner = makeGrid()
    inner.id = 'inner-grid'
    inner.children.forEach((c) => (c.childOf = 'inner-grid'))
    const outer: LabelGridControl = {
      id: 'outer-grid',
      type: 'labelgrid',
      left: 0,
      top: 0,
      width: 100,
      height: 50,
      columns: 1,
      children: [inner],
    }
    const clone = cloneControlTree(outer) as LabelGridControl
    const clonedInner = clone.children[0] as LabelGridControl
    expect(clonedInner.id).not.toBe('inner-grid')
    expect(clonedInner.childOf).toBe(clone.id)
    for (const child of clonedInner.children) {
      expect(child.childOf).toBe(clonedInner.id)
      expect(['img-1', 'txt-2']).not.toContain(child.id)
    }
  })

  it('表格：列 id 不变（vMerge / dynamicColumns 依赖本表内部列 id）', () => {
    const src = makeTable()
    const clone = cloneControlTree(src) as TableControl
    expect(clone.id).not.toBe(src.id)
    expect(clone.columns.map((c) => c.id)).toEqual(['col-a', 'col-b'])
    // 单元格内容原样保留
    expect(clone.cells![0]![0]!.text).toBe('名称')
  })

  it('深拷贝：克隆后再改克隆不影响原对象', () => {
    const src = makeGrid()
    const clone = cloneControlTree(src) as LabelGridControl
    ;(clone.children[0] as ImageControl).width = 999
    expect((src.children[0] as ImageControl).width).toBe(20)
  })
})

describe('isSameSourceDocument', () => {
  const source = { templateId: 'tpl-a', templateName: 'A', docKey: 'doc-a' }

  it('docKey 相同 → 同文档', () => {
    expect(isSameSourceDocument(source, { docKey: 'doc-a', templateId: 'tpl-b' })).toBe(true)
  })

  it('切走再切回同一已保存模板（templateId 相同）→ 同文档', () => {
    expect(isSameSourceDocument(source, { docKey: 'doc-b', templateId: 'tpl-a' })).toBe(true)
  })

  it('不同 docKey 且不同 templateId → 跨模板', () => {
    expect(isSameSourceDocument(source, { docKey: 'doc-b', templateId: 'tpl-b' })).toBe(false)
  })

  it('源模板未保存（templateId=null）且 docKey 不同 → 跨模板', () => {
    const unsaved = { templateId: null, templateName: 'A', docKey: 'doc-a' }
    expect(isSameSourceDocument(unsaved, { docKey: 'doc-b', templateId: null })).toBe(false)
  })

  it('当前未保存（templateId=null）且 docKey 不同 → 跨模板', () => {
    expect(isSameSourceDocument(source, { docKey: 'doc-b', templateId: null })).toBe(false)
  })
})

describe('模块级剪贴板', () => {
  it('set → hasItems=true；clear → false', () => {
    expect(clipboardHasItems()).toBe(false)
    setControlClipboard(makePayload([{ control: makeText() }]))
    expect(clipboardHasItems()).toBe(true)
    expect(clipboardPayload.value?.items).toHaveLength(1)
    clearControlClipboard()
    expect(clipboardHasItems()).toBe(false)
    expect(clipboardPayload.value).toBeNull()
  })

  it('空 items 视为无内容', () => {
    setControlClipboard(makePayload([]))
    expect(clipboardHasItems()).toBe(false)
  })

  it('保留 zoneType 与来源模板名', () => {
    setControlClipboard({
      ...makePayload([{ control: makeText(), zoneType: 'header' }]),
      source: { templateId: 'tpl-a', templateName: '来源模板', docKey: 'doc-a' },
    })
    expect(clipboardPayload.value?.items[0]!.zoneType).toBe('header')
    expect(clipboardPayload.value?.source.templateName).toBe('来源模板')
  })
})

describe('AnyControl 类型兼容', () => {
  it('cloneControlTree 返回的控件类型不变', () => {
    const kinds: AnyControl[] = [makeText(), makeGrid(), makeTable()]
    expect(kinds.map((c) => cloneControlTree(c).type)).toEqual(['text', 'labelgrid', 'table'])
  })
})

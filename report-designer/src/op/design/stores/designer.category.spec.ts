/**
 * 模板类型（Category）随模板保存 / 复制的语义（2026-12-04）
 *
 * 背景：原「另存为」→ saveTemplateAs → create 不带 Category，副本会丢类型。
 * 现在 store 持有 category：
 * - loadTemplate 从记录加载（顶栏「类型」入口展示当前值）；
 * - saveTemplate 非空时写回（update / create）；
 * - 复制模板 = saveTemplateAs → create，类型 + 匹配规则一并写入新记录；
 * - 导入模板视为新模板，类型清空。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useDesignerStore, DEFAULT_WATERMARK } from './designer'
import type { AnyControl } from '@op/types/control'
import type { MatchRule, TemplateData } from '@op/types/template'
import type { TemplateRecord, TemplateRepository } from '@op/repository/types'

const DATA = {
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
    sections: [{ type: 'body', components: [] }],
  },
} as unknown as TemplateData<AnyControl>

const RULES: MatchRule[] = [
  { field: 'Header.Code', operator: 'Equals', value: 'X01', priority: 1 },
]

function makeRepo() {
  const saved: TemplateRecord = {
    id: 'tpl-new',
    name: '副本',
    updatedAt: '2026-12-04T00:00:00.000Z',
    data: DATA,
  }
  return {
    list: vi.fn(async () => []),
    get: vi.fn(async () => null),
    create: vi.fn(async (input: Omit<TemplateRecord, 'id' | 'updatedAt'>) => ({
      ...saved,
      ...input,
    })),
    update: vi.fn(async (id: string, input: Partial<TemplateRecord>) => ({
      ...saved,
      id,
      ...input,
    })),
    remove: vi.fn(async () => undefined),
  }
}

const fakeDesigner = {
  effectivePageCount: 1,
  setPage: vi.fn(),
  setManualPageCount: vi.fn(),
  setPageBackground: vi.fn(),
  setWatermark: vi.fn(),
  setGridVisible: vi.fn(),
  setGridSize: vi.fn(),
  setGridColor: vi.fn(),
  clearControls: vi.fn(),
  addControl: vi.fn(),
  serialize: vi.fn(() => null),
}

function setup() {
  const store = useDesignerStore()
  const repo = makeRepo()
  store.setRepository(repo as unknown as TemplateRepository, 'cloud')
  store.designer = fakeDesigner as unknown as typeof store.designer
  return { store, repo }
}

beforeEach(() => {
  setActivePinia(createPinia())
})

describe('模板类型（Category）', () => {
  it('loadTemplate 从记录加载类型', () => {
    const { store } = setup()
    store.loadTemplate({ id: 'tpl-1', name: 'A', data: DATA, category: 'ContainerLabel' })
    expect(store.category).toBe('ContainerLabel')
  })

  it('setCategory 标 dirty；保存（update）时写回 Category', async () => {
    const { store, repo } = setup()
    store.loadTemplate({ id: 'tpl-1', name: 'A', data: DATA })
    expect(store.category).toBe('')

    store.setCategory('BoxLabel')
    expect(store.dirty).toBe(true)

    const res = await store.saveTemplate()
    expect(res).toEqual({ ok: true })
    expect(repo.update).toHaveBeenCalledTimes(1)
    expect(repo.update.mock.calls[0]![0]).toBe('tpl-1')
    expect(repo.update.mock.calls[0]![1].category).toBe('BoxLabel')
  })

  it('类型为空时 update 不带 category 字段（不覆盖已有值）', async () => {
    const { store, repo } = setup()
    store.loadTemplate({ id: 'tpl-1', name: 'A', data: DATA })
    await store.saveTemplate()
    expect('category' in repo.update.mock.calls[0]![1]).toBe(false)
  })

  it('复制模板（saveTemplateAs）继承类型 + 匹配规则', async () => {
    const { store, repo } = setup()
    store.loadTemplate({
      id: 'tpl-1',
      name: 'A',
      data: DATA,
      category: 'ContainerLabel',
      matchRules: RULES,
    })

    const res = await store.saveTemplateAs('A 副本')

    expect(res).toEqual({ ok: true })
    expect(repo.create).toHaveBeenCalledTimes(1)
    const input = repo.create.mock.calls[0]![0]
    expect(input.name).toBe('A 副本')
    expect(input.category).toBe('ContainerLabel')
    expect(input.matchRules).toEqual(RULES)
    expect(store.currentTemplateId).toBe('tpl-new')
  })

  it('导入模板视为新模板：类型清空，create 不带 category', async () => {
    const { store, repo } = setup()
    store.loadImportedTemplate('导入模板', DATA)
    expect(store.category).toBe('')

    await store.saveTemplate()
    expect(repo.create).toHaveBeenCalledTimes(1)
    expect('category' in repo.create.mock.calls[0]![0]).toBe(false)
  })

  it('newBlankTemplate 清空类型', () => {
    const { store } = setup()
    store.loadTemplate({ id: 'tpl-1', name: 'A', data: DATA, category: 'ContainerLabel' })
    store.newBlankTemplate()
    expect(store.category).toBe('')
  })
})

/**
 * 导入模板的保存语义（2026-11-30 用户反馈：导入的模板保存不了）
 *
 * 旧实现用 `import-${Date.now()}` 当 currentTemplateId，saveTemplate 见到非空 id
 * 就走 repository.update(假 id)：本地仓库抛「模板不存在」、UMC PUT 不存在的模板。
 * 导入必须视为「尚未入库的新模板」→ id=null + dirty → 保存走 create。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useDesignerStore, DEFAULT_WATERMARK } from './designer'
import type { AnyControl } from '@op/types/control'
import type { TemplateData } from '@op/types/template'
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

function makeRepo() {
  const saved: TemplateRecord = {
    id: 'tpl-new',
    name: '导入模板',
    updatedAt: '2026-11-30T00:00:00.000Z',
    data: DATA,
  }
  return {
    list: vi.fn(async () => []),
    get: vi.fn(async () => null),
    create: vi.fn(async (input: Omit<TemplateRecord, 'id' | 'updatedAt'>) => ({
      ...saved,
      name: input.name,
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
  clearControls: vi.fn(),
  addControl: vi.fn(),
  serialize: vi.fn(() => null),
}

beforeEach(() => {
  setActivePinia(createPinia())
})

describe('loadImportedTemplate → saveTemplate', () => {
  it('导入 = 未入库新模板：标脏、保存走 create（不再 update 假 id）', async () => {
    const store = useDesignerStore()
    const repo = makeRepo()
    store.setRepository(repo as unknown as TemplateRepository, 'cloud')
    store.designer = fakeDesigner as unknown as typeof store.designer

    store.loadImportedTemplate('导入模板', DATA)

    expect(store.currentTemplateId).toBeNull()
    expect(store.dirty).toBe(true)
    expect(store.templateName).toBe('导入模板')

    const res = await store.saveTemplate()

    expect(res).toEqual({ ok: true })
    expect(repo.create).toHaveBeenCalledTimes(1)
    expect(repo.update).not.toHaveBeenCalled()
    expect(repo.create.mock.calls[0]![0].name).toBe('导入模板')
    expect(store.currentTemplateId).toBe('tpl-new')
    expect(store.dirty).toBe(false)
  })

  it('首次保存后再保存走 update，不会重复建模板', async () => {
    const store = useDesignerStore()
    const repo = makeRepo()
    store.setRepository(repo as unknown as TemplateRepository, 'cloud')
    store.designer = fakeDesigner as unknown as typeof store.designer

    store.loadImportedTemplate('导入模板', DATA)
    await store.saveTemplate()
    await store.saveTemplate()

    expect(repo.create).toHaveBeenCalledTimes(1)
    expect(repo.update).toHaveBeenCalledTimes(1)
    expect(repo.update.mock.calls[0]![0]).toBe('tpl-new')
  })
})

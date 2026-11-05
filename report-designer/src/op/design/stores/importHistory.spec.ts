import { describe, it, expect, beforeEach } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useImportHistoryStore } from './importHistory'

// vitest 默认 node 环境无 localStorage,importHistory 用了 → 加最小 polyfill
// (不引 jsdom,跑得快;只覆盖 getItem/setItem/removeItem/clear)
class MemoryStorage {
  private map = new Map<string, string>()
  getItem(k: string): string | null { return this.map.has(k) ? this.map.get(k)! : null }
  setItem(k: string, v: string): void { this.map.set(k, v) }
  removeItem(k: string): void { this.map.delete(k) }
  clear(): void { this.map.clear() }
  key(i: number): string | null { return Array.from(this.map.keys())[i] ?? null }
  get length(): number { return this.map.size }
}
;(globalThis as any).localStorage = new MemoryStorage()

const STORAGE_KEY = 'openprint:import-history-v1'

function makeItem(sourceId: string, sourceName: string, importedAt: number) {
  return {
    sourceId,
    sourceName,
    envelope: { Header: { X: 'y' } },
    fieldCount: 5,
    recordCount: 10,
    importedAt,
  }
}

describe('importHistory store', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    localStorage.clear()
  })

  it('add() 写入内存 + localStorage', () => {
    const s = useImportHistoryStore()
    s.add(makeItem('a', 'name-a', 1000))
    expect(s.items).toHaveLength(1)
    expect(s.items[0].sourceName).toBe('name-a')
    const raw = localStorage.getItem(STORAGE_KEY)
    expect(raw).toBeTruthy()
    expect(JSON.parse(raw!)).toHaveLength(1)
  })

  it('add() 同 sourceId 视为同一条:更新 envelope + 置顶', () => {
    const s = useImportHistoryStore()
    s.add(makeItem('a', 'name-a', 1000))
    s.add(makeItem('b', 'name-b', 2000))
    s.add(makeItem('a', 'name-a-v2', 3000))  // 重导 a
    expect(s.items).toHaveLength(2)
    // a 应该被移到第一位(置顶)
    expect(s.items[0].sourceId).toBe('a')
    expect(s.items[0].sourceName).toBe('name-a-v2')
    expect(s.items[1].sourceId).toBe('b')
  })

  it('LRU 上限 20:超过后最早的被淘汰', () => {
    const s = useImportHistoryStore()
    for (let i = 0; i < 25; i++) {
      s.add(makeItem(`id-${i}`, `name-${i}`, i))
    }
    expect(s.items).toHaveLength(20)
    // 最新加入的 id-24 应该在第一位
    expect(s.items[0].sourceId).toBe('id-24')
    // 最老的 id-0~4 已经被淘汰
    expect(s.items.find((x) => x.sourceId === 'id-0')).toBeUndefined()
  })

  it('remove() 删除单条', () => {
    const s = useImportHistoryStore()
    s.add(makeItem('a', 'name-a', 1000))
    s.add(makeItem('b', 'name-b', 2000))
    s.remove('a')
    expect(s.items).toHaveLength(1)
    expect(s.items[0].sourceId).toBe('b')
  })

  it('rename() 更新 sourceName(忽略空字符串)', () => {
    const s = useImportHistoryStore()
    s.add(makeItem('a', 'old', 1000))
    s.rename('a', '  new-name  ')
    expect(s.items[0].sourceName).toBe('new-name')
    s.rename('a', '   ')  // trim 后空
    expect(s.items[0].sourceName).toBe('new-name')  // 不变
  })

  it('clearAll() 清空内存 + localStorage', () => {
    const s = useImportHistoryStore()
    s.add(makeItem('a', 'a', 1))
    s.add(makeItem('b', 'b', 2))
    s.clearAll()
    expect(s.items).toHaveLength(0)
    expect(localStorage.getItem(STORAGE_KEY)).toBe('[]')
  })

  it('localStorage 损坏 → 启动时容错为空', () => {
    localStorage.setItem(STORAGE_KEY, 'not-valid-json{')
    // 重新创建 store 实例(模拟新启动)
    setActivePinia(createPinia())
    const s = useImportHistoryStore()
    expect(s.items).toEqual([])
  })

  it('localStorage 里缺字段的项被过滤掉', () => {
    const bad = [
      { sourceId: 'a', sourceName: 'ok', envelope: { x: 1 }, importedAt: 1, fieldCount: 1, recordCount: 1 },
      { sourceId: 'b' /* 缺 sourceName/envelope/importedAt */ },
      null,
      'string-not-object',
    ]
    localStorage.setItem(STORAGE_KEY, JSON.stringify(bad))
    setActivePinia(createPinia())
    const s = useImportHistoryStore()
    expect(s.items).toHaveLength(1)
    expect(s.items[0].sourceId).toBe('a')
  })

  it('getById() 按 sourceId 查找', () => {
    const s = useImportHistoryStore()
    s.add(makeItem('a', 'name-a', 1000))
    s.add(makeItem('b', 'name-b', 2000))
    expect(s.getById('a')?.sourceName).toBe('name-a')
    expect(s.getById('nope')).toBeUndefined()
  })

  it('超过 20 条:从 localStorage 加载时已自动截断', () => {
    const many = Array.from({ length: 30 }, (_, i) => makeItem(`id-${i}`, `n-${i}`, i))
    localStorage.setItem(STORAGE_KEY, JSON.stringify(many))
    setActivePinia(createPinia())
    const s = useImportHistoryStore()
    expect(s.items).toHaveLength(20)
  })
})

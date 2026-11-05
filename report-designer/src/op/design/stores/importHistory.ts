/**
 * importHistory store —— 已导入数据的本地缓存（localStorage LRU）
 *
 * 单一职责：
 * - 缓存每次"导入数据"产生的 envelope + 命名 + 元数据（fieldCount/recordCount）
 * - 限制 20 条 LRU（防 localStorage 爆，20 × 50KB ≈ 1MB 安全）
 * - 支持用户重命名（sourceName 可独立于文件名）
 * - 刷新页面后由 fieldCatalog.init() 调 restoreInjections() 重新注入
 *
 * 与 fieldCatalog 的边界：
 * - 本 store **只管元数据 + envelope**，不持有字段定义
 * - 字段定义走 fieldCatalog._injectedFields / _injectedMeta，restoreInjections() 重建
 * - 删除时**只**清本 store + fieldCatalog.clearInjection(id)，不碰 activeSourceId
 *   （让上层组件决定是否切走）
 */
import { defineStore } from 'pinia'
import { ref } from 'vue'

const STORAGE_KEY = 'openprint:import-history-v1'
const MAX_ENTRIES = 20

export interface ImportHistoryItem {
  /** 与 fieldCatalog._injectedMeta 的 key 对齐 */
  sourceId: string
  /** 用户可改的展示名（默认是文件名去后缀） */
  sourceName: string
  /** 原始 envelope（introspectJson 输入） */
  envelope: Record<string, unknown>
  /** 导入时间 epoch ms */
  importedAt: number
  /** 字段数（introspectJson 输出）—— 用于 UI 展示 */
  fieldCount: number
  /** 记录行数 —— 用于 UI 展示 */
  recordCount: number
}

function loadFromStorage(): ImportHistoryItem[] {
  if (typeof localStorage === 'undefined') return []
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return []
    const arr = JSON.parse(raw)
    if (!Array.isArray(arr)) return []
    // 防御性：只保留字段完整的项
    return arr
      .filter(
        (x): x is ImportHistoryItem =>
          x &&
          typeof x === 'object' &&
          typeof x.sourceId === 'string' &&
          typeof x.sourceName === 'string' &&
          typeof x.importedAt === 'number' &&
          x.envelope && typeof x.envelope === 'object',
      )
      .slice(0, MAX_ENTRIES)
  } catch {
    // localStorage 解析失败 / 损坏 → 当作空
    return []
  }
}

function saveToStorage(items: ImportHistoryItem[]): void {
  if (typeof localStorage === 'undefined') return
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(items))
  } catch (e) {
    // QuotaExceededError 等 — 不影响内存 state，用户继续操作即可
    console.warn('[importHistory] localStorage 写入失败:', e)
  }
}

export const useImportHistoryStore = defineStore('importHistory', () => {
  const items = ref<ImportHistoryItem[]>(loadFromStorage())

  /** 新增或更新：同 sourceId 视为同一条，更新 envelope + 时间（置顶） */
  function add(item: Omit<ImportHistoryItem, 'importedAt'> & { importedAt?: number }): void {
    const fullItem: ImportHistoryItem = {
      sourceId: item.sourceId,
      sourceName: item.sourceName,
      envelope: item.envelope,
      fieldCount: item.fieldCount,
      recordCount: item.recordCount,
      importedAt: item.importedAt ?? Date.now(),
    }
    // 去重 + 置顶
    const next = [fullItem, ...items.value.filter((x) => x.sourceId !== fullItem.sourceId)]
    // LRU 截断
    if (next.length > MAX_ENTRIES) next.length = MAX_ENTRIES
    items.value = next
    saveToStorage(items.value)
  }

  /** 删除单条；调用方需同时调 fieldCatalog.clearInjection(sourceId) */
  function remove(sourceId: string): void {
    items.value = items.value.filter((x) => x.sourceId !== sourceId)
    saveToStorage(items.value)
  }

  /** 重命名（用户点击 dropdown 的"编辑"按钮触发） */
  function rename(sourceId: string, newName: string): void {
    const trimmed = newName.trim()
    if (!trimmed) return
    items.value = items.value.map((x) =>
      x.sourceId === sourceId ? { ...x, sourceName: trimmed } : x,
    )
    saveToStorage(items.value)
  }

  /** 清空全部（调试用 + UI 批量管理入口） */
  function clearAll(): void {
    items.value = []
    saveToStorage(items.value)
  }

  /** 按 id 查找（用于 restore / 详情展示） */
  function getById(sourceId: string): ImportHistoryItem | undefined {
    return items.value.find((x) => x.sourceId === sourceId)
  }

  return {
    items,
    add,
    remove,
    rename,
    clearAll,
    getById,
  }
})

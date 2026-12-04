/**
 * 预览结果缓存：TTL + LRU。
 *
 * 键 = 模板快照 + 数据 + 输出参数 + renderer/spec 版本（见 previewCacheKey），
 * 仅缓存编码后的字节（已受 20MB/页上限约束）。
 */
export class TtlLruCache<T> {
  private readonly map = new Map<string, { value: T; expiresAt: number }>()

  constructor(
    private readonly maxEntries: number,
    private readonly ttlMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  get size(): number {
    return this.map.size
  }

  get(key: string): T | undefined {
    const hit = this.map.get(key)
    if (!hit) return undefined
    if (hit.expiresAt <= this.now()) {
      this.map.delete(key)
      return undefined
    }
    // LRU：命中后移到队尾
    this.map.delete(key)
    this.map.set(key, hit)
    return hit.value
  }

  set(key: string, value: T): void {
    if (this.maxEntries <= 0) return
    this.map.delete(key)
    this.map.set(key, { value, expiresAt: this.now() + this.ttlMs })
    while (this.map.size > this.maxEntries) {
      const oldest = this.map.keys().next().value
      if (oldest === undefined) break
      this.map.delete(oldest)
    }
  }

  clear(): void {
    this.map.clear()
  }
}

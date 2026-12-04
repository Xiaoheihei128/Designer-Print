/**
 * 真实模板语料回归（10 个生产模板）。
 *
 * - 发布期校验全部通过（能力矩阵内）
 * - 96dpi 渲染输出与 golden 基线逐字节一致（PNG 内容 hash）
 *
 * 语料位置：默认取仓库内 ReportDesigner.Api 的模板库，可用
 * OPENPRINT_TEMPLATE_INDEX 覆盖；文件不存在时整组跳过。
 *
 * 更新基线：UPDATE_GOLDEN=1 npx vitest run test/corpus.test.ts
 * （只在确认像素变化符合预期时执行，基线变更须在 docs/native-renderer-spec.md 记录）
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { renderTemplate, validateTemplate } from '../src/index'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const INDEX =
  process.env.OPENPRINT_TEMPLATE_INDEX ??
  path.resolve(
    HERE,
    '../../report-designer-service/ReportDesigner.Api/bin/Debug/net10.0/data/templates/_index.json',
  )
const GOLDEN = path.join(HERE, 'fixtures/corpus-golden.json')

interface Entry {
  key: string
  name: string
  template: unknown
}

function loadCorpus(): Entry[] {
  const raw = JSON.parse(fs.readFileSync(INDEX, 'utf8')) as Array<{ Name?: string; Content?: string }>
  return raw.map((e, i) => ({
    key: `${i + 1}. ${e.Name ?? 'template'}`,
    name: e.Name ?? 'template',
    template: typeof e.Content === 'string' ? JSON.parse(e.Content) : e.Content,
  }))
}

const sha256 = (b: Buffer) => crypto.createHash('sha256').update(b).digest('hex')

describe.skipIf(!fs.existsSync(INDEX))('真实模板语料', () => {
  const corpus = loadCorpus()

  it(`共 ${corpus.length} 个模板全部通过发布期校验`, () => {
    for (const entry of corpus) {
      const report = validateTemplate(entry.template)
      expect(report.issues, entry.name).toEqual([])
    }
  })

  it('96dpi 渲染输出与 golden 基线一致', async () => {
    const update = process.env.UPDATE_GOLDEN === '1'
    const current: Record<string, { sha256: string; bytes: number }> = {}
    for (const entry of corpus) {
      const result = await renderTemplate({ template: entry.template as never, data: {}, dpi: 96 })
      expect(result.pages.length, entry.name).toBeGreaterThanOrEqual(1)
      const page = result.pages[0]!
      current[entry.key] = { sha256: sha256(page.bytes), bytes: page.bytes.length }
    }

    if (update) {
      fs.mkdirSync(path.dirname(GOLDEN), { recursive: true })
      fs.writeFileSync(GOLDEN, `${JSON.stringify(current, null, 2)}\n`)
      return
    }

    expect(fs.existsSync(GOLDEN), `缺少 golden 基线：${GOLDEN}`).toBe(true)
    const golden = JSON.parse(fs.readFileSync(GOLDEN, 'utf8')) as Record<
      string,
      { sha256: string; bytes: number }
    >
    for (const entry of corpus) {
      expect(current[entry.key], `${entry.name} 像素输出偏离基线`).toEqual(golden[entry.key])
    }
  })
})

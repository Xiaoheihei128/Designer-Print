#!/usr/bin/env node
/**
 * 生成 Gate F 的布局基准用例（不进入 Gate A/C 的 34 例基线）。
 *
 *   empty.json                 空数据单页（来自 Gate A 的 01）
 *   rows-120-a4.json           120 行数据，A4 原始页面（会自然分页）
 *   rows-120-singlepage.json   120 行数据，页面高度改为 2000mm，强制单页（只用于隔离分页成本）
 *
 * 120 行 = 原 60 行 stress-01 数据重复一次，并给第二份的 InspectionResultName 加后缀，
 * 避免任何按文本去重的实现把行数吃掉。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const pocRoot = path.resolve(here, '..')
const srcDir = path.join(pocRoot, 'gate-a', 'out', 'cases')
const outDir = path.join(here, 'cases')

const clone = (x) => JSON.parse(JSON.stringify(x))

const empty = JSON.parse(fs.readFileSync(path.join(srcDir, '01-empty-01-_.json'), 'utf8'))
empty.name = 'bench-empty-01'
fs.mkdirSync(outDir, { recursive: true })
fs.writeFileSync(path.join(outDir, 'empty.json'), JSON.stringify(empty, null, 2) + '\n')

const stress = JSON.parse(fs.readFileSync(path.join(srcDir, '03-stress-01-_.json'), 'utf8'))
const baseRows = stress.data?.ReportItems
if (!Array.isArray(baseRows) || baseRows.length !== 60) {
  throw new Error(`expected 60 stress rows, got ${Array.isArray(baseRows) ? baseRows.length : typeof baseRows}`)
}

const rows120 = [
  ...baseRows.map(clone),
  ...baseRows.map((r, i) => ({ ...clone(r), InspectionResultName: `${r.InspectionResultName} (copy ${i + 1})` })),
]
if (rows120.length !== 120) throw new Error(`row expansion failed: ${rows120.length}`)

const a4 = clone(stress)
a4.name = 'bench-rows-120-a4'
a4.data.ReportItems = rows120
a4.options = { ...(a4.options ?? {}), maxPages: 50, rowSpanHeight: 'expand' }
fs.writeFileSync(path.join(outDir, 'rows-120-a4.json'), JSON.stringify(a4, null, 2) + '\n')

const single = clone(a4)
single.name = 'bench-rows-120-singlepage'
single.template.document.page.height = 2000
fs.writeFileSync(path.join(outDir, 'rows-120-singlepage.json'), JSON.stringify(single, null, 2) + '\n')

fs.writeFileSync(path.join(here, 'manifest.json'), JSON.stringify({
  generatedFrom: ['01-empty-01-_.json', '03-stress-01-_.json'],
  cases: [
    { file: 'empty.json', rows: 0, pageHeightMm: empty.template.document.page.height },
    { file: 'rows-120-a4.json', rows: 120, pageHeightMm: a4.template.document.page.height },
    { file: 'rows-120-singlepage.json', rows: 120, pageHeightMm: single.template.document.page.height },
  ],
  note: 'rows-120-singlepage 仅用于把 120 行布局成本与分页成本分开；A4 变体是真实形态。',
}, null, 2) + '\n')

console.log(`[gate-f-cases] wrote 3 cases -> ${outDir}`)

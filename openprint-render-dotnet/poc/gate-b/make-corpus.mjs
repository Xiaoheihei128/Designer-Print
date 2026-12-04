/**
 * Gate B 语料生成器。
 *
 * 组成（与规格 §3.3 同构，文本来源为当前仓库模板重建）：
 *   cell      285  真实单元格文本 + 工业类补充文本，字号 9pt / 行高 1.35，
 *                  宽度档位 6/10/20/40mm（每 8 条一个 6mm，窄列占比 ≈ 12.6%）
 *   control    74  文本控件文本，12pt / 行高 1.16
 *   synthetic 832  合成文本：CJK / ASCII / URL / 数字 / 混排 / 标点禁则 /
 *                  显式换行 / 空白与零宽字符，字号 7–14pt，normal/bold，
 *                  sans/serif，宽度 8/12/20/40/80mm
 *
 * 所有用例确定性生成；两侧读同一份 corpus.json。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const indexPath = path.resolve(
  here,
  '../../../report-designer-service/ReportDesigner.Api/bin/Debug/net10.0/data/templates/_index.json',
)
const outFile = path.join(here, 'out/corpus.json')

/* ------------------------------ 模板文本采集 ------------------------------ */

function walk(node, visit) {
  if (!node || typeof node !== 'object') return
  if (Array.isArray(node)) {
    for (const v of node) walk(v, visit)
    return
  }
  visit(node)
  for (const key of Object.keys(node)) walk(node[key], visit)
}

const FIELD_SAMPLES = new Map([
  ['InspectionResultName', '外观检验'],
  ['AnalysisItem', '尺寸与外观'],
  ['TestStandard', 'GB/T 1804-m'],
  ['Item', '外观检查'],
  ['Method', '目测/卡尺'],
  ['Result', '合格'],
  ['Specification', 'Φ20±0.05mm'],
  ['Conclusion', '合格'],
  ['FinalVal', '12.35'],
  ['Price', '128.50'],
  ['itemName', '原料名称'],
  ['Photo', '现场照片'],
  ['Name', '名称'],
  ['Code', 'CODE-0001'],
  ['ReportNo', 'RPT-2026-0001'],
  ['Approver', '张工'],
  ['BatchNo', 'B2026001'],
  ['Quantity', '1000'],
  ['Inspector', '李工'],
  ['SupplierName', '苏州示例精密制造有限公司'],
  ['ReportDate', '2026-11-26'],
])

function sampleForPath(p) {
  const leaf = p.split('.').pop() ?? p
  return FIELD_SAMPLES.get(leaf.replace(/\[\]$/g, '')) ?? '检验项目'
}

function familyFromDeclaration(declared) {
  if (!declared) return 'sans'
  const tokens = String(declared)
    .split(',')
    .map((t) => t.trim().replace(/^["']|["']$/g, '').toLowerCase())
    .filter(Boolean)
  for (const t of tokens) {
    if (t === 'serif') return 'serif'
    if (/^(simsun|宋体|song|source han serif|思源宋体|noto serif)/.test(t)) return 'serif'
  }
  return 'sans'
}

const POOL_SUFFIX = [
  '外观检查无划痕、无变形、无锈蚀',
  '尺寸公差符合GB/T 1804-m级要求，配合面无毛刺',
  '硬度 HRC 52~56，渗层深度 0.8mm',
  '材质证明文件齐全，炉批号可追溯',
  '包装完好，标识清晰，数量核对无误',
  '表面粗糙度 Ra1.6，倒角 C0.5',
  '同轴度 Φ0.02，圆跳动 0.03',
  '抗拉强度 ≥ 520MPa，延伸率 ≥ 12%',
  '抽样比例 5%，AQL 1.0，判定合格',
  '经检验，本批产品符合图纸及技术要求',
]

function collectReal() {
  const raw = JSON.parse(fs.readFileSync(indexPath, 'utf8'))
  const cellTexts = new Map() // text -> {family, weight}
  const ctrlTexts = new Map()

  for (const entry of raw) {
    const tpl = typeof entry.Content === 'string' ? JSON.parse(entry.Content) : entry.Content
    walk(tpl, (o) => {
      if (o.type === 'table' && Array.isArray(o.cells)) {
        for (const row of o.cells) {
          for (const cell of row) {
            if (!cell || typeof cell !== 'object') continue
            const style = cell.style ?? {}
            const family = familyFromDeclaration(style.fontFamily)
            const weight = style.fontWeight === 'bold' ? 'bold' : 'normal'
            if (typeof cell.text === 'string' && cell.text.trim()) {
              cellTexts.set(cell.text, { family, weight })
            }
            if (Array.isArray(cell.segments)) {
              for (const seg of cell.segments) {
                if (!seg) continue
                if (seg.kind === 'text' && typeof seg.value === 'string' && seg.value.trim()) {
                  cellTexts.set(seg.value, { family, weight })
                } else if (seg.kind === 'field' && typeof seg.path === 'string') {
                  cellTexts.set(sampleForPath(seg.path), { family, weight })
                }
              }
            }
          }
        }
      }
      if (o.type === 'text') {
        const style = o.style ?? {}
        const family = familyFromDeclaration(style.fontFamily)
        const weight = style.fontWeight === 'bold' ? 'bold' : 'normal'
        if (typeof o.value === 'string' && o.value.trim()) ctrlTexts.set(o.value, { family, weight })
        if (Array.isArray(o.segments)) {
          for (const seg of o.segments) {
            if (!seg) continue
            if (seg.kind === 'text' && typeof seg.value === 'string' && seg.value.trim()) {
              ctrlTexts.set(seg.value, { family, weight })
            } else if (seg.kind === 'field' && typeof seg.path === 'string') {
              ctrlTexts.set(sampleForPath(seg.path), { family, weight })
            }
          }
        }
      }
    })
  }
  return { cellTexts: [...cellTexts.entries()], ctrlTexts: [...ctrlTexts.entries()] }
}

/* ------------------------------ 补充文本 ------------------------------ */

function pad2(n) {
  return String(n).padStart(2, '0')
}

function topUpCell(pool, target) {
  const out = [...pool]
  let i = 0
  while (out.length < target) {
    const suffix = POOL_SUFFIX[i % POOL_SUFFIX.length]
    const variants = [
      `${suffix}（批次 ${pad2((i % 60) + 1)}）`,
      `第${i + 1}项：${suffix}`,
      `${suffix}；备注：复核无误`,
      `B${2026}${pad2((i % 12) + 1)}${pad2((i % 28) + 1)}-${i + 1} ${suffix}`,
    ]
    out.push([variants[i % variants.length], { family: i % 5 === 0 ? 'serif' : 'sans', weight: i % 7 === 0 ? 'bold' : 'normal' }])
    i++
  }
  return out.slice(0, target)
}

function topUpControl(pool, target) {
  const out = [...pool]
  const titles = ['检验报告', '物料标识卡', '销售出库单', '成品检验记录', '半成品流转卡', '原料入库检验']
  let i = 0
  while (out.length < target) {
    const t = titles[i % titles.length]
    out.push([`${t} No.${2026000 + i + 1}`, { family: i % 6 === 0 ? 'serif' : 'sans', weight: i % 4 === 0 ? 'bold' : 'normal' }])
    i++
  }
  return out.slice(0, target)
}

/* ------------------------------ 合成文本 ------------------------------ */

const CJK_SENTENCES = [
  '外观检查无划痕',
  '尺寸公差符合图纸要求',
  '经检验本批产品判定为合格',
  '材质证明文件齐全并可追溯',
  '包装完好标识清晰数量无误',
  '表面粗糙度符合技术要求',
  '装配后运转平稳无异常噪声',
  '抽样检验结果满足验收标准',
]

function syntheticText(kind, i) {
  const base = CJK_SENTENCES[i % CJK_SENTENCES.length]
  switch (kind) {
    case 0:
      return base.repeat(1 + (i % 4))
    case 1:
      return ['Inspection passed with no visible defects', 'Dimensional tolerance meets GB/T 1804-m', 'Batch quantity verified against packing list', 'Surface roughness Ra 1.6 within specification'][i % 4]
    case 2:
      return [
        'https://openprint.dev/api/v1/templates/9f2c1b8e-4a7d-4c31-9a55-3f9e2d7c1b40/render?dpi=192&format=png',
        'file:///C:/Users/Public/Documents/batch-2026-11-26-inspection-record.pdf',
        'internal-mes://print/render?id=8f31c0de-77aa-4b21-9c3e-2b6f5a1d9e77&page=2',
      ][i % 3]
    case 3:
      return [
        '1234567890',
        '1,234,567.89',
        '2026-11-26 13:45:00',
        '-0.000123',
        '100000000000000000000',
      ][i % 5]
    case 4:
      return [
        '批次 B20261126 外观 100% 合格',
        'Φ20±0.05mm / Ra1.6 / HRC52~56',
        '原料A-01 入库 1,200kg 检验员：张工',
        '型号 XQ-2026-A 序列号 00012345',
      ][i % 4]
    case 5:
      return [
        '（备注：外观检查合格）',
        '结论：合格；下一工序【装配】。',
        '注意：温度≤80℃，压力≥0.4MPa！',
        '尺寸（mm）：20±0.05、30±0.1、50±0.2。',
      ][i % 4]
    case 6:
      return [
        '第一行：外观检查\n第二行：尺寸复核\n第三行：判定合格',
        '项目A\t数值1\t合格\n项目B\t数值2\t不合格',
        '长文本自动换行测试\n\n空行之后继续',
      ][i % 3]
    default:
      return [
        '',
        '   ',
        '零宽空格\u200B前后',
        '全角空格\u3000分隔',
        '表情符号🙂与中文混排',
        'a-b-c-d-e-f-g-h-i-j-k-l-m-n-o-p',
        'https://example.com/a/very/long/path/that/should/wrap/by/characters/1234567890',
      ][i % 7]
  }
}

/* -------------------------------- 组装 -------------------------------- */

const { cellTexts, ctrlTexts } = collectReal()
const cells = topUpCell(cellTexts, 285)
const controls = topUpControl(ctrlTexts, 74)

const cases = []
let seq = 0

function add(subset, text, opts) {
  const id = `${subset}-${String(++seq).padStart(4, '0')}`
  cases.push({
    id,
    subset,
    text,
    fontPt: opts.fontPt,
    weight: opts.weight,
    family: opts.family,
    widthMm: opts.widthMm,
    wrap: opts.wrap !== false,
    lineHeight: opts.lineHeight,
    letterSpacing: opts.letterSpacing ?? 0,
  })
}

for (let i = 0; i < cells.length; i++) {
  const [text, style] = cells[i]
  const widthMm = i % 8 === 5 ? 6 : [10, 20, 40][i % 3]
  add('cell', text, {
    fontPt: 9,
    weight: style.weight,
    family: style.family,
    widthMm,
    wrap: true,
    lineHeight: 1.35,
  })
}

for (let i = 0; i < controls.length; i++) {
  const [text, style] = controls[i]
  add('control', text, {
    fontPt: 12,
    weight: style.weight,
    family: style.family,
    widthMm: [30, 40, 60, 80][i % 4],
    wrap: true,
    lineHeight: 1.16,
  })
}

for (let i = 0; i < 832; i++) {
  const kind = i % 8
  const text = syntheticText(kind, i)
  add('synthetic', text, {
    fontPt: [7, 9, 10.5, 12, 14][i % 5],
    weight: i % 3 === 0 ? 'bold' : 'normal',
    family: i % 4 === 0 ? 'serif' : 'sans',
    widthMm: [8, 12, 20, 40, 80][i % 5],
    wrap: i % 17 !== 0,
    lineHeight: [1.16, 1.3, 1.35, 1.5][i % 4],
    letterSpacing: i % 11 === 0 ? 0.5 : 0,
  })
}

fs.mkdirSync(path.dirname(outFile), { recursive: true })
fs.writeFileSync(outFile, `${JSON.stringify(cases)}\n`, 'utf8')

const counts = cases.reduce((acc, c) => {
  acc[c.subset] = (acc[c.subset] ?? 0) + 1
  return acc
}, {})
console.log(`[corpus] wrote ${cases.length} cases -> ${outFile}`)
console.log('[corpus]', JSON.stringify(counts), `(cell real=${cellTexts.length}, control real=${ctrlTexts.length})`)

/**
 * Gate B 对照：Node（Pango + Noto，WSL）vs C#（SkiaSharp + Noto）。
 *
 * 阈值（计划 §2.3，PoC 后冻结）：
 *   - 真实单元格（subset=cell，宽 ≥10mm）：行数完全一致 ≥99.5%，行数差 ≤1 = 100%，高度 MAE ≤0.15mm
 *   - 全语料：行数差 ≤1 = 100%，高度 MAE ≤0.25mm
 *   - 宽度（rawWidthPx）：p99 相对误差 ≤0.5%，最大 ≤2%
 *
 * 所有差异样例逐条输出，禁止只报平均值。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))

function argValue(flag, fallback) {
  const i = process.argv.indexOf(flag)
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : fallback
}

const corpusPath = path.resolve(argValue('--corpus', path.join(here, 'out/corpus.json')))
const nodePath = path.resolve(argValue('--node', path.join(here, 'out/node-results.json')))
const csharpPath = path.resolve(argValue('--csharp', path.join(here, 'out/csharp-results.json')))
const outPath = path.resolve(argValue('--out', path.join(here, 'out/gate-b-compare.json')))

const TOL = {
  cellMinWidthMm: 10,
  cellLineEqMin: 0.995,
  cellMaeMaxMm: 0.15,
  allWithinOne: 1.0,
  allMaeMaxMm: 0.25,
  widthP99RelMax: 0.005,
  widthMaxRelMax: 0.02,
}

const corpus = JSON.parse(fs.readFileSync(corpusPath, 'utf8'))
const byId = new Map(corpus.map((c) => [c.id, c]))
const node = JSON.parse(fs.readFileSync(nodePath, 'utf8'))
const cs = JSON.parse(fs.readFileSync(csharpPath, 'utf8'))
const csById = new Map(cs.results.map((r) => [r.id, r]))

if (node.results.length !== cs.results.length) {
  console.error(`[compare] case count differs: node=${node.results.length} csharp=${cs.results.length}`)
  process.exit(2)
}
if (!node.fontCheck?.checked) {
  console.error('[compare] node side font check failed; refusing to compare fallback metrics')
  process.exit(2)
}
if (!cs.fontCheck?.checked) {
  console.error('[compare] csharp side font check failed; refusing to compare fallback metrics')
  process.exit(2)
}

const rows = []
const missing = []
for (const n of node.results) {
  const c = csById.get(n.id)
  const src = byId.get(n.id)
  if (!c || !src) {
    missing.push(n.id)
    continue
  }
  const dLines = c.lines - n.lines
  const dHeightMm = c.heightMm - n.heightMm
  let relWidth = null
  if (n.rawWidthPx !== null && c.rawWidthPx !== null) {
    const denom = Math.max(Math.abs(n.rawWidthPx), 1e-9)
    relWidth = Math.abs(c.rawWidthPx - n.rawWidthPx) / denom
  }
  // 行宽也会影响绘制溢出判断；只统计行数一致时的逐行宽度（超出部分无意义）
  let lineWidthRelMax = null
  if (n.lines === c.lines && Array.isArray(n.lineWidthsPx) && Array.isArray(c.lineWidthsPx)) {
    let maxRel = 0
    for (let i = 0; i < n.lineWidthsPx.length; i++) {
      const a = n.lineWidthsPx[i]
      const b = c.lineWidthsPx[i]
      const denom = Math.max(Math.abs(a), 1e-9)
      if (a > 0 || b > 0) maxRel = Math.max(maxRel, Math.abs(b - a) / denom)
    }
    lineWidthRelMax = maxRel
  }
  rows.push({
    id: n.id,
    subset: src.subset,
    widthMm: src.widthMm,
    wrap: src.wrap !== false,
    text: src.text,
    nodeLines: n.lines,
    csLines: c.lines,
    dLines,
    nodeHeightMm: n.heightMm,
    csHeightMm: c.heightMm,
    dHeightMm,
    nodeRawWidthPx: n.rawWidthPx,
    csRawWidthPx: c.rawWidthPx,
    relWidth,
    lineWidthRelMax,
    substituted: n.substituted || c.substituted,
    // 覆盖审计由 C# 侧（同一套冻结字体）计算：primary=选定字体本身，covered=回退链内。
    primaryCovered: c.primaryCovered,
    covered: c.covered,
    uncovered: c.uncovered ?? [],
  })
}

if (missing.length) {
  console.error(`[compare] missing case ids: ${missing.slice(0, 10).join(', ')}${missing.length > 10 ? '...' : ''}`)
  process.exit(2)
}

const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0)
const pct = (xs, p) => {
  if (!xs.length) return 0
  const sorted = [...xs].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))]
}
const fmt = (x, digits = 4) => (x === null || x === undefined ? 'n/a' : x.toFixed(digits))
const pctStr = (x) => `${(x * 100).toFixed(3)}%`

function summarize(list) {
  const withWidth = list.filter((r) => r.relWidth !== null)
  const widths = withWidth.map((r) => r.relWidth)
  const heights = list.map((r) => Math.abs(r.dHeightMm))
  return {
    cases: list.length,
    lineEq: list.length ? list.filter((r) => r.dLines === 0).length / list.length : 1,
    lineMismatch: list.filter((r) => r.dLines !== 0).length,
    withinOne: list.length ? list.filter((r) => Math.abs(r.dLines) <= 1).length / list.length : 1,
    heightMaeMm: mean(heights),
    heightMaxMm: Math.max(0, ...heights),
    widthSamples: widths.length,
    widthP99Rel: pct(widths, 0.99),
    widthMaxRel: Math.max(0, ...widths),
    lineWidthP99Rel: pct(
      list.filter((r) => r.lineWidthRelMax !== null).map((r) => r.lineWidthRelMax),
      0.99,
    ),
  }
}

// 覆盖审计：冻结字体集合之外的字符，生产必须在模板校验阶段拒绝（fail closed），
// 不参与度量阈值——Pango 的最后一层回退（hex box）是内建行为，fontconfig 无法关闭，
// 拿系统字体兜底会掩盖真实的缺字问题。
const inCoverage = rows.filter((r) => r.covered)
const outOfCoverage = rows.filter((r) => !r.covered)
const cellInCoverage = inCoverage.filter((r) => r.subset === 'cell' && r.widthMm >= TOL.cellMinWidthMm)
const summary = {
  all: summarize(rows),
  inCoverage: summarize(inCoverage),
  outOfCoverage: summarize(outOfCoverage),
  cellReal: summarize(cellInCoverage),
  cell: summarize(inCoverage.filter((r) => r.subset === 'cell')),
  control: summarize(inCoverage.filter((r) => r.subset === 'control')),
  synthetic: summarize(inCoverage.filter((r) => r.subset === 'synthetic')),
}

const failures = []
if (summary.cellReal.lineEq < TOL.cellLineEqMin) failures.push(`cellReal lineEq ${pctStr(summary.cellReal.lineEq)} < 99.5%`)
if (summary.cellReal.withinOne < TOL.allWithinOne) failures.push(`cellReal withinOne ${pctStr(summary.cellReal.withinOne)} < 100%`)
if (summary.cellReal.heightMaeMm > TOL.cellMaeMaxMm) failures.push(`cellReal heightMae ${fmt(summary.cellReal.heightMaeMm)} > 0.15mm`)
if (summary.inCoverage.withinOne < TOL.allWithinOne) failures.push(`inCoverage withinOne ${pctStr(summary.inCoverage.withinOne)} < 100%`)
if (summary.inCoverage.heightMaeMm > TOL.allMaeMaxMm) failures.push(`inCoverage heightMae ${fmt(summary.inCoverage.heightMaeMm)} > 0.25mm`)
if (summary.inCoverage.widthP99Rel > TOL.widthP99RelMax) failures.push(`inCoverage width p99 ${pctStr(summary.inCoverage.widthP99Rel)} > 0.5%`)
if (summary.inCoverage.widthMaxRel > TOL.widthMaxRelMax) failures.push(`inCoverage width max ${pctStr(summary.inCoverage.widthMaxRel)} > 2%`)

const lineMismatches = rows
  .filter((r) => r.dLines !== 0)
  .sort((a, b) => Math.abs(b.dLines) - Math.abs(a.dLines) || Math.abs(b.dHeightMm) - Math.abs(a.dHeightMm))
  .map((r) => ({
    id: r.id,
    subset: r.subset,
    widthMm: r.widthMm,
    wrap: r.wrap,
    dLines: r.dLines,
    nodeLines: r.nodeLines,
    csLines: r.csLines,
    dHeightMm: Number(r.dHeightMm.toFixed(4)),
    text: r.text.length > 60 ? `${r.text.slice(0, 60)}…` : r.text,
    substituted: r.substituted,
    covered: r.covered,
    uncovered: r.uncovered,
  }))

const widthOutliers = inCoverage
  .filter((r) => r.relWidth !== null && r.relWidth > TOL.widthP99RelMax)
  .sort((a, b) => b.relWidth - a.relWidth)
  .slice(0, 40)
  .map((r) => ({
    id: r.id,
    subset: r.subset,
    rel: Number(r.relWidth.toFixed(5)),
    node: Number(r.nodeRawWidthPx.toFixed(3)),
    cs: Number(r.csRawWidthPx.toFixed(3)),
    text: r.text.length > 60 ? `${r.text.slice(0, 60)}…` : r.text,
  }))

const outOfCoverageCases = outOfCoverage.map((r) => ({
  id: r.id,
  subset: r.subset,
  uncovered: r.uncovered,
  text: r.text.length > 60 ? `${r.text.slice(0, 60)}…` : r.text,
  nodeRawWidthPx: r.nodeRawWidthPx,
  csRawWidthPx: r.csRawWidthPx,
  relWidth: r.relWidth === null ? null : Number(r.relWidth.toFixed(5)),
  dLines: r.dLines,
}))
const outOfCoverageChars = [...new Set(outOfCoverage.flatMap((r) => r.uncovered))].sort()
const fallbackOnlyCases = rows.filter((r) => r.covered && !r.primaryCovered).map((r) => r.id)

const report = {
  generatedAt: new Date().toISOString(),
  inputs: {
    corpus: corpusPath,
    node: { label: node.label, platform: node.platform, canvasVersion: node.canvasVersion, fonts: node.fonts, missingFonts: node.missingFonts },
    csharp: { label: cs.label, platform: cs.platform, runtime: cs.runtime, fonts: cs.fonts, missingFonts: cs.missingFonts },
  },
  thresholds: TOL,
  summary,
  coverage: {
    cases: rows.length,
    inCoverage: inCoverage.length,
    outOfCoverage: outOfCoverage.length,
    outOfCoverageChars,
    outOfCoveragePolicy: '拒绝：生产渲染器必须在模板校验阶段对未覆盖字符 fail closed；系统字体回退不进入基线。',
    fallbackOnlyCases,
  },
  pass: failures.length === 0,
  failures,
  lineMismatches,
  widthOutliers,
  outOfCoverageCases,
  rows,
}

fs.mkdirSync(path.dirname(outPath), { recursive: true })
fs.writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8')

console.log('[gate-b] subset summary (node Pango/Noto vs csharp SkiaSharp+HarfBuzz/Noto)')
for (const [name, s] of Object.entries(summary)) {
  console.log(
    `  ${name.padEnd(12)} n=${String(s.cases).padStart(4)} lineEq=${pctStr(s.lineEq).padStart(8)} ` +
      `within1=${pctStr(s.withinOne).padStart(8)} hMAE=${fmt(s.heightMaeMm).padStart(7)}mm ` +
      `hMax=${fmt(s.heightMaxMm).padStart(7)}mm widthP99=${pctStr(s.widthP99Rel).padStart(8)} widthMax=${pctStr(s.widthMaxRel).padStart(8)}`,
  )
}
console.log(
  `[gate-b] coverage: ${report.coverage.inCoverage}/${report.coverage.cases} in coverage, ` +
    `${report.coverage.outOfCoverage} out of coverage ${JSON.stringify(report.coverage.outOfCoverageChars)}`,
)
if (report.coverage.fallbackOnlyCases.length) {
  console.log(`[gate-b] WARN covered only via fallback chain: ${report.coverage.fallbackOnlyCases.join(', ')}`)
}
console.log(`[gate-b] line mismatches: ${lineMismatches.length} (in coverage: ${lineMismatches.filter((m) => m.covered).length})`)
for (const m of lineMismatches.slice(0, 14)) {
  console.log(
    `  ${m.id} ${m.subset} w=${m.widthMm}mm lines ${m.nodeLines}->${m.csLines} (${m.dLines > 0 ? '+' : ''}${m.dLines}) ` +
      `dH=${m.dHeightMm}mm covered=${m.covered} ${JSON.stringify(m.text)}`,
  )
}
console.log(
  `[gate-b] width outliers >0.5% (in coverage): ${report.widthOutliers.length} shown / ` +
    `${inCoverage.filter((r) => r.relWidth !== null && r.relWidth > 0.005).length} total`,
)
console.log(`[gate-b] out-of-coverage cases (excluded from thresholds): ${outOfCoverage.length}`)
console.log(`[gate-b] report -> ${outPath}`)
console.log(`[gate-b] PASS=${report.pass}${failures.length ? ` failures: ${failures.join('; ')}` : ''}`)

process.exit(report.pass ? 0 : 1)

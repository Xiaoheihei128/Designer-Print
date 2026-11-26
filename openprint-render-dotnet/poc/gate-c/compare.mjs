/**
 * Gate C 对照：同一 bundle、同一批用例、同一套开源字体，
 * Node（Pango）vs C# Jint+SkiaSharp+HarfBuzz 的完整 LayoutResult。
 *
 * 阈值（计划 §2.4）：
 *   - 页数：逐用例完全一致（10 个模板 empty/sample/stress + 3 个合成）
 *   - 表格行高：MAE ≤0.25mm，最大偏差 ≤1mm
 *   - 控件/节点几何（left/top/width/height）：≤0.05mm
 *   - 列宽：≤1e-6mm（同一模板输入，应完全一致）
 *   - rowSpan / colSpan / consumed / 行 cell 文本 / 表格切片与总数据行：0 差异
 *
 * 两侧字体 profile（文件名 + SHA-256）必须完全相同，否则拒绝比较。
 * 所有差异逐条输出（有上限），不做“平均好看”放行。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))

function argValue(flag, fallback) {
  const i = process.argv.indexOf(flag)
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : fallback
}

const nodeDir = path.resolve(argValue('--node', path.join(here, 'out/node-cases')))
const csDir = path.resolve(argValue('--csharp', path.join(here, 'out/csharp-cases')))
const outPath = path.resolve(argValue('--out', path.join(here, 'out/gate-c-compare.json')))
const oldDir = path.resolve(argValue('--old', path.join(here, 'out/old-cases')))

const TOL = {
  mm: 1e-9,
  rowHeightMaeMaxMm: 0.25,
  rowHeightMaxMm: 1.0,
  controlGeomMaxMm: 0.05,
  columnWidthMaxMm: 1e-6,
}

function readMeta(dir) {
  const p = path.join(dir, '_meta.json')
  if (!fs.existsSync(p)) throw new Error(`missing meta: ${p}`)
  return JSON.parse(fs.readFileSync(p, 'utf8'))
}

const nodeMeta = readMeta(nodeDir)
const csMeta = readMeta(csDir)

function fontProfile(meta) {
  return (meta.fonts ?? [])
    .map((f) => `${f.file}:${f.sha256}`)
    .sort()
    .join('\n')
}
if (!nodeMeta.fontCheck?.checked) throw new Error('node fontCheck not checked')
if (!csMeta.fontCheck?.checked) throw new Error('csharp fontCheck not checked')
if (fontProfile(nodeMeta) !== fontProfile(csMeta)) {
  throw new Error('font profiles differ between sides; refusing to compare')
}

function listCases(dir) {
  const files = fs.readdirSync(dir).filter((f) => /^\d\d\.json$/.test(f)).sort()
  return files.map((f) => ({ file: f, data: JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')) }))
}

const nodeCases = listCases(nodeDir)
const csCases = listCases(csDir)
if (nodeCases.length !== csCases.length) {
  throw new Error(`case count differs: node=${nodeCases.length} csharp=${csCases.length}`)
}

const stats = {
  rowHeightSamples: [],
  geometrySamples: [],
  columnWidthSamples: [],
}
const failures = []
const structural = []
const warningsMismatch = []
const contentMismatch = []
const pageCountMismatch = []
let comparedPages = 0
let comparedNodes = 0
let comparedRows = 0
let comparedCells = 0

const pushUnique = (list, item, cap = 200) => {
  if (list.length < cap) list.push(item)
}
const isNum = (v) => typeof v === 'number' && Number.isFinite(v)
const close = (a, b, tol = TOL.mm) => Math.abs(a - b) <= tol

function compareNumber(caseName, where, a, b, bucket = 'geometry') {
  if (!isNum(a) || !isNum(b)) {
    pushUnique(structural, { case: caseName, where, reason: 'not a finite number', node: a, csharp: b })
    return
  }
  const d = Math.abs(a - b)
  if (d <= TOL.mm) return
  if (bucket === 'row') stats.rowHeightSamples.push(d)
  else if (bucket === 'column') stats.columnWidthSamples.push(d)
  else stats.geometrySamples.push(d)
}

function compareRow(caseName, where, a, b) {
  comparedRows++
  compareNumber(caseName, `${where}/height`, a.height, b.height, 'row')
  if (a.contentHeight !== undefined || b.contentHeight !== undefined) {
    compareNumber(caseName, `${where}/contentHeight`, a.contentHeight ?? a.height, b.contentHeight ?? b.height, 'row')
  }
  if (a.kind !== b.kind) {
    pushUnique(structural, { case: caseName, where, reason: `row kind ${a.kind} != ${b.kind}` })
  }
  const ca = a.cells ?? []
  const cb = b.cells ?? []
  if (ca.length !== cb.length) {
    pushUnique(structural, { case: caseName, where, reason: `cell count ${ca.length} != ${cb.length}` })
    return
  }
  for (let i = 0; i < ca.length; i++) {
    comparedCells++
    const x = ca[i]
    const y = cb[i]
    const w = `${where}/cells/${i}`
    if (x.text !== y.text) {
      pushUnique(contentMismatch, { case: caseName, where: w, field: 'text', node: x.text, csharp: y.text })
    }
    if ((x.colSpan ?? 1) !== (y.colSpan ?? 1)) {
      pushUnique(structural, { case: caseName, where: w, reason: `colSpan ${x.colSpan} != ${y.colSpan}` })
    }
    if ((x.rowSpan ?? 1) !== (y.rowSpan ?? 1)) {
      pushUnique(structural, { case: caseName, where: w, reason: `rowSpan ${x.rowSpan} != ${y.rowSpan}` })
    }
    if (Boolean(x.consumed) !== Boolean(y.consumed)) {
      pushUnique(structural, { case: caseName, where: w, reason: `consumed ${x.consumed} != ${y.consumed}` })
    }
    if ((x.parts?.length ?? 0) !== (y.parts?.length ?? 0)) {
      pushUnique(structural, { case: caseName, where: w, reason: `parts ${x.parts?.length ?? 0} != ${y.parts?.length ?? 0}` })
    }
  }
}

function compareTable(caseName, where, a, b) {
  const wa = a.columnWidths ?? []
  const wb = b.columnWidths ?? []
  if (wa.length !== wb.length) {
    pushUnique(structural, { case: caseName, where, reason: `columnCount ${wa.length} != ${wb.length}` })
  } else {
    for (let i = 0; i < wa.length; i++) {
      compareNumber(caseName, `${where}/columnWidths/${i}`, wa[i], wb[i], 'column')
    }
  }
  const groups = ['headerRows', 'rows', 'footerRows']
  for (const g of groups) {
    const ra = a[g] ?? []
    const rb = b[g] ?? []
    if (ra.length !== rb.length) {
      pushUnique(structural, { case: caseName, where: `${where}/${g}`, reason: `row count ${ra.length} != ${rb.length}` })
      continue
    }
    for (let i = 0; i < ra.length; i++) compareRow(caseName, `${where}/${g}/${i}`, ra[i], rb[i])
  }
  if (Boolean(a.isLastSlice) !== Boolean(b.isLastSlice)) {
    pushUnique(structural, { case: caseName, where, reason: `isLastSlice ${a.isLastSlice} != ${b.isLastSlice}` })
  }
}

function compareControlContent(caseName, where, a, b) {
  if (a.kind !== b.kind) {
    pushUnique(contentMismatch, { case: caseName, where, field: 'content.kind', node: a.kind, csharp: b.kind })
    return
  }
  if (a.kind === 'text' || a.kind === 'html' || a.kind === 'image' || a.kind === 'svg') {
    const va = a.text ?? a.html ?? a.src ?? a.svg
    const vb = b.text ?? b.html ?? b.src ?? b.svg
    if (va !== vb) {
      pushUnique(contentMismatch, {
        case: caseName,
        where,
        field: `content.${a.kind}`,
        node: typeof va === 'string' ? va.slice(0, 120) : va,
        csharp: typeof vb === 'string' ? vb.slice(0, 120) : vb,
      })
    }
  } else if (a.kind === 'placeholder' && a.label !== b.label) {
    pushUnique(contentMismatch, { case: caseName, where, field: 'content.label', node: a.label, csharp: b.label })
  }
}

function compareNode(caseName, where, a, b) {
  comparedNodes++
  if (a.kind !== b.kind) {
    pushUnique(structural, { case: caseName, where, reason: `node kind ${a.kind} != ${b.kind}` })
    return
  }
  if (a.id !== b.id) {
    pushUnique(structural, { case: caseName, where, reason: `node id ${a.id} != ${b.id}` })
  }
  compareNumber(caseName, `${where}/left`, a.left, b.left)
  compareNumber(caseName, `${where}/top`, a.top, b.top)
  compareNumber(caseName, `${where}/width`, a.width, b.width)
  compareNumber(caseName, `${where}/height`, a.height, b.height)
  if (a.kind === 'control') {
    compareControlContent(caseName, where, a.content ?? {}, b.content ?? {})
  } else {
    compareTable(caseName, where, a, b)
  }
}

function comparePages(caseName, aPages, bPages) {
  if (aPages.length !== bPages.length) {
    pushUnique(pageCountMismatch, { case: caseName, node: aPages.length, csharp: bPages.length })
  }
  const n = Math.min(aPages.length, bPages.length)
  for (let p = 0; p < n; p++) {
    comparedPages++
    const pa = aPages[p]
    const pb = bPages[p]
    const where = `pages/${p}`
    for (const sec of ['header', 'body', 'footer']) {
      const la = pa[sec] ?? []
      const lb = pb[sec] ?? []
      if (la.length !== lb.length) {
        pushUnique(structural, { case: caseName, where: `${where}/${sec}`, reason: `node count ${la.length} != ${lb.length}` })
        continue
      }
      for (let i = 0; i < la.length; i++) compareNode(caseName, `${where}/${sec}/${i}`, la[i], lb[i])
    }
    const ga = pa.gridLines ?? []
    const gb = pb.gridLines ?? []
    if (ga.length !== gb.length) {
      pushUnique(structural, { case: caseName, where: `${where}/gridLines`, reason: `count ${ga.length} != ${gb.length}` })
    } else {
      for (let i = 0; i < ga.length; i++) {
        compareNumber(caseName, `${where}/gridLines/${i}/left`, ga[i].left, gb[i].left)
        compareNumber(caseName, `${where}/gridLines/${i}/top`, ga[i].top, gb[i].top)
        compareNumber(caseName, `${where}/gridLines/${i}/width`, ga[i].width, gb[i].width)
        compareNumber(caseName, `${where}/gridLines/${i}/height`, ga[i].height, gb[i].height)
        if (Boolean(ga[i].solid) !== Boolean(gb[i].solid)) {
          pushUnique(structural, { case: caseName, where: `${where}/gridLines/${i}`, reason: 'solid differs' })
        }
      }
    }
  }
}

function compareTopLevelNumbers(caseName, a, b) {
  for (const key of Object.keys(a.metrics ?? {})) {
    const va = a.metrics[key]
    const vb = b.metrics?.[key]
    if (typeof va === 'number' && typeof vb === 'number') {
      compareNumber(caseName, `metrics/${key}`, va, vb)
    }
  }
  const pa = a.page ?? {}
  const pb = b.page ?? {}
  for (const key of new Set([...Object.keys(pa), ...Object.keys(pb)])) {
    const va = pa[key]
    const vb = pb[key]
    if (typeof va === 'number' && typeof vb === 'number') compareNumber(caseName, `page/${key}`, va, vb)
    else if (typeof va === 'string' || typeof vb === 'string') {
      if (va !== vb) pushUnique(contentMismatch, { case: caseName, where: `page/${key}`, field: 'value', node: va, csharp: vb })
    }
  }
  if ((a.layoutSpecVersion ?? '') !== (b.layoutSpecVersion ?? '')) {
    pushUnique(contentMismatch, { case: caseName, where: 'layoutSpecVersion', field: 'value', node: a.layoutSpecVersion, csharp: b.layoutSpecVersion })
  }
  const wa = (a.warnings ?? []).map((w) => w.code).sort()
  const wb = (b.warnings ?? []).map((w) => w.code).sort()
  if (JSON.stringify(wa) !== JSON.stringify(wb)) {
    pushUnique(warningsMismatch, { case: caseName, node: wa, csharp: wb })
  }
}

const caseSummaries = []
for (let i = 0; i < nodeCases.length; i++) {
  const nc = nodeCases[i]
  const cc = csCases[i]
  if (nc.file !== cc.file || nc.data.name !== cc.data.name) {
    pushUnique(structural, { case: nc.file, reason: `case mismatch ${nc.file}/${nc.data.name} vs ${cc.file}/${cc.data.name}` })
    continue
  }
  const name = nc.data.name ?? nc.file
  if (nc.data.error || cc.data.error) {
    failures.push({ case: name, reason: 'case error', node: nc.data.error ?? null, csharp: cc.data.error ?? null })
    continue
  }
  compareTopLevelNumbers(name, nc.data.layout, cc.data.layout)
  comparePages(name, nc.data.layout.pages ?? [], cc.data.layout.pages ?? [])
  caseSummaries.push({
    name,
    nodePages: nc.data.layout.pages?.length ?? 0,
    csharpPages: cc.data.layout.pages?.length ?? 0,
    nodeMs: nc.data.ms ?? null,
    csharpMs: cc.data.ms ?? null,
    nodeBytes: JSON.stringify(nc.data.layout).length,
    csharpBytes: JSON.stringify(cc.data.layout).length,
    byteIdentical: JSON.stringify(nc.data.layout) === JSON.stringify(cc.data.layout),
  })
}

const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0)
const max = (xs) => (xs.length ? Math.max(...xs) : 0)
const summary = {
  cases: nodeCases.length,
  comparedPages,
  comparedNodes,
  comparedRows,
  comparedCells,
  byteIdenticalCases: caseSummaries.filter((c) => c.byteIdentical).length,
  pageCountMismatch: pageCountMismatch.length,
  structuralMismatch: structural.length,
  contentMismatch: contentMismatch.length,
  warningsMismatch: warningsMismatch.length,
  rowHeight: {
    samples: stats.rowHeightSamples.length,
    maeMm: mean(stats.rowHeightSamples),
    maxMm: max(stats.rowHeightSamples),
  },
  controlGeometry: {
    samples: stats.geometrySamples.length,
    maxMm: max(stats.geometrySamples),
  },
  columnWidth: {
    samples: stats.columnWidthSamples.length,
    maxMm: max(stats.columnWidthSamples),
  },
}

if (summary.pageCountMismatch > 0) failures.push(`page count differs in ${summary.pageCountMismatch} case(s)`)
if (summary.structuralMismatch > 0) failures.push(`structural mismatches: ${summary.structuralMismatch}`)
if (summary.contentMismatch > 0) failures.push(`content mismatches: ${summary.contentMismatch}`)
if (summary.warningsMismatch > 0) failures.push(`warnings differ in ${summary.warningsMismatch} case(s)`)
if (summary.rowHeight.maeMm > TOL.rowHeightMaeMaxMm) {
  failures.push(`row height MAE ${summary.rowHeight.maeMm.toFixed(4)}mm > ${TOL.rowHeightMaeMaxMm}mm`)
}
if (summary.rowHeight.maxMm > TOL.rowHeightMaxMm) {
  failures.push(`row height max ${summary.rowHeight.maxMm.toFixed(4)}mm > ${TOL.rowHeightMaxMm}mm`)
}
if (summary.controlGeometry.maxMm > TOL.controlGeomMaxMm) {
  failures.push(`node geometry max ${summary.controlGeometry.maxMm.toFixed(4)}mm > ${TOL.controlGeomMaxMm}mm`)
}
if (summary.columnWidth.maxMm > TOL.columnWidthMaxMm) {
  failures.push(`column width max ${summary.columnWidth.maxMm.toExponential(3)}mm > ${TOL.columnWidthMaxMm}mm`)
}

// 旧基线（Node + Microsoft 字体）差异报告：仅信息，不作为失败条件。
let oldBaseline = null
if (fs.existsSync(path.join(oldDir, '_meta.json'))) {
  const oldMeta = readMeta(oldDir)
  const oldCases = listCases(oldDir)
  let pageChanged = 0
  let maxRowDelta = 0
  let rowSamples = 0
  let byteIdentical = 0
  const examples = []
  for (const oc of oldCases) {
    const nn = nodeCases.find((c) => c.data.name === oc.data.name)
    if (!nn || nn.data.error || oc.data.error) continue
    const a = oc.data.layout
    const b = nn.data.layout
    if (JSON.stringify(a) === JSON.stringify(b)) byteIdentical++
    if (a.pages.length !== b.pages.length) {
      pageChanged++
      pushUnique(examples, { case: oc.data.name, oldPages: a.pages.length, newPages: b.pages.length })
    }
    const rowsA = a.pages.flatMap((p) => p.body.filter((n) => n.kind === 'table')).flatMap((t) => [...t.headerRows, ...t.rows, ...t.footerRows])
    const rowsB = b.pages.flatMap((p) => p.body.filter((n) => n.kind === 'table')).flatMap((t) => [...t.headerRows, ...t.rows, ...t.footerRows])
    const n = Math.min(rowsA.length, rowsB.length)
    for (let i = 0; i < n; i++) {
      const d = Math.abs(rowsA[i].height - rowsB[i].height)
      if (d > maxRowDelta) maxRowDelta = d
      rowSamples++
    }
  }
  oldBaseline = {
    label: oldMeta.label ?? 'old-node-microsoft',
    cases: oldCases.length,
    byteIdenticalCases: byteIdentical,
    pageCountChanged: pageChanged,
    rowHeightSamples: rowSamples,
    rowHeightMaxDeltaMm: maxRowDelta,
    examples,
    note: '旧基线仅用于对比，不作为 Gate C 失败条件；行按两侧索引对齐，页数变化时仅供参考。',
  }
}

const report = {
  generatedAt: new Date().toISOString(),
  inputs: {
    node: {
      label: nodeMeta.label,
      platform: nodeMeta.platform,
      node: nodeMeta.node,
      canvasVersion: nodeMeta.canvasVersion,
      fonts: nodeMeta.fonts,
      bundle: nodeMeta.bundle,
    },
    csharp: {
      label: csMeta.label,
      platform: csMeta.platform,
      runtime: csMeta.runtime,
      fonts: csMeta.fonts,
      bundle: csMeta.bundle,
      measureCalls: csMeta.measureCalls,
    },
  },
  thresholds: TOL,
  summary,
  pass: failures.length === 0,
  failures,
  pageCountMismatch,
  structural,
  contentMismatch,
  warningsMismatch,
  cases: caseSummaries,
  oldBaseline,
}

fs.mkdirSync(path.dirname(outPath), { recursive: true })
fs.writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8')

console.log('[gate-c] parity summary (node Pango/Noto vs csharp Jint+Skia/Noto)')
console.log(
  `  cases=${summary.cases} byteIdentical=${summary.byteIdenticalCases} pages=${summary.comparedPages} ` +
    `nodes=${summary.comparedNodes} rows=${summary.comparedRows} cells=${summary.comparedCells}`,
)
console.log(
  `  pageCountMismatch=${summary.pageCountMismatch} structural=${summary.structuralMismatch} ` +
    `content=${summary.contentMismatch} warnings=${summary.warningsMismatch}`,
)
console.log(
  `  rowHeight samples=${summary.rowHeight.samples} MAE=${summary.rowHeight.maeMm.toFixed(6)}mm ` +
    `max=${summary.rowHeight.maxMm.toFixed(6)}mm`,
)
console.log(
  `  nodeGeometry samples=${summary.controlGeometry.samples} max=${summary.controlGeometry.maxMm.toFixed(6)}mm; ` +
    `columnWidth max=${summary.columnWidth.maxMm.toExponential(3)}mm`,
)
console.log(
  `  fonts: ${nodeMeta.fonts.length} files, profile sha match=${fontProfile(nodeMeta) === fontProfile(csMeta)}`,
)
if (oldBaseline) {
  console.log(
    `[gate-c] old baseline (${oldBaseline.label}): cases=${oldBaseline.cases} ` +
      `byteIdentical=${oldBaseline.byteIdenticalCases} pageCountChanged=${oldBaseline.pageCountChanged} ` +
      `rowHeightMaxDelta=${oldBaseline.rowHeightMaxDeltaMm.toFixed(4)}mm (informational)`,
  )
}
for (const f of failures) console.log(`  FAIL ${f}`)
console.log(`[gate-c] report -> ${outPath}`)
console.log(`[gate-c] PASS=${report.pass}`)

process.exit(report.pass ? 0 : 1)

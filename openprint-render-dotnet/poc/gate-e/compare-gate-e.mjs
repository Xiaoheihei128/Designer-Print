#!/usr/bin/env node
/**
 * Gate E：比较 Windows / Linux 两个平台的 PoC 输出。
 *
 * 输入（默认）：
 *   poc/gate-e/out/windows/gate-c-cases   GateC 在 Windows 的输出
 *   poc/gate-e/out/linux/gate-c-cases     GateC 在 Linux(WSL) 的输出
 *   poc/gate-e/out/windows/gate-d         GateD 在 Windows 的 PNG + _summary/_meta + scan
 *   poc/gate-e/out/linux/gate-d           GateD 在 Linux(WSL) 的输出
 *
 * 输出：poc/gate-e/out/gate-e-report.json
 *
 * 判定：
 *   Gate C 结构 hash 34/34 一致；
 *   Gate D 页面尺寸 30/30 一致、扫描结果逐 case/dpi 一致（扫描通过率本身不参与 Gate E 判定，
 *   因为 31 的上游缓存缺陷在两边同样存在）；
 *   发布物不含 node/npm 可执行文件。
 *   抗锯齿像素差由 poc/gate-d/compare-pixels.mjs 单独输出，Gate E 不要求逐字节相同。
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const pocRoot = path.resolve(here, '..')
const defaultWin = path.join(here, 'out', 'windows')
const defaultLinux = path.join(here, 'out', 'linux')

function argValue(flag, fallback) {
  const i = process.argv.indexOf(flag)
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : fallback
}

const winRoot = path.resolve(argValue('--windows', defaultWin))
const linuxRoot = path.resolve(argValue('--linux', defaultLinux))
const outFile = path.resolve(argValue('--out', path.join(here, 'out', 'gate-e-report.json')))
const publishWin = path.resolve(argValue('--publish-win', 'D:/tmp/openprint-gate-e/publish/windows'))
const publishLinux = path.resolve(argValue('--publish-linux', 'D:/tmp/openprint-gate-e/publish/linux'))

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex')

/** 稳定序列化：对象 key 排序，数组保持顺序。 */
function stable(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return '[' + value.map(stable).join(',') + ']'
  return '{' + Object.keys(value).sort().map((k) => JSON.stringify(k) + ':' + stable(value[k])).join(',') + '}'
}

function firstDiff(a, b, p = '') {
  if (typeof a !== typeof b) return `${p}: type ${typeof a} vs ${typeof b}`
  if (a === null || b === null || typeof a !== 'object') {
    return a === b ? null : `${p}: ${JSON.stringify(a)} vs ${JSON.stringify(b)}`
  }
  if (Array.isArray(a) !== Array.isArray(b)) return `${p}: array vs object`
  if (Array.isArray(a)) {
    if (a.length !== b.length) return `${p}: array length ${a.length} vs ${b.length}`
    for (let i = 0; i < a.length; i++) {
      const d = firstDiff(a[i], b[i], `${p}[${i}]`)
      if (d) return d
    }
    return null
  }
  const ka = Object.keys(a)
  const kb = Object.keys(b)
  if (ka.length !== kb.length || ka.some((k, i) => k !== kb[i])) return `${p}: keys ${ka.join('|')} vs ${kb.join('|')}`
  for (const k of ka) {
    const d = firstDiff(a[k], b[k], `${p}.${k}`)
    if (d) return d
  }
  return null
}

function walkFiles(dir, predicate = () => true) {
  const out = []
  if (!fs.existsSync(dir)) return out
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walkFiles(full, predicate))
    else if (predicate(full, entry.name)) out.push(full)
  }
  return out
}

function compareGateC() {
  const aDir = path.join(winRoot, 'gate-c-cases')
  const bDir = path.join(linuxRoot, 'gate-c-cases')
  const files = fs.readdirSync(aDir).filter((f) => /^\d+\.json$/.test(f)).sort()
  const filesB = new Set(fs.readdirSync(bDir).filter((f) => /^\d+\.json$/.test(f)))
  const result = {
    total: files.length,
    missingOnLinux: files.filter((f) => !filesB.has(f)),
    rawLayoutIdentical: 0,
    canonicalLayoutIdentical: 0,
    pagesIdentical: 0,
    mismatches: [],
  }
  for (const f of files) {
    const a = JSON.parse(fs.readFileSync(path.join(aDir, f), 'utf8'))
    const b = JSON.parse(fs.readFileSync(path.join(bDir, f), 'utf8'))
    const rawA = JSON.stringify(a.layout)
    const rawB = JSON.stringify(b.layout)
    if (rawA === rawB) result.rawLayoutIdentical++
    const canA = stable(a.layout)
    const canB = stable(b.layout)
    if (canA === canB) result.canonicalLayoutIdentical++
    if ((a.layout?.pages?.length ?? -1) === (b.layout?.pages?.length ?? -1)) result.pagesIdentical++
    if (canA !== canB) {
      result.mismatches.push({
        file: f,
        name: a.name,
        rawHashWin: sha256(rawA),
        rawHashLinux: sha256(rawB),
        firstDiff: firstDiff(a.layout, b.layout, 'layout'),
      })
    }
  }
  result.pass = result.total > 0 &&
    result.missingOnLinux.length === 0 &&
    result.canonicalLayoutIdentical === result.total &&
    result.pagesIdentical === result.total
  result.note = 'canonical = 对象 key 排序后的 JSON；结构 hash 一致以 canonical 为准。'
  return result
}

function summaryKey(e) {
  return `${e.case}|${e.dpi}|${e.index}`
}

function pngPath(root, e) {
  return path.join(root, `case-${e.case}`, `dpi-${e.dpi}`, `page-${String(e.index).padStart(3, '0')}.png`)
}

function compareGateD() {
  const aRoot = path.join(winRoot, 'gate-d')
  const bRoot = path.join(linuxRoot, 'gate-d')
  const a = JSON.parse(fs.readFileSync(path.join(aRoot, '_summary.json'), 'utf8'))
  const b = JSON.parse(fs.readFileSync(path.join(bRoot, '_summary.json'), 'utf8'))
  const mapA = new Map(a.map((e) => [summaryKey(e), e]))
  const mapB = new Map(b.map((e) => [summaryKey(e), e]))
  const keys = [...mapA.keys()].sort()
  const dim = {
    total: keys.length,
    identical: 0,
    pngBytesIdentical: 0,
    pngHashEqual: [],
    mismatches: [],
  }
  for (const key of keys) {
    const ea = mapA.get(key)
    const eb = mapB.get(key)
    if (!eb) {
      dim.mismatches.push({ key, reason: 'missing on Linux' })
      continue
    }
    const same = ea.widthPx === eb.widthPx && ea.heightPx === eb.heightPx &&
      ea.pageNo === eb.pageNo && ea.format === eb.format
    if (same) dim.identical++
    else dim.mismatches.push({ key, win: ea, linux: eb })
    const pa = pngPath(aRoot, ea)
    const pb = pngPath(bRoot, eb)
    const ha = fs.existsSync(pa) ? sha256(fs.readFileSync(pa)) : null
    const hb = fs.existsSync(pb) ? sha256(fs.readFileSync(pb)) : null
    const sameBytes = ha !== null && ha === hb
    if (sameBytes) dim.pngBytesIdentical++
    dim.pngHashEqual.push({ key, win: ha, linux: hb, sameBytes })
  }
  dim.pass = dim.total > 0 && dim.mismatches.length === 0 && dim.identical === dim.total

  const scan = compareScan(path.join(aRoot, 'scan', '_scan-report.json'), path.join(bRoot, 'scan', '_scan-report.json'))
  return { dimensions: dim, scan }
}

function canonicalExpected(x) {
  return `${x.Kind}:${x.Value}`
}

function canonicalDecoded(x) {
  return `${x.Format}:${x.Text}`
}

function compareScan(aFile, bFile) {
  const a = JSON.parse(fs.readFileSync(aFile, 'utf8'))
  const b = JSON.parse(fs.readFileSync(bFile, 'utf8'))
  const keyOf = (r) => `${r.case}|${r.dpi}`
  const mapA = new Map(a.results.map((r) => [keyOf(r), r]))
  const mapB = new Map(b.results.map((r) => [keyOf(r), r]))
  const keys = [...mapA.keys()].sort()
  const rows = []
  let same = 0
  let totalExpected = 0
  let totalMatched = 0
  const mismatches = []
  for (const key of keys) {
    const ra = mapA.get(key)
    const rb = mapB.get(key)
    if (!rb) {
      mismatches.push({ key, reason: 'missing on Linux' })
      continue
    }
    const normalizedA = {
      expected: ra.expected.map(canonicalExpected).sort(),
      decoded: [...new Set(ra.decoded.map(canonicalDecoded))].sort(),
      matched: [...new Set(ra.matched)].sort(),
      missed: [...new Set(ra.missed)].sort(),
      pass: ra.pass,
    }
    const normalizedB = {
      expected: rb.expected.map(canonicalExpected).sort(),
      decoded: [...new Set(rb.decoded.map(canonicalDecoded))].sort(),
      matched: [...new Set(rb.matched)].sort(),
      missed: [...new Set(rb.missed)].sort(),
      pass: rb.pass,
    }
    totalExpected += normalizedA.expected.length
    totalMatched += normalizedA.matched.length
    const equal = stable(normalizedA) === stable(normalizedB)
    if (equal) same++
    else mismatches.push({ key, win: normalizedA, linux: normalizedB })
    rows.push({ key, equal, expected: normalizedA.expected.length, matched: normalizedA.matched.length, winMissed: normalizedA.missed, linuxMissed: normalizedB.missed })
  }
  return {
    total: keys.length,
    consistent: same,
    pass: keys.length > 0 && same === keys.length && mismatches.length === 0,
    expectedCount: totalExpected,
    matchedCount: totalMatched,
    winPassRate: totalExpected ? totalMatched / totalExpected : null,
    rows,
    mismatches,
    note: 'Gate E 只看两平台扫描结果是否一致；通过率本身受上游 31 号缓存缺陷影响，两边相同。',
  }
}

function compareMeta() {
  const a = JSON.parse(fs.readFileSync(path.join(winRoot, 'gate-d', '_meta.json'), 'utf8'))
  const b = JSON.parse(fs.readFileSync(path.join(linuxRoot, 'gate-d', '_meta.json'), 'utf8'))
  return {
    win: { platform: a.platform, os: a.os, dotnet: a.dotnet, skia: a.skia, fontProfileHash: a.fontProfileHash },
    linux: { platform: b.platform, os: b.os, dotnet: b.dotnet, skia: b.skia, fontProfileHash: b.fontProfileHash },
    fontProfileHashEqual: a.fontProfileHash === b.fontProfileHash,
    fontFilesEqual: stable(a.fontFiles) === stable(b.fontFiles),
  }
}

function scanPublish(root) {
  const badNames = new Set(['node', 'node.exe', 'npm', 'npm.cmd', 'npx', 'npx.cmd'])
  const hits = walkFiles(root).filter((f) => badNames.has(path.basename(f).toLowerCase()))
  const nodeModules = walkFiles(root).filter((f) => f.split(path.sep).includes('node_modules'))
  return { root, nodeHits: hits, nodeModulesHits: nodeModules, pass: hits.length === 0 && nodeModules.length === 0 }
}

function loadPixelDiff() {
  const file = path.join(here, 'out', 'gate-e-pixel-diff.json')
  if (!fs.existsSync(file)) {
    return { report: file, available: false, note: '未找到；先运行 poc/gate-d/compare-pixels.mjs。' }
  }
  const j = JSON.parse(fs.readFileSync(file, 'utf8'))
  const byDpi = {}
  for (const r of j.results) {
    const key = String(r.dpi)
    byDpi[key] ??= { pages: 0, passed: 0, failed: 0 }
    byDpi[key].pages++
    if (r.pass) byDpi[key].passed++
    else byDpi[key].failed++
  }
  const failures = j.results.filter((r) => !r.pass).map((r) => ({
    key: `${r.case}/${r.dpi}/${r.index}`,
    failures: r.failures,
    deltaRatio: r.deltaRatio,
    ssim: r.ssim,
    inkBBoxDiffPx: r.inkBBoxDiffPx,
    structuralDeltaRatio1px: r.structuralDeltaRatio1px,
    inkMassRatio: r.inkMassRatio,
  }))
  return {
    report: file,
    available: true,
    allowedByGateE: true,
    note: 'Gate E 允许抗锯齿像素差；这里的 pass 是 Gate D 的像素阈值，仅作诊断，不参与 Gate E 判定。',
    summary: { ...j.summary, byDpi },
    failures,
  }
}

function main() {
  const report = {
    generatedAt: new Date().toISOString(),
    gateC: compareGateC(),
    gateD: compareGateD(),
    meta: compareMeta(),
    publish: { windows: scanPublish(publishWin), linux: scanPublish(publishLinux) },
    pixelDiff: loadPixelDiff(),
  }
  report.gateE = {
    pass: report.gateC.pass && report.gateD.dimensions.pass && report.gateD.scan.pass &&
      report.meta.fontProfileHashEqual && report.meta.fontFilesEqual &&
      report.publish.windows.pass && report.publish.linux.pass,
    checks: {
      gateCStructuralHash: report.gateC.pass,
      gateDPageSize: report.gateD.dimensions.pass,
      gateDScanConsistency: report.gateD.scan.pass,
      sameFontProfile: report.meta.fontProfileHashEqual && report.meta.fontFilesEqual,
      noNodeInPublish: report.publish.windows.pass && report.publish.linux.pass,
    },
  }
  fs.mkdirSync(path.dirname(outFile), { recursive: true })
  fs.writeFileSync(outFile, JSON.stringify(report, null, 2) + '\n')
  console.log(`[gate-e] Gate C canonical hash: ${report.gateC.canonicalLayoutIdentical}/${report.gateC.total}`)
  console.log(`[gate-e] Gate D page size: ${report.gateD.dimensions.identical}/${report.gateD.dimensions.total}, PNG bytes identical: ${report.gateD.dimensions.pngBytesIdentical}/${report.gateD.dimensions.total}`)
  console.log(`[gate-e] Gate D scan consistency: ${report.gateD.scan.consistent}/${report.gateD.scan.total} (matched ${report.gateD.scan.matchedCount}/${report.gateD.scan.expectedCount})`)
  console.log(`[gate-e] fonts: profileHashEqual=${report.meta.fontProfileHashEqual} filesEqual=${report.meta.fontFilesEqual}`)
  console.log(`[gate-e] publish node hits: windows=${report.publish.windows.nodeHits.length} linux=${report.publish.linux.nodeHits.length}`)
  console.log(`[gate-e] ${report.gateE.pass ? 'PASS' : 'FAIL'} -> ${outFile}`)
  if (!report.gateE.pass) process.exitCode = 1
}

main()

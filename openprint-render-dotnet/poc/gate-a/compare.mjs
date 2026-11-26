/**
 * Gate A comparator.
 *
 * 对比 Node oracle 与 C# Jint 的 LayoutResult：
 * - 页数、页面结构、控件顺序、表格行/cell 顺序
 * - 所有数值 1e-9 容差
 * - 忽略随机/实现相关的 id、原始 control 对象、警告 message
 *
 * 用法：
 *   node compare.mjs <node-dir> <csharp-dir> [out-json]
 */
import fs from 'node:fs'
import path from 'node:path'

const nodeDir = process.argv[2] ?? path.resolve('out/node')
const csharpDir = process.argv[3] ?? path.resolve('out/csharp')
const outPath = process.argv[4] ?? path.resolve('out/gate-a-result.json')

const IGNORED_KEYS = new Set(['id', 'control', 'controlId', 'message'])

function normalize(value) {
  if (Array.isArray(value)) return value.map((v) => normalize(v))
  if (value && typeof value === 'object') {
    const out = {}
    for (const key of Object.keys(value)) {
      if (IGNORED_KEYS.has(key)) continue
      out[key] = normalize(value[key])
    }
    return out
  }
  return value
}

function diff(a, b, at, out) {
  if (out.length >= 25) return
  if (typeof a === 'number' && typeof b === 'number') {
    if (Number.isNaN(a) && Number.isNaN(b)) return
    if (!Number.isFinite(a) || !Number.isFinite(b) || Math.abs(a - b) > 1e-9) {
      out.push({ path: at, expected: a, actual: b })
    }
    return
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b)) {
      out.push({ path: at, expected: a, actual: b })
      return
    }
    if (a.length !== b.length) {
      out.push({ path: `${at}.length`, expected: a.length, actual: b.length })
      return
    }
    for (let i = 0; i < a.length; i++) {
      diff(a[i], b[i], `${at}[${i}]`, out)
      if (out.length >= 25) return
    }
    return
  }
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const ak = Object.keys(a)
    const bk = Object.keys(b)
    if (ak.length !== bk.length) {
      out.push({ path: `${at}.#keys`, expected: ak.length, actual: bk.length, expectedKeys: ak.slice(0, 12), actualKeys: bk.slice(0, 12) })
    }
    const keys = new Set([...ak, ...bk])
    for (const key of keys) {
      if (!(key in a) || !(key in b)) {
        out.push({ path: `${at}.${key}`, expected: key in a ? a[key] : '<missing>', actual: key in b ? b[key] : '<missing>' })
      } else {
        diff(a[key], b[key], `${at}.${key}`, out)
      }
      if (out.length >= 25) return
    }
    return
  }
  if (!Object.is(a, b)) out.push({ path: at, expected: a, actual: b })
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

function countPages(layout) {
  return Array.isArray(layout?.pages) ? layout.pages.length : 0
}

function main() {
  if (!fs.existsSync(nodeDir) || !fs.existsSync(csharpDir)) {
    console.error(`[compare] missing dir: ${nodeDir} or ${csharpDir}`)
    process.exit(2)
  }

  const files = fs
    .readdirSync(nodeDir)
    .filter((f) => /^\d+\.json$/.test(f))
    .sort((a, b) => Number.parseInt(a, 10) - Number.parseInt(b, 10))

  if (files.length === 0) {
    console.error('[compare] no numeric result files in node dir')
    process.exit(2)
  }

  const results = []
  for (const file of files) {
    const nodeFile = path.join(nodeDir, file)
    const csFile = path.join(csharpDir, file)
    const node = readJson(nodeFile)
    const cs = fs.existsSync(csFile) ? readJson(csFile) : { name: node.name, error: 'missing C# result' }
    const name = String(node.name ?? cs.name ?? file)
    if (node.error || cs.error) {
      results.push({ file, name, ok: false, nodeError: node.error ?? null, csharpError: cs.error ?? null })
      continue
    }
    const expected = normalize(node.layout)
    const actual = normalize(cs.layout)
    const diffs = []
    diff(expected, actual, '$', diffs)
    results.push({
      file,
      name,
      ok: diffs.length === 0,
      nodePages: countPages(node.layout),
      csharpPages: countPages(cs.layout),
      nodeMs: node.ms ?? null,
      csharpMs: cs.ms ?? null,
      diffs,
    })
  }

  const failed = results.filter((r) => !r.ok)
  const out = {
    generatedAt: new Date().toISOString(),
    total: results.length,
    passed: results.length - failed.length,
    failed: failed.length,
    results,
  }
  fs.mkdirSync(path.dirname(outPath), { recursive: true })
  fs.writeFileSync(outPath, `${JSON.stringify(out, null, 2)}\n`, 'utf8')

  for (const r of results) {
    if (r.ok) {
      console.log(`[compare] PASS ${r.file} ${r.name} pages=${r.nodePages}/${r.csharpPages}`)
    } else if (r.nodeError || r.csharpError) {
      console.error(`[compare] FAIL ${r.file} ${r.name}: node=${r.nodeError ?? '-'} csharp=${r.csharpError ?? '-'}`)
    } else {
      console.error(`[compare] FAIL ${r.file} ${r.name}: pages=${r.nodePages}/${r.csharpPages}, ${r.diffs.length}+ diffs`)
      for (const d of r.diffs.slice(0, 5)) {
        console.error(`  ${d.path}: node=${JSON.stringify(d.expected)} csharp=${JSON.stringify(d.actual)}`)
      }
    }
  }
  console.log(`[compare] ${results.length - failed.length}/${results.length} passed; report=${outPath}`)
  if (failed.length > 0) process.exitCode = 1
}

main()

/**
 * Gate A Node oracle.
 *
 * 用同一个 Jint bundle 和同一个 dummy measurer 跑模板，输出与 C# Jint 侧
 * 可直接结构化对比的 LayoutResult。
 *
 * 两种模式：
 *   node node-oracle.mjs                          # 读 _index.json，空数据（历史模式）
 *   node node-oracle.mjs --cases out/cases [out]  # 读 make-cases.mjs 产出的用例目录
 *
 * 用例文件格式：{ name, template, data, options }
 */
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const casesMode = process.argv[2] === '--cases'
const casesDir = casesMode ? path.resolve(process.argv[3] ?? path.join(here, 'out/cases')) : null
const indexPath = path.resolve(
  here,
  '../../../report-designer-service/ReportDesigner.Api/bin/Debug/net10.0/data/templates/_index.json',
)
const outDir = path.resolve(
  casesMode
    ? (process.argv[4] ?? path.join(here, 'out/node-cases'))
    : (process.argv[2] ?? path.join(here, 'out/node')),
)
const bundlePath = path.resolve(
  process.env.GATE_A_BUNDLE ?? path.join(here, 'dist/layout.bundle.js'),
)

if (!fs.existsSync(bundlePath)) {
  console.error(`[oracle] bundle not found: ${bundlePath}; run npm run build first`)
  process.exit(2)
}
if (!casesMode && !fs.existsSync(indexPath)) {
  console.error(`[oracle] template index not found: ${indexPath}`)
  process.exit(2)
}
if (casesMode && !fs.existsSync(casesDir)) {
  console.error(`[oracle] cases dir not found: ${casesDir}; run node make-cases.mjs first`)
  process.exit(2)
}

const nativePromise = globalThis.Promise

/** 与 JintGateA/Program.cs 的 Measure 必须逐字一致（含分段换行规则）。 */
function dummyMeasure(text, fontSize, _fontWeight, widthMm, wrap) {
  const s = String(text ?? '')
  const fsPt = Number(fontSize) > 0 ? Number(fontSize) : 9
  const width = Number(widthMm) > 0 ? Number(widthMm) : 1
  const charsPerLine = Math.max(1, Math.floor(width / (fsPt * 0.5)))
  const parts = s.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n')
  let lines = 0
  for (const part of parts) {
    if (!wrap) lines += 1
    else lines += Math.max(1, Math.ceil(part.length / charsPerLine))
  }
  if (lines < 1) lines = 1
  const heightMm = (lines * fsPt * 1.35 * 25.4) / 72
  return `${heightMm}|${lines}`
}

globalThis.__op_measure = dummyMeasure

try {
  const code = fs.readFileSync(bundlePath, 'utf8')
  vm.runInThisContext(code, { filename: 'layout.bundle.js' })

  const layoutFn = globalThis.__op_layout
  if (typeof layoutFn !== 'function') {
    throw new Error('bundle did not expose __op_layout')
  }

  fs.mkdirSync(outDir, { recursive: true })
  const jobs = casesMode ? loadCases(casesDir) : loadIndex(indexPath)
  const summary = []

  for (let i = 0; i < jobs.length; i++) {
    const job = jobs[i]
    const started = Date.now()
    try {
      const layoutJson = layoutFn(
        JSON.stringify(job.template),
        JSON.stringify(job.data ?? {}),
        JSON.stringify(job.options ?? { maxPages: 50, rowSpanHeight: 'expand' }),
      )
      const ms = Date.now() - started
      const file = path.join(outDir, `${String(i + 1).padStart(2, '0')}.json`)
      fs.writeFileSync(file, `{"name":${JSON.stringify(job.name)},"ms":${ms},"layout":${layoutJson}}\n`, 'utf8')
      summary.push({ index: i + 1, name: job.name, ok: true, ms, bytes: layoutJson.length })
      console.log(`[oracle] ${i + 1}/${jobs.length} ${job.name}: ${ms}ms, ${layoutJson.length} bytes`)
    } catch (err) {
      const ms = Date.now() - started
      const message = String(err && err.stack ? err.stack : err)
      const file = path.join(outDir, `${String(i + 1).padStart(2, '0')}.json`)
      fs.writeFileSync(file, `{"name":${JSON.stringify(job.name)},"ms":${ms},"error":${JSON.stringify(message)}}\n`, 'utf8')
      summary.push({ index: i + 1, name: job.name, ok: false, ms, error: message })
      console.error(`[oracle] ${i + 1}/${jobs.length} ${job.name}: ERROR ${message}`)
    }
  }

  fs.writeFileSync(path.join(outDir, '_summary.json'), `${JSON.stringify(summary, null, 2)}\n`, 'utf8')
  const failed = summary.filter((s) => !s.ok).length
  console.log(`[oracle] done: ${summary.length - failed}/${summary.length} ok -> ${outDir}`)
  if (failed > 0) process.exitCode = 1
} finally {
  globalThis.Promise = nativePromise
}

function loadIndex(file) {
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
  if (!Array.isArray(raw)) throw new Error('template index is not an array')
  return raw.map((entry, i) => ({
    name: String(entry.Name ?? `template-${i + 1}`),
    template: typeof entry.Content === 'string' ? JSON.parse(entry.Content) : entry.Content,
    data: {},
    options: { maxPages: 50, rowSpanHeight: 'expand' },
  }))
}

function loadCases(dir) {
  const files = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort()
  if (files.length === 0) throw new Error(`no case files in ${dir}`)
  return files.map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')))
}

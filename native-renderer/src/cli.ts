#!/usr/bin/env node
/**
 * 运维 CLI：
 *
 *   node dist/cli.js fonts
 *   node dist/cli.js validate <template.json | _index.json> [--name NAME]
 *   node dist/cli.js render <template.json> [--data data.json] [--out dir] [--dpi 192] [--format png|jpeg] [--page 1]
 *   node dist/cli.js smoke [--index _index.json] [--out dir] [--dpi 96] [--data data.json]
 *   node dist/cli.js sign [--body '<json>' | --file body.json] [--timestamp ms] [--nonce x]
 *
 * 一律无浏览器：只走 layout() + node-canvas。
 */
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import {
  NATIVE_RENDERER_VERSION,
  RenderError,
  fontCapabilities,
  renderTemplate,
  validateTemplate,
  LAYOUT_SPEC_VERSION,
} from './index'
import { signHeaders } from './server/auth'

interface TemplateEntry {
  name: string
  template: unknown
}

interface IndexEntry {
  Name?: string
  Content?: string
}

function usage(): never {
  console.error(
    [
      '用法:',
      '  cli fonts',
      '  cli validate <template.json|_index.json> [--name NAME]',
      '  cli render <template.json> [--data data.json] [--out dir] [--dpi 192] [--format png|jpeg] [--page 1]',
      '  cli smoke [--index _index.json] [--out dir] [--dpi 96] [--data data.json]',
      '  cli sign [--body <json> | --file body.json] [--timestamp ms] [--nonce NONCE]',
      '    （签名预览服务请求：密钥取环境变量 PREVIEW_HMAC_SECRET，输出请求头 JSON）',
    ].join('\n'),
  )
  process.exit(2)
}

function parseFlags(argv: string[]): { positional: string[]; flags: Record<string, string> } {
  const positional: string[] = []
  const flags: Record<string, string> = {}
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!
    if (a.startsWith('--')) {
      const key = a.slice(2)
      const next = argv[i + 1]
      if (next !== undefined && !next.startsWith('--')) {
        flags[key] = next
        i++
      } else {
        flags[key] = 'true'
      }
    } else {
      positional.push(a)
    }
  }
  return { positional, flags }
}

function readJson(file: string): unknown {
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

/** 读取模板集合：_index.json 数组 / 单个 TemplateData / {Name,Content} 单条 */
function loadTemplates(file: string, name?: string): TemplateEntry[] {
  const raw = readJson(file)
  const fromIndex = (arr: IndexEntry[]): TemplateEntry[] =>
    arr
      .filter((e) => (name ? e.Name === name : true))
      .map((e) => ({
        name: e.Name ?? 'template',
        template: typeof e.Content === 'string' ? JSON.parse(e.Content) : e.Content,
      }))

  if (Array.isArray(raw)) {
    const list = fromIndex(raw as IndexEntry[])
    if (list.length === 0) throw new Error(`没有匹配的模板${name ? `: ${name}` : ''}`)
    return list
  }
  const obj = raw as IndexEntry & { document?: unknown }
  if (typeof obj.Content === 'string' || (obj.Content && typeof obj.Content === 'object')) {
    if (name && obj.Name !== name) throw new Error(`模板名不匹配: ${obj.Name} ≠ ${name}`)
    return [
      {
        name: obj.Name ?? path.basename(file, path.extname(file)),
        template: typeof obj.Content === 'string' ? JSON.parse(obj.Content) : obj.Content,
      },
    ]
  }
  if (obj.document) {
    return [{ name: name ?? path.basename(file, path.extname(file)), template: raw }]
  }
  throw new Error(`无法识别的模板文件结构: ${file}`)
}

/** 文件名安全化 + 去重（含 # 会被当成 URL fragment，必须去掉） */
function sanitizeStem(name: string, used: Set<string>): string {
  const base = name.replace(/[\\/:*?"<>|#\s]+/g, '-').replace(/^-+|-+$/g, '') || 'template'
  if (!used.has(base)) {
    used.add(base)
    return base
  }
  let i = 2
  while (used.has(`${base}-${i}`)) i++
  const stem = `${base}-${i}`
  used.add(stem)
  return stem
}

function cmdFonts(): void {
  const caps = fontCapabilities()
  console.log(`native-renderer ${NATIVE_RENDERER_VERSION} / layoutSpec ${LAYOUT_SPEC_VERSION}`)
  console.log(`font dir: ${caps.fontDir}`)
  for (const r of caps.registrations) {
    const state = r.ok ? '✓' : '✗'
    console.log(
      `  ${state} ${r.family}${r.weight ? ` (${r.weight})` : ''} ← ${r.path}${r.error ? `  [${r.error}]` : ''}`,
    )
  }
  if (caps.missingRequired.length > 0) {
    console.error(`必需字体缺失: ${caps.missingRequired.join(', ')}`)
    process.exit(1)
  }
}

function cmdValidate(positional: string[], flags: Record<string, string>): void {
  const file = positional[0]
  if (!file) usage()
  const entries = loadTemplates(file, flags.name)
  let failed = 0
  for (const entry of entries) {
    const report = validateTemplate(entry.template)
    const { stats } = report
    const head = `${entry.name}: ${report.ok ? 'OK' : 'REJECTED'} — sections=${stats.sections} controls=${stats.controls} tables=${stats.tables} cells=${stats.cells}${stats.hasCodes ? ' codes' : ''}`
    console.log(head)
    for (const issue of report.issues) {
      console.log(`  ✗ [${issue.code}] ${issue.path}: ${issue.message}`)
    }
    for (const warning of report.warnings) {
      console.log(`  ! [${warning.code}] ${warning.path}: ${warning.message}`)
    }
    if (!report.ok) failed++
  }
  console.log(`\n${entries.length - failed}/${entries.length} 通过（layoutSpec ${LAYOUT_SPEC_VERSION}）`)
  process.exit(failed === 0 ? 0 : 1)
}

async function cmdRender(positional: string[], flags: Record<string, string>): Promise<void> {
  const file = positional[0]
  if (!file) usage()
  const entries = loadTemplates(file, flags.name)
  const data = flags.data ? (readJson(flags.data) as Record<string, unknown>) : {}
  const outDir = path.resolve(flags.out ?? 'out')
  fs.mkdirSync(outDir, { recursive: true })
  const dpi = flags.dpi ? Number(flags.dpi) : 192
  const format = flags.format === 'jpeg' ? 'jpeg' : 'png'
  const pageIndex = flags.page !== undefined ? Number(flags.page) - 1 : undefined

  let exitCode = 0
  const used = new Set<string>()
  for (const entry of entries) {
    const stem = sanitizeStem(entry.name, used)
    try {
      const result = await renderTemplate({
        template: entry.template as never,
        data,
        dpi,
        format,
        pageIndex,
      })
      for (const p of result.pages) {
        const out = path.join(outDir, `${stem}${result.pages.length > 1 ? `.p${p.pageNo}` : ''}.${result.format}`)
        fs.writeFileSync(out, p.bytes)
        console.log(
          `✓ ${entry.name} → ${path.basename(out)} (${p.widthPx}×${p.heightPx}, ${(p.bytes.length / 1024).toFixed(0)}KB, layout ${result.timings.layoutMs}ms, render ${result.timings.renderMs}ms)`,
        )
      }
      if (result.format !== format) console.log(`  ! 页面含条码/二维码 → 强制 ${result.format}`)
      const codes = [...new Set(result.warnings.map((w) => w.code))]
      if (codes.length > 0) console.log(`  ! warnings: ${codes.join(', ')}`)
    } catch (e) {
      exitCode = 1
      const err = e as RenderError
      console.error(`✗ ${entry.name}: ${err.code ?? 'ERROR'} — ${err.message}`)
    }
  }
  process.exit(exitCode)
}

async function cmdSmoke(flags: Record<string, string>): Promise<void> {
  // 默认取仓库内 ReportDesigner.Api 的模板库（dist/cli.js 与 src/cli.ts 都上溯两级到仓库根）
  const defaultIndex = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '../../report-designer-service/ReportDesigner.Api/bin/Debug/net10.0/data/templates/_index.json',
  )
  const index = flags.index ?? process.env.OPENPRINT_TEMPLATE_INDEX ?? defaultIndex
  const entries = loadTemplates(index)
  const data = flags.data ? (readJson(flags.data) as Record<string, unknown>) : {}
  const dpi = flags.dpi ? Number(flags.dpi) : 96
  const outDir = flags.out ? path.resolve(flags.out) : null
  if (outDir) fs.mkdirSync(outDir, { recursive: true })

  const used = new Set<string>()
  let failed = 0
  let worst = 0
  for (const entry of entries) {
    const stem = sanitizeStem(entry.name, used)
    try {
      const result = await renderTemplate({ template: entry.template as never, data, dpi })
      const total = result.timings.layoutMs + result.timings.renderMs
      worst = Math.max(worst, total)
      const p = result.pages[0]!
      console.log(
        `✓ ${entry.name.padEnd(24, ' ')} pages=${result.pages.length} ${p.widthPx}×${p.heightPx} layout=${result.timings.layoutMs}ms render=${result.timings.renderMs}ms ${(p.bytes.length / 1024).toFixed(0)}KB ${[...new Set(result.warnings.map((w) => w.code))].join(',')}`,
      )
      if (outDir) {
        fs.writeFileSync(path.join(outDir, `${stem}.native.png`), p.bytes)
      }
    } catch (e) {
      failed++
      const err = e as RenderError
      console.error(`✗ ${entry.name}: ${err.code ?? 'ERROR'} — ${err.message}`)
    }
  }
  console.log(
    `\n${entries.length - failed}/${entries.length} 渲染成功，最慢 ${worst}ms（dpi=${dpi}，layoutSpec ${LAYOUT_SPEC_VERSION}）`,
  )
  process.exit(failed === 0 ? 0 : 1)
}

function cmdSign(flags: Record<string, string>): void {
  const secret = process.env.PREVIEW_HMAC_SECRET
  if (!secret) {
    console.error('缺少环境变量 PREVIEW_HMAC_SECRET（与预览服务共享的 HMAC 密钥）')
    process.exit(2)
  }
  const body = flags.file ? fs.readFileSync(flags.file) : (flags.body ?? '')
  const timestamp = flags.timestamp ? Number(flags.timestamp) : undefined
  if (timestamp !== undefined && !Number.isFinite(timestamp)) {
    console.error('--timestamp 必须是 epoch 毫秒')
    process.exit(2)
  }
  const headers = signHeaders(secret, body, { timestamp, nonce: flags.nonce })
  console.log(JSON.stringify(headers, null, 2))
}

async function main(): Promise<void> {
  const [command, ...rest] = process.argv.slice(2)
  const { positional, flags } = parseFlags(rest)
  switch (command) {
    case 'fonts':
      cmdFonts()
      return
    case 'validate':
      cmdValidate(positional, flags)
      return
    case 'render':
      await cmdRender(positional, flags)
      return
    case 'smoke':
      await cmdSmoke(flags)
      return
    case 'sign':
      cmdSign(flags)
      return
    default:
      usage()
  }
}

main().catch((e) => {
  console.error(e)
  process.exit(2)
})

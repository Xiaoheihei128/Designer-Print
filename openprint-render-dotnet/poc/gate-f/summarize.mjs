#!/usr/bin/env node
/**
 * Gate F 汇总：读取 Windows/Linux 的 self-contained 基准与外部冷启动计时，
 * 按计划 §2.7 的原始阈值输出逐项 PASS/FAIL。阈值不得在此放宽。
 *
 * 产物：poc/gate-f/out/gate-f-report.json
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const outDir = path.join(here, 'out')
const read = (p) => JSON.parse(fs.readFileSync(p, 'utf8'))
const readIf = (p) => (fs.existsSync(p) ? read(p) : null)
const round = (x, n = 3) => (x == null ? null : Number(x.toFixed(n)))
const findCase = (c, substr) => c.cases.find((x) => x.name.includes(substr))
const mode = (caseObj, m) => caseObj.modes.find((x) => x.mode === m)

const win = {
  c: read(path.join(outDir, 'gate-c-bench.json')),
  d: read(path.join(outDir, 'gate-d-bench.json')),
  p: read(path.join(outDir, 'gate-pipeline-bench.json')),
}
const lin = {
  c: read(path.join(outDir, 'linux', 'gate-c-bench.json')),
  d: read(path.join(outDir, 'linux', 'gate-d-bench.json')),
  p: read(path.join(outDir, 'linux', 'gate-pipeline-bench.json')),
}
const cold = read(path.join(here, 'cold-start.json'))
const gateE = readIf(path.join(here, '..', 'gate-e', 'out', 'gate-e-report.json'))

function platformReport(r, coldInfo) {
  const empty = findCase(r.c, 'empty')
  const a4 = findCase(r.c, 'rows-120-a4')
  const single = findCase(r.c, 'rows-120-singlepage')
  const prepared = (c) => mode(c, 'new-prepared').totalMs.p95
  const reuse = (c) => mode(c, 'reuse').totalMs.p95
  const execute = (c) => mode(c, 'new-execute').totalMs.p95
  const previewCases = Object.fromEntries(r.p.cases.map((x) => [x.name, x.targetP95Ms]))
  const worstPreview = Math.max(...r.p.cases.map((x) => x.targetP95Ms))

  const checks = {
    emptyLayoutP95: prepared(empty) <= 600,
    rows120SinglePageLayoutP95: prepared(single) <= 3000,
    render192P95: r.d.singleThread.p95Ms <= 2000,
    previewP95: r.p.pass === true && worstPreview <= 3000,
    concurrency2:
      r.p.concurrency.completed === r.p.concurrency.workers * r.p.concurrency.iterationsPerWorker &&
      r.p.concurrency.failed === 0 &&
      r.p.concurrency.peakWorkingSetBytes <= 2 * 1024 ** 3,
    coldStart: coldInfo.wallSeconds <= 5,
    noErrors: r.p.checks.noErrors === true && r.d.checks.renderP95 === true,
  }

  return {
    label: r.c.label,
    environment: { platform: r.c.platform, runtime: r.c.runtime, os: r.d.os, dotnet: r.d.dotnet },
    measurements: {
      emptyLayout: { p95Ms: round(prepared(empty)), targetMs: 600, pages: empty.pages },
      rows120A4Layout: { p95Ms: round(prepared(a4)), pages: a4.pages },
      rows120SinglePageLayout: { p95Ms: round(prepared(single)), targetMs: 3000, pages: single.pages },
      render192: {
        p95Ms: round(r.d.singleThread.p95Ms),
        renderMs: round(r.d.singleThread.renderMs.p95),
        encodeMs: round(r.d.singleThread.encodeMs.p95),
        targetMs: 2000,
        bytes: r.d.caseInfo.bytes,
      },
      preview: {
        targetMs: 3000,
        worstP95Ms: round(worstPreview),
        cases: Object.fromEntries(Object.entries(previewCases).map(([k, v]) => [k, round(v)])),
        note: '进程内 Jint 布局 + LayoutResult 反序列化 + Skia 绘制 + PNG；不含 HTTP/鉴权/队列/网络。',
      },
      concurrency2: {
        scenario: 'full preview pipeline',
        workers: r.p.concurrency.workers,
        completed: r.p.concurrency.completed,
        failed: r.p.concurrency.failed,
        peakWorkingSetBytes: r.p.concurrency.peakWorkingSetBytes,
        peakMiB: round(r.p.concurrency.peakWorkingSetBytes / 1048576, 1),
        wallMs: round(r.p.concurrency.wallMs),
        p95Ms: round(r.p.concurrency.totalMs.p95),
        targetBytes: 2 * 1024 ** 3,
      },
      coldStart: {
        wallSeconds: coldInfo.wallSeconds,
        targetSeconds: 5,
        internalFirstPreviewMs: round(coldInfo.internalFirstPreviewMs),
        note: coldInfo.note,
      },
      jint: {
        prepareScriptMs: round(r.c.prepareScriptMs),
        memoryProbe: r.c.memoryProbe,
        limits: r.c.limits,
        modes: {
          empty: {
            reuseP95Ms: round(reuse(empty)),
            newPreparedP95Ms: round(prepared(empty)),
            newExecuteP95Ms: round(execute(empty)),
          },
          rows120A4: {
            reuseP95Ms: round(reuse(a4)),
            newPreparedP95Ms: round(prepared(a4)),
            newExecuteP95Ms: round(execute(a4)),
          },
          rows120SinglePage: {
            reuseP95Ms: round(reuse(single)),
            newPreparedP95Ms: round(prepared(single)),
            newExecuteP95Ms: round(execute(single)),
          },
          gc: Object.fromEntries(['reuse', 'new-prepared', 'new-execute'].map((m) => [m, mode(single, m).gc])),
        },
        pipelineBreakdown: Object.fromEntries(
          r.p.cases.map((x) => [
            x.name,
            {
              engineCreateP95Ms: round(x.engineCreateMs.p95),
              scriptP95Ms: round(x.scriptMs.p95),
              layoutP95Ms: round(x.layoutMs.p95),
              parseP95Ms: round(x.parseMs.p95),
              renderP95Ms: round(x.renderMs.p95),
              encodeP95Ms: round(x.encodeMs.p95),
              gc: x.gc,
              allocatedBytes: x.allocatedBytes,
            },
          ]),
        ),
      },
    },
    checks,
    pass: Object.values(checks).every(Boolean),
  }
}

const report = {
  generatedAt: new Date().toISOString(),
  gate: 'F',
  targets: {
    emptyLayoutP95Ms: 600,
    rows120SinglePageLayoutP95Ms: 3000,
    render192P95Ms: 2000,
    previewP95Ms: 3000,
    concurrency2PeakBytes: 2 * 1024 ** 3,
    coldStartSeconds: 5,
  },
  scope: {
    httpHost: false,
    note: 'PoC 没有 Kestrel/HMAC/队列宿主；/preview 端到端在进程内测到“布局+反序列化+绘制+PNG编码”。HTTP 传输、鉴权、排队与缓存未计入。',
    enginePolicy: '每请求新建 Engine；PrepareScript 只解析一次，prepared AST 跨 Engine/线程复用。',
    concurrencyPolicy: '每个 worker 独立 Jint Engine、字体注册与绘制栈（比生产共享字体更保守）。',
  },
  platforms: {
    windows: platformReport(win, cold.windows),
    linux: platformReport(lin, cold.linux),
  },
  gateE: gateE
    ? {
        pass: gateE.gateE?.pass ?? null,
        checks: gateE.gateE?.checks ?? null,
        note: '见 poc/gate-e/out/gate-e-report.json；Linux 通过 WSL2 Ubuntu 26.04 运行，不是容器。',
      }
    : null,
  gateDStatus: {
    pass: false,
    pixel: '23/30 within Gate D thresholds (96dpi 11/15, 192dpi 12/15) — Node baseline vs C#',
    scan: '26/44 decoded on both platforms; case 31 QR/barcode cache collision — see README Gate D',
    note: 'Gate E/F 不会升级或掩盖 Gate D 的部分通过状态。',
  },
}
report.pass = Object.values(report.platforms).every((p) => p.pass)

fs.mkdirSync(outDir, { recursive: true })
const outFile = path.join(outDir, 'gate-f-report.json')
fs.writeFileSync(outFile, JSON.stringify(report, null, 2) + '\n')
console.log(
  `[gate-f] windows=${report.platforms.windows.pass ? 'PASS' : 'FAIL'} linux=${report.platforms.linux.pass ? 'PASS' : 'FAIL'} overall=${report.pass ? 'PASS' : 'FAIL'} -> ${outFile}`,
)
for (const [name, p] of Object.entries(report.platforms)) {
  const m = p.measurements
  console.log(
    `[gate-f] ${name}: empty=${m.emptyLayout.p95Ms}ms render192=${m.render192.p95Ms}ms previewWorst=${m.preview.worstP95Ms}ms concurrencyPeak=${m.concurrency2.peakMiB}MiB cold=${m.coldStart.wallSeconds}s`,
  )
}
process.exit(report.pass ? 0 : 1)

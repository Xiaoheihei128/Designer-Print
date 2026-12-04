/**
 * Gate A fail-closed 断言。
 *
 * 前置：
 *   1) node build.mjs --qr-stub deferred        → dist/layout.bundle.deferred.js
 *   2) GATE_A_BUNDLE=dist/layout.bundle.deferred.js \
 *      node node-oracle.mjs --cases out/cases-failclosed out/node-failclosed
 *   3) GATE_A_BUNDLE=... dotnet run --project ../JintGateA -- \
 *      --cases out/cases-failclosed out/csharp-failclosed
 *
 * 期望：两侧都在二维码无法同步取出时抛 ASYNC_BRIDGE_UNRESOLVED，而不是产出半成品。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const checks = [
  { label: 'node', file: path.join(here, 'out/node-failclosed/_summary.json') },
  { label: 'jint', file: path.join(here, 'out/csharp-failclosed/_summary.json') },
]

let failed = 0
for (const check of checks) {
  if (!fs.existsSync(check.file)) {
    console.error(`[failclosed] ${check.label}: missing ${check.file}`)
    failed++
    continue
  }
  const summary = JSON.parse(fs.readFileSync(check.file, 'utf8'))
  const rows = Array.isArray(summary) ? summary : []
  if (rows.length === 0) {
    console.error(`[failclosed] ${check.label}: empty summary`)
    failed++
    continue
  }
  for (const row of rows) {
    const error = String(row.error ?? row.Error ?? '')
    const okFlag = row.ok ?? row.Ok
    const ok = okFlag === false && error.includes('ASYNC_BRIDGE_UNRESOLVED')
    console.log(
      `[failclosed] ${ok ? 'PASS' : 'FAIL'} ${check.label} ${row.name ?? row.Name}: ${
        ok ? 'threw ASYNC_BRIDGE_UNRESOLVED' : `ok=${okFlag} error=${error.slice(0, 200)}`
      }`,
    )
    if (!ok) failed++
  }
}

if (failed > 0) {
  console.error(`[failclosed] ${failed} check(s) failed`)
  process.exit(1)
}
console.log('[failclosed] all checks passed')

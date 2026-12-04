/**
 * 只对本仓库（src / test / tools）做类型门禁。
 *
 * report-designer 的源码是以 Vite 构建为准的，`tsc --strict` 下存在一批
 * 预存错误（pagination-engine 的 `borders`、expression 的可选 Node 等）。
 * 那些不属于本项目的修复范围；这里把上游错误计数打印出来作为基线，只对
 * 本仓库自己的文件返回非零退出码。
 */
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const tsc = path.join(root, 'node_modules', 'typescript', 'bin', 'tsc')

const res = spawnSync(process.execPath, [tsc, '--noEmit'], {
  cwd: root,
  encoding: 'utf8',
  maxBuffer: 32 * 1024 * 1024,
})
const output = `${res.stdout ?? ''}${res.stderr ?? ''}`
const lines = output.split(/\r?\n/).filter((l) => /error TS\d+/.test(l))

const ours = lines.filter((l) => /^(src|test|tools)[\\/]/.test(l))
const upstream = lines.filter((l) => l.startsWith('..'))

if (ours.length > 0) {
  console.error(`本仓库类型错误 ${ours.length} 条：`)
  for (const l of ours) console.error(`  ${l}`)
  process.exit(1)
}

console.log(`✓ 本仓库类型检查通过（上游 report-designer 预存类型错误 ${upstream.length} 条，已忽略）`)

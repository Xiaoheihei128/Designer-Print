/**
 * 把 native-renderer 的 text-layout.ts 原样打包成 Node 可执行的 ESM。
 * Gate B 的 Node 侧断行算法必须与生产实现逐行一致，禁止手抄。
 */
import { build } from 'esbuild'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const entry = path.resolve(here, '../../../native-renderer/src/text-layout.ts')
const outfile = path.join(here, 'dist/text-layout.mjs')

await build({
  entryPoints: [entry],
  outfile,
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'es2022',
  logLevel: 'info',
})

console.log(`[gate-b] bundled ${outfile}`)

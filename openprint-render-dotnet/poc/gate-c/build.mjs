/**
 * Gate C bundle：与 Gate A 同一个同步边界，但码/二维码使用**真实库**
 * （Gate A 的 bwip/qrcode 是确定性桩，真实第三方库留到 Gate C/D）。
 *
 * - @bwip-js/generic：真实 ESM 实现，同步；
 * - qrcode：显式取 browser 构建（mainFields=browser），toString 走全局 Promise；
 *   sync-promise banner 让它在 Jint 中同步 resolved；
 * - dompurify/chartkit/mathkit：仍用桩（富文本/图表/公式在能力校验阶段拒绝）。
 */
import { build } from 'esbuild'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const designerSrc = path.resolve(here, '../../../report-designer/src')
const gateA = path.resolve(here, '../gate-a')
const stubs = path.join(gateA, 'stubs')

function argValue(flag, fallback) {
  const i = process.argv.indexOf(flag)
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : fallback
}

const outfile = path.resolve(argValue('--outfile', path.join(here, 'dist/layout.bundle.js')))
const target = argValue('--target', process.env.BUNDLE_TARGET ?? 'es2015')
const minify = process.env.BUNDLE_MINIFY === '1'

const stubMap = new Map([
  ['dompurify', path.join(stubs, 'dompurify.ts')],
  ['@op/core/chartkit', path.join(stubs, 'chartkit.ts')],
  ['@op/core/mathkit', path.join(stubs, 'mathkit.ts')],
])

const plugin = {
  name: 'openprint-gate-c-stubs',
  setup(b) {
    b.onResolve({ filter: /.*/ }, (args) => {
      const stub = stubMap.get(args.path)
      if (stub) return { path: stub }
      if (args.path === 'canvas' || args.path.startsWith('node:')) {
        return {
          errors: [{ text: `Node-only module is not allowed in the Jint bundle: ${args.path}` }],
        }
      }
      return null
    })
  },
}

const banner =
  fs.readFileSync(path.join(gateA, 'src/sync-promise.js'), 'utf8') +
  ';\n' +
  fs.readFileSync(path.join(here, 'src/textencoder-polyfill.js'), 'utf8')

await build({
  entryPoints: [path.join(gateA, 'src/entry.ts')],
  outfile,
  bundle: true,
  format: 'iife',
  globalName: 'OpenPrintLayoutRuntime',
  platform: 'neutral',
  // qrcode 的 package.json 用 "browser" 覆盖 Node 入口；neutral 平台默认不读 browser。
  mainFields: ['browser', 'module', 'main'],
  conditions: ['browser', 'import', 'default'],
  target,
  minify,
  sourcemap: false,
  legalComments: 'none',
  banner: { js: banner },
  logLevel: 'info',
  define: {
    'process.env.NODE_ENV': '"production"',
  },
  loader: {
    '.css': 'empty',
  },
  alias: {
    '@op': path.join(designerSrc, 'op'),
    '@': designerSrc,
    // 显式取 browser 构建：neutral 平台不会应用 qrcode 的 "browser" 字段映射。
    qrcode: path.join(designerSrc, '../node_modules/qrcode/lib/browser.js'),
  },
  plugins: [plugin],
})

const bytes = fs.statSync(outfile).size
console.log(`[gate-c] built ${outfile} (${bytes} bytes, target=${target})`)

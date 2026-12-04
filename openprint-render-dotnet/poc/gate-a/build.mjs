import { build } from 'esbuild'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const designerSrc = path.resolve(here, '../../../report-designer/src')
const stubs = path.join(here, 'stubs')
const qrStub = argValue('--qr-stub') ?? process.env.BUNDLE_QR_STUB ?? 'normal'
const outfile = path.resolve(
  here,
  argValue('--outfile') ??
    process.env.BUNDLE_OUTFILE ??
    (qrStub === 'deferred' ? 'dist/layout.bundle.deferred.js' : 'dist/layout.bundle.js'),
)
const target = argValue('--target') ?? process.env.BUNDLE_TARGET ?? 'es2015'
const minify = process.env.BUNDLE_MINIFY === '1'

const stubMap = new Map([
  ['@bwip-js/generic', path.join(stubs, 'bwip.ts')],
  ['qrcode', path.join(stubs, qrStub === 'deferred' ? 'qrcode-deferred.ts' : 'qrcode.ts')],
  ['dompurify', path.join(stubs, 'dompurify.ts')],
  ['@op/core/chartkit', path.join(stubs, 'chartkit.ts')],
  ['@op/core/mathkit', path.join(stubs, 'mathkit.ts')],
])

function argValue(flag) {
  const i = process.argv.indexOf(flag)
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : undefined
}

const deprecationPlugin = {
  name: 'openprint-gate-a-stubs',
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

const banner = fs.readFileSync(path.join(here, 'src/sync-promise.js'), 'utf8')

await build({
  entryPoints: [path.join(here, 'src/entry.ts')],
  outfile,
  bundle: true,
  format: 'iife',
  globalName: 'OpenPrintLayoutRuntime',
  platform: 'neutral',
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
  },
  plugins: [deprecationPlugin],
})

const bytes = fs.statSync(outfile).size
console.log(`[gate-a] built ${outfile} (${bytes} bytes, target=${target})`)

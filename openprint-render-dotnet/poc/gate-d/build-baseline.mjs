/**
 * Gate D Node 基线 bundle：native-renderer 的真实绘制模块 + 冻结 Noto 字体。
 *
 * 只替换 fonts.ts（node-canvas 无法用系统微软字体作为新基线），
 * page/controls/table/text-draw/images/measurer/text-layout 全部走生产源码。
 */
import { build } from 'esbuild'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import fs from 'node:fs'

const here = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(here, '../../..')
const designerSrc = path.join(repoRoot, 'report-designer/src')
const nativeSrc = path.join(repoRoot, 'native-renderer/src')
const notoFonts = path.join(here, 'src/noto-fonts.ts')

function argValue(flag, fallback) {
  const i = process.argv.indexOf(flag)
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : fallback
}

const outfile = path.resolve(argValue('--outfile', path.join(here, 'dist/baseline.cjs')))

const stubs = {
  'dompurify': path.join(repoRoot, 'openprint-render-dotnet/poc/gate-a/stubs/dompurify.ts'),
  '@op/core/chartkit': path.join(repoRoot, 'openprint-render-dotnet/poc/gate-a/stubs/chartkit.ts'),
  '@op/core/mathkit': path.join(repoRoot, 'openprint-render-dotnet/poc/gate-a/stubs/mathkit.ts'),
}

const plugin = {
  name: 'gate-d-baseline',
  setup(b) {
    // native-renderer/src 内所有 ./fonts / ../fonts → Noto shim（含 measurer / page / table / text-draw）。
    b.onResolve({ filter: /(^|\/)fonts$/ }, (args) => {
      const importer = args.importer.replace(/\\/g, '/')
      if (importer.startsWith(nativeSrc.replace(/\\/g, '/'))) return { path: notoFonts }
      return null
    })
    b.onResolve({ filter: /.*/ }, (args) => {
      const stub = stubs[args.path]
      if (stub) return { path: stub }
      return null
    })
  },
}

await build({
  entryPoints: [path.join(here, 'src/render-entry.ts')],
  outfile,
  bundle: true,
  format: 'cjs',
  platform: 'node',
  target: 'node18',
  sourcemap: false,
  legalComments: 'none',
  logLevel: 'info',
  external: ['canvas'],
  define: { 'process.env.NODE_ENV': '"production"' },
  loader: {
    '.css': 'empty',
    '.woff2': 'empty',
    '.woff': 'empty',
    '.ttf': 'empty',
    '.otf': 'empty',
  },
  alias: {
    '@op': path.join(designerSrc, 'op'),
    '@': designerSrc,
    '@native': nativeSrc,
  },
  plugins: [plugin],
})

console.log(`[gate-d] built ${outfile} (${fs.statSync(outfile).size} bytes)`)

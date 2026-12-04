// scripts/copy-css-to-fronts.mjs
//
// 把 dist-lib-designer/report-designer-designer.css 与 report-designer-designer.es.js
// 复制到前端工程的 public/ 目录,文件名 = openprint-designer.css / openprint-designer.es.js
// (避免与 antd 等业务资源重名)。
//
// 触发原因:
//   - ifms-openprint/index.mjs 之前用相对路径 re-export 真实 es.js / css,
//     vite dev 模式会走 @fs raw fs middleware,中文路径 + decodeURI 触发 URI malformed 500,
//     资源完全没生效 → OpenPrintDesigner 加载失败 / 图标不显示 / 按钮没反应。
//   - 复制到前端 public/ 后,index.mjs 改用绝对 URL('/openprint-designer.es.js'),
//     vite 不 transform 绝对路径,浏览器直接走 vite public middleware serve,绕开 raw fs。
//
// 调用:
//   - 由 report-designer/package.json 的 build:lib:designer 串接
//   - 也可手动 `node scripts/copy-css-to-fronts.mjs` 单跑
//   - 默认目标:Front/projects/front-main/public/ + Front/projects/front-main-erp/public/
//     + Front/projects/front-report/public/
//     (front-report 已撤接入,保留兼容)
//     (front-main es.js 走 workspace 包 ifms-openprint/dist/,但 css 走
//      <link rel="stylesheet" href="/openprint-designer.css">,所以 css 必须
//      同步到 front-main/public/ —— 2026-10-15 fix)

import { copyFileSync, mkdirSync, existsSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)
const projectRoot = resolve(__dirname, '..')

const SOURCE_CSS = resolve(
  projectRoot,
  'dist-lib-designer',
  'report-designer-designer.css'
)
const SOURCE_ESM = resolve(
  projectRoot,
  'dist-lib-designer',
  'report-designer-designer.es.js'
)
const TARGETS = [
  // 2026-10-15 fix: front-main 是 ifms-openprint 的宿主(es.js 走 workspace
  //   包,但 css 走 <link href="/openprint-designer.css">)
  {
    dir: resolve(projectRoot, '..', 'Front', 'projects', 'front-main', 'public'),
    css: 'openprint-designer.css',
    esm: 'openprint-designer.es.js',
  },
  // 另一宿主
  {
    dir: resolve(projectRoot, '..', 'Front', 'projects', 'front-main-erp', 'public'),
    css: 'openprint-designer.css',
    esm: 'openprint-designer.es.js',
  },
  // 旧接入点(已撤),保留兼容
  {
    dir: resolve(projectRoot, '..', 'Front', 'projects', 'front-report', 'public'),
    css: 'openprint-designer.css',
    esm: 'openprint-designer.es.js',
  },
  // Front1103 的分发包（宿主通过 `ifms-report-designer` 子路径引用）
  {
    dir: resolve(projectRoot, '..', 'Front1103', 'packages', 'ifms-report-designer', 'dist'),
    css: 'report-designer-designer.css',
    esm: 'report-designer-designer.es.js',
  },
]

function main() {
  if (!existsSync(SOURCE_CSS)) {
    console.error(`[copy-css] 跳过: 源 css 不存在 ${SOURCE_CSS}`)
    console.error('请先 `pnpm build:lib:designer`')
    process.exit(0)
  }
  if (!existsSync(SOURCE_ESM)) {
    console.error(`[copy-css] 跳过: 源 esm 不存在 ${SOURCE_ESM}`)
    process.exit(0)
  }

  for (const target of TARGETS) {
    if (!existsSync(target.dir)) {
      console.warn(`[copy-css] 跳过: 目标目录不存在 ${target.dir}`)
      continue
    }
    mkdirSync(target.dir, { recursive: true })
    copyFileSync(SOURCE_CSS, resolve(target.dir, target.css))
    copyFileSync(SOURCE_ESM, resolve(target.dir, target.esm))
    console.log(
      `[copy-css] ✓ ${resolve(target.dir, target.css)}\n[copy-css] ✓ ${resolve(target.dir, target.esm)}`
    )
  }
}

main()
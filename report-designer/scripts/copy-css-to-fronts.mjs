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
  resolve(projectRoot, '..', 'Front', 'projects', 'front-main', 'public'),
  // 另一宿主
  resolve(projectRoot, '..', 'Front', 'projects', 'front-main-erp', 'public'),
  // 旧接入点(已撤),保留兼容
  resolve(projectRoot, '..', 'Front', 'projects', 'front-report', 'public'),
]
const TARGET_FILENAME_CSS = 'openprint-designer.css'
const TARGET_FILENAME_ESM = 'openprint-designer.es.js'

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

  for (const targetDir of TARGETS) {
    if (!existsSync(targetDir)) {
      console.warn(`[copy-css] 跳过: 目标 public 不存在 ${targetDir}`)
      continue
    }
    mkdirSync(targetDir, { recursive: true })
    copyFileSync(SOURCE_CSS, resolve(targetDir, TARGET_FILENAME_CSS))
    copyFileSync(SOURCE_ESM, resolve(targetDir, TARGET_FILENAME_ESM))
    console.log(
      `[copy-css] ✓ ${resolve(targetDir, TARGET_FILENAME_CSS)}\n[copy-css] ✓ ${resolve(targetDir, TARGET_FILENAME_ESM)}`
    )
  }
}

main()
// scripts/copy-esm-to-ifms-openprint.mjs
//
// 把 `dist-lib-designer/report-designer-designer.es.js` 复制到
// `Front/packages/ifms-openprint/dist/`(ASCII 路径)。
//
// 触发原因:
//   宿主的 ifms-openprint/index.mjs 之前用相对路径 `../../../report-designer/...`
//   re-export es.js,但 `report-designer` 在中文路径下,vite dev 走
//   `/@fs/D:/工作目录/260817/...` raw fs middleware 会触发 `decodeURI("URI malformed")` → HTTP 500
//   es.js 加载失败 → OpenPrintDesigner 整组件 500,功能全无(用户看到的就是"表格空白/按钮没反应"等)。
//
//   把 es.js 复制到 ifms-openprint 包内 ASCII 子目录 dist/ 后,index.mjs 改成
//   `export * from "./dist/report-designer-designer.es.js"`(相对同包引用,
//   vite 走 node_modules 解析,不再经 raw fs),bug 绕开。
//
// 同步:由 package.json 的 `build:lib:designer` 链式调用,在 vite build 之后、
// post-merge-icons / copy-css-to-fronts 之后。

import { copyFileSync, mkdirSync, existsSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)
const projectRoot = resolve(__dirname, '..')

const SOURCE_ESM = resolve(
  projectRoot,
  'dist-lib-designer',
  'report-designer-designer.es.js'
)
const TARGET_DIR = resolve(
  projectRoot,
  '..',
  'Front',
  'packages',
  'ifms-openprint',
  'dist'
)
const TARGET_ESM = resolve(TARGET_DIR, 'report-designer-designer.es.js')

function main() {
  if (!existsSync(SOURCE_ESM)) {
    console.error(`[copy-esm] 跳过: 源 es.js 不存在 ${SOURCE_ESM}`)
    console.error('请先 `pnpm build:lib:designer`')
    process.exit(0)
  }
  mkdirSync(TARGET_DIR, { recursive: true })
  copyFileSync(SOURCE_ESM, TARGET_ESM)
  console.log(`[copy-esm] ✓ ${TARGET_ESM}`)
}

main()

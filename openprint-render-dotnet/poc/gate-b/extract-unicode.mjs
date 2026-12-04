/** 从 text-layout.ts 精确提取 Unicode 字符集，避免手抄错误。 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const src = fs.readFileSync(path.resolve(here, '../../../native-renderer/src/text-layout.ts'), 'utf8')
const lines = src.split(/\r?\n/)

const litRe = /'((?:\\.|[^'\\])*)'/g
function decodeLit(body) {
  // 只对源码里我们自己的字符串字面量求值
  return Function(`"use strict"; return '${body}'`)()
}
function lits(text) {
  const out = []
  let m
  litRe.lastIndex = 0
  while ((m = litRe.exec(text))) out.push(decodeLit(m[1]))
  return out
}
function cps(strs) {
  const seen = new Set()
  for (const s of strs) for (const c of s) seen.add(c.codePointAt(0))
  return [...seen]
    .sort((a, b) => a - b)
    .map((cp) => `U+${cp.toString(16).toUpperCase().padStart(4, '0')}`)
}

for (let i = 0; i < lines.length; i++) {
  const L = lines[i]
  const isBefore = L.includes('NO_BREAK_BEFORE = new Set')
  const isAfter = L.includes('NO_BREAK_AFTER = new Set')
  if (isBefore || isAfter) {
    let j = i
    let block = L
    while (!/\}\)\s*$/.test(lines[j]) && j < lines.length - 1) {
      j++
      block += `\n${lines[j]}`
    }
    const name = isBefore ? 'NO_BREAK_BEFORE' : 'NO_BREAK_AFTER'
    const all = lits(block)
    console.log(`${name}_CHARS ${JSON.stringify(all.join(''))}`)
    console.log(`${name}_CODEPOINTS ${cps(all).join(' ')}`)
  }
  if (L.includes('function isSpace')) {
    let j = i
    let block = L
    while (!/^\}/.test(lines[j]) && j < lines.length - 1) {
      j++
      block += `\n${lines[j]}`
    }
    const all = lits(block)
    console.log(`ISSPACE_CHARS ${JSON.stringify(all)}`)
    console.log(`ISSPACE_CODEPOINTS ${cps(all).join(' ')}`)
  }
  if (L.includes("kind: 'soft'")) {
    const block = lines.slice(Math.max(0, i - 4), i + 1).join('\n')
    const all = lits(block)
    console.log(`SOFT_BLOCK_CHARS ${JSON.stringify(all)}`)
    console.log(`SOFT_BLOCK_CODEPOINTS ${cps(all).join(' ')}`)
  }
}

// 直接扫描每行，报告所有非 ASCII 字符及其码点（用于核对）
const interesting = []
for (let i = 0; i < lines.length; i++) {
  for (const ch of lines[i]) {
    const cp = ch.codePointAt(0)
    if (cp > 0x7e && cp !== 0xfeff) interesting.push({ line: i + 1, cp })
  }
}
const byCp = new Map()
for (const { line, cp } of interesting) {
  if (!byCp.has(cp)) byCp.set(cp, [])
  byCp.get(cp).push(line)
}
console.log('--- non-ASCII codepoints used in text-layout.ts ---')
for (const [cp, ls] of [...byCp.entries()].sort((a, b) => a[0] - b[0])) {
  console.log(`U+${cp.toString(16).toUpperCase().padStart(4, '0')} lines=${[...new Set(ls)].join(',')}`)
}

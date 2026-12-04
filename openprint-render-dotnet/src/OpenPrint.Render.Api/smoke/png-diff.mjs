/**
 * 无依赖 PNG 解码 + 像素差统计（仅测试用）。
 * 支持 8-bit 灰度/RGB/RGBA、非隔行、filter 0..4。
 *
 * 用法：node smoke/png-diff.mjs <a.png> <b.png>
 */
import { readFileSync } from 'node:fs'
import { inflateSync } from 'node:zlib'

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

function decodePng(path) {
  const buf = readFileSync(path)
  if (!buf.subarray(0, 8).equals(PNG_SIG)) throw new Error(`${path}: not a PNG`)
  let offset = 8
  let ihdr = null
  const idat = []
  while (offset < buf.length) {
    const length = buf.readUInt32BE(offset)
    const type = buf.toString('ascii', offset + 4, offset + 8)
    const data = buf.subarray(offset + 8, offset + 8 + length)
    offset += 12 + length
    if (type === 'IHDR') {
      ihdr = {
        width: data.readUInt32BE(0),
        height: data.readUInt32BE(4),
        bitDepth: data[8],
        colorType: data[9],
        interlace: data[12],
      }
    } else if (type === 'IDAT') {
      idat.push(data)
    } else if (type === 'IEND') {
      break
    }
  }
  if (!ihdr) throw new Error(`${path}: missing IHDR`)
  if (ihdr.bitDepth !== 8) throw new Error(`${path}: unsupported bitDepth ${ihdr.bitDepth}`)
  if (ihdr.interlace !== 0) throw new Error(`${path}: interlaced PNG unsupported`)

  const channels = { 0: 1, 2: 3, 4: 2, 6: 4 }[ihdr.colorType]
  if (!channels) throw new Error(`${path}: unsupported colorType ${ihdr.colorType}`)
  const raw = inflateSync(Buffer.concat(idat))
  const stride = ihdr.width * channels
  const out = Buffer.alloc(stride * ihdr.height)
  let pos = 0
  for (let y = 0; y < ihdr.height; y++) {
    const filter = raw[pos++]
    const line = raw.subarray(pos, pos + stride)
    pos += stride
    const prev = y === 0 ? null : out.subarray((y - 1) * stride, y * stride)
    const target = out.subarray(y * stride, (y + 1) * stride)
    for (let i = 0; i < stride; i++) {
      const x = line[i]
      const a = i >= channels ? target[i - channels] : 0
      const b = prev ? prev[i] : 0
      const c = prev && i >= channels ? prev[i - channels] : 0
      let value
      switch (filter) {
        case 0: value = x; break
        case 1: value = x + a; break
        case 2: value = x + b; break
        case 3: value = x + ((a + b) >> 1); break
        case 4: {
          const p = a + b - c
          const pa = Math.abs(p - a)
          const pb = Math.abs(p - b)
          const pc = Math.abs(p - c)
          value = x + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)
          break
        }
        default: throw new Error(`${path}: unknown filter ${filter}`)
      }
      target[i] = value & 0xff
    }
  }
  return { ...ihdr, channels, pixels: out }
}

function diff(aPath, bPath) {
  const a = decodePng(aPath)
  const b = decodePng(bPath)
  if (a.width !== b.width || a.height !== b.height) {
    throw new Error(`size mismatch: ${a.width}x${a.height} vs ${b.width}x${b.height}`)
  }
  if (a.channels !== b.channels) throw new Error(`channel mismatch: ${a.channels} vs ${b.channels}`)

  const total = a.width * a.height
  let sum = 0
  let over32 = 0
  let over8 = 0
  let identical = 0
  let max = 0
  for (let i = 0; i < total; i++) {
    let maxChannel = 0
    for (let c = 0; c < a.channels; c++) {
      const d = Math.abs(a.pixels[i * a.channels + c] - b.pixels[i * a.channels + c])
      sum += d
      if (d > maxChannel) maxChannel = d
    }
    if (maxChannel > max) max = maxChannel
    if (maxChannel > 32) over32++
    if (maxChannel > 8) over8++
    if (maxChannel === 0) identical++
  }
  return {
    width: a.width,
    height: a.height,
    channels: a.channels,
    meanAbs: sum / (total * a.channels),
    maxChannelDiff: max,
    over32Pct: (100 * over32) / total,
    over8Pct: (100 * over8) / total,
    identicalPct: (100 * identical) / total,
  }
}

const [aPath, bPath] = process.argv.slice(2)
if (!aPath || !bPath) {
  console.error('用法: node smoke/png-diff.mjs <a.png> <b.png>')
  process.exit(2)
}
const result = diff(aPath, bPath)
console.log(JSON.stringify(result, null, 2))

// 跨平台比较只要求尺寸/结构一致，字形抗锯齿差异不计失败（计划 §2.6）。
// 需要门禁时显式给出阈值：PNG_DIFF_MAX_OVER32=5
const limit = process.env.PNG_DIFF_MAX_OVER32
if (limit !== undefined) {
  const max = Number(limit)
  if (!Number.isFinite(max)) {
    console.error(`PNG_DIFF_MAX_OVER32 必须是数字，实际为 ${limit}`)
    process.exit(2)
  }
  if (result.over32Pct > max) {
    console.error(`FAIL: 像素差 >32 占比 ${result.over32Pct.toFixed(2)}% 超过 ${max}% 阈值`)
    process.exit(1)
  }
}

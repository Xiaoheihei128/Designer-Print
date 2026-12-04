/**
 * Native text layout —— measurement and drawing share this exact function.
 *
 * Semantics replicated from the table CSS:
 *   white-space: pre-wrap; word-break: break-word; overflow-wrap: break-word;
 *   font-size: <pt>; line-height: <factor>; letter-spacing: <pt>;
 *
 * The line breaker is deliberately self-contained: every break decision is made
 * from the same Canvas2D advance widths that the renderer uses to draw, so the
 * native measurement and the native painting cannot drift apart.
 */

export interface TextLayoutOptions {
  /** font size in CSS px (96dpi) */
  fontPx: number
  /** resolved canvas font-family chain */
  fontFamily: string
  fontWeight: 'normal' | 'bold'
  lineHeight: number
  /** letter spacing in CSS px */
  letterSpacingPx?: number
  /** available width in CSS px; Infinity = no wrapping */
  widthPx: number
  /** false mirrors `white-space: pre` (explicit newlines only) */
  wrap: boolean
}

export interface TextLine {
  text: string
  widthPx: number
  /** true when the line came from an explicit newline / is empty */
  hard?: boolean
}

export interface TextLayout {
  lines: TextLine[]
  /** total height in CSS px = lines.length * fontPx * lineHeight */
  heightPx: number
  /** true when at least one word had to be split mid-word */
  brokeWord: boolean
}

type TokenKind = 'word' | 'space' | 'cjk' | 'hard' | 'soft'
interface Token {
  text: string
  kind: TokenKind
}

const EPS = 1e-6

function isCjk(cp: number): boolean {
  return (
    (cp >= 0x1100 && cp <= 0x11ff) ||
    (cp >= 0x2e80 && cp <= 0x9fff) ||
    (cp >= 0xa960 && cp <= 0xa97f) ||
    (cp >= 0xac00 && cp <= 0xd7af) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe10 && cp <= 0xfe1f) ||
    (cp >= 0xfe30 && cp <= 0xfe6f) ||
    (cp >= 0xff00 && cp <= 0xffef) ||
    (cp >= 0x1f300 && cp <= 0x1faff) ||
    (cp >= 0x20000 && cp <= 0x3ffff)
  )
}

/** closing punctuation must not start a line */
const NO_BREAK_BEFORE = new Set(
  Array.from('，。、；：？！）】》」』〕〉〗〙〞”’"' + ',.;:!?)]}%‰℃'),
)
/** opening punctuation must not end a line */
const NO_BREAK_AFTER = new Set(
  Array.from('（【《「『〔〈（［｛“‘"' + '([{'),
)

const graphemeSegmenter =
  typeof Intl !== 'undefined' && 'Segmenter' in Intl
    ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    : null

export function graphemes(text: string): string[] {
  if (graphemeSegmenter) {
    return Array.from(graphemeSegmenter.segment(text), (s) => s.segment)
  }
  return Array.from(text)
}

function isSpace(ch: string): boolean {
  return ch === ' ' || ch === '\t' || ch === '　' || ch === ' '
}

/** Tokenize into break-opportunity units. */
function tokenize(text: string): Token[] {
  const out: Token[] = []
  let word = ''
  let pendingOpen = '' // opening punctuation waiting for its follower

  const flushWord = () => {
    if (!word) return
    if (pendingOpen) {
      word = pendingOpen + word
      pendingOpen = ''
    }
    out.push({ text: word, kind: 'word' })
    word = ''
  }

  /** CJK / CJK punctuation: each grapheme is its own break unit (with glue rules) */
  const pushCjkUnit = (ch: string) => {
    flushWord()
    // opening punctuation must not end a line → glue to the next unit
    if (NO_BREAK_AFTER.has(ch)) {
      pendingOpen += ch
      return
    }
    let unit = ch
    if (pendingOpen) {
      unit = pendingOpen + unit
      pendingOpen = ''
    }
    // closing punctuation binds to the previous unit (never starts a line)
    if (NO_BREAK_BEFORE.has(ch) && out.length > 0) {
      const prev = out[out.length - 1]!
      if (prev.kind !== 'hard') {
        prev.text += unit
        return
      }
    }
    out.push({ text: unit, kind: 'cjk' })
  }

  const gs = graphemes(text)
  for (let i = 0; i < gs.length; i++) {
    const g = gs[i]!
    // explicit newlines
    if (g === '\n' || g === '\r\n' || g === '\r') {
      flushWord()
      out.push({ text: '', kind: 'hard' })
      pendingOpen = ''
      continue
    }
    // zero-width space = soft break opportunity
    if (g === '​') {
      flushWord()
      out.push({ text: '', kind: 'soft' })
      continue
    }
    if (isSpace(g)) {
      flushWord()
      const prev = out[out.length - 1]
      if (prev && prev.kind === 'space') prev.text += g
      else out.push({ text: g, kind: 'space' })
      continue
    }
    const cp = g.codePointAt(0) ?? 0
    if (isCjk(cp)) {
      pushCjkUnit(g)
      continue
    }
    // Latin / digit / symbol run. 与 Chrome 实测一致（见 diag2-oracle 实验）：
    // - `.` `,` `:` `]` `)` `/` 都不产生断点；整串作为一个 word，
    //   超出行宽时由 overflow-wrap 逐字素切分（URL 也按此填充）。
    // - 只有 `-` 之后是断点（连字符换行），即使后面是数字。
    word += g
    if (g === '-') flushWord()
  }
  flushWord()
  if (pendingOpen) out.push({ text: pendingOpen, kind: 'word' })
  return out
}

interface MeasureCtx {
  measure: (text: string) => number
  widthPx: number
  letterSpacingPx: number
}

/** longest prefix of `text` that fits in `avail`, at least one grapheme */
function splitToFit(text: string, avail: number, m: MeasureCtx): [string, string] {
  const gs = graphemes(text)
  if (gs.length <= 1) return [text, '']
  let lo = 1
  let hi = gs.length
  let best = 1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    const prefix = gs.slice(0, mid).join('')
    if (m.measure(prefix) <= avail + EPS) {
      best = mid
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }
  return [gs.slice(0, best).join(''), gs.slice(best).join('')]
}

/**
 * Greedy CSS-like wrapper.
 * - spaces are preserved and hang at line end (pre-wrap)
 * - CJK breaks between ideographs
 * - Latin words stay together unless wider than the line (word-break: break-word)
 */
function wrapTokens(tokens: Token[], m: MeasureCtx): { lines: TextLine[]; brokeWord: boolean } {
  const avail = m.widthPx
  const lines: TextLine[] = []
  let line = ''
  let brokeWord = false

  const flush = (hard = false) => {
    lines.push({ text: line, widthPx: line ? m.measure(line) : 0, hard: hard || line === '' })
    line = ''
  }

  const appendPiece = (piece: string) => {
    if (!piece) return
    // CSS overflow-wrap: 单词放不下时先整体移行；只有「单独占一行仍放不下」
    // 才逐字素切分填满整行。不要在上一行剩余宽度里切（Chrome 实测如此）。
    if (line !== '' && m.measure(line + piece) > avail + EPS) flush()
    if (line === '' && m.measure(piece) > avail + EPS) {
      // the piece itself is wider than the available width: split it
      let rest = piece
      while (rest && m.measure(rest) > avail + EPS) {
        const [head, tail] = splitToFit(rest, avail, m)
        brokeWord = true
        lines.push({ text: head, widthPx: m.measure(head) })
        rest = tail
      }
      line = rest
      return
    }
    line += piece
  }

  for (const t of tokens) {
    if (t.kind === 'hard') {
      flush(true)
      continue
    }
    if (t.kind === 'soft') {
      if (line !== '') flush()
      continue
    }
    if (t.kind === 'space') {
      // pre-wrap: spaces never force a break by themselves; the next token does.
      line += t.text
      continue
    }
    appendPiece(t.text)
  }
  flush()
  return { lines, brokeWord }
}

/**
 * Layout text into lines. This is the single source of truth for both
 * measurement and painting.
 */
export function layoutText(
  text: string,
  options: TextLayoutOptions,
  measureText: (text: string, fontPx: number, weight: string, family: string) => number,
): TextLayout {
  const fontPx = options.fontPx
  const weight = options.fontWeight
  const family = options.fontFamily
  const letterSpacingPx = options.letterSpacingPx ?? 0

  const measure = (s: string): number => {
    if (!s) return 0
    const base = measureText(s, fontPx, weight, family)
    if (letterSpacingPx === 0) return base
    return base + letterSpacingPx * Math.max(0, graphemes(s).length - 1)
  }

  if (!options.wrap || !Number.isFinite(options.widthPx) || options.widthPx <= 0) {
    // white-space: pre — only explicit newlines
    const parts = text.split(/\r\n|\r|\n/)
    const lines = parts.map((p) => ({
      text: p,
      widthPx: measure(p),
      hard: p === '',
    }))
    return {
      lines,
      heightPx: lines.length * fontPx * options.lineHeight,
      brokeWord: false,
    }
  }

  const tokens = tokenize(text)
  const { lines, brokeWord } = wrapTokens(tokens, {
    measure,
    widthPx: options.widthPx,
    letterSpacingPx,
  })
  return {
    lines,
    heightPx: lines.length * fontPx * options.lineHeight,
    brokeWord,
  }
}

/** Visible glyph count helper for renderers that draw letter-spaced text. */
export function glyphAdvance(
  text: string,
  measure: (s: string) => number,
  letterSpacingPx: number,
): number {
  return measure(text) + letterSpacingPx * Math.max(0, graphemes(text).length - 1)
}

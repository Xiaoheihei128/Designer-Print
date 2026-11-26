using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;

namespace GateB;

public sealed record TextLayoutOptions(
    double FontPx,
    string FontFamily,
    string FontWeight,
    double LineHeight,
    double LetterSpacingPx,
    double WidthPx,
    bool Wrap);

public sealed class TextLine
{
    public required string Text { get; init; }
    public double WidthPx { get; init; }
    public bool Hard { get; init; }
}

public sealed class TextLayoutResult
{
    public List<TextLine> Lines { get; init; } = new();
    public double HeightPx { get; set; }
    public bool BrokeWord { get; set; }
}

public delegate double MeasureTextFn(string text, double fontPx, string weight, string family);

/// <summary>
/// 逐行移植自 native-renderer/src/text-layout.ts。
/// 任何行为变化都必须先在 TS 侧修改，再同步本文件；两侧由 Gate B 语料对照。
/// </summary>
public static class TextLayout
{
    private const double Eps = 1e-6;

    private static readonly HashSet<string> NoBreakBefore = new(UnicodeTables.NoBreakBefore, StringComparer.Ordinal);
    private static readonly HashSet<string> NoBreakAfter = new(UnicodeTables.NoBreakAfter, StringComparer.Ordinal);
    private static readonly HashSet<string> Spaces = new(UnicodeTables.Spaces, StringComparer.Ordinal);

    private enum TokenKind
    {
        Word,
        Space,
        Cjk,
        Hard,
        Soft,
    }

    private sealed class Token
    {
        public Token(string text, TokenKind kind)
        {
            Text = text;
            Kind = kind;
        }

        public string Text { get; set; }
        public TokenKind Kind { get; }
    }

    /// <summary>UAX#29 grapheme clusters, mirroring Intl.Segmenter(granularity:'grapheme').</summary>
    public static List<string> Graphemes(string text)
    {
        var list = new List<string>(text.Length);
        var enumerator = StringInfo.GetTextElementEnumerator(text);
        while (enumerator.MoveNext()) list.Add((string)enumerator.Current!);
        return list;
    }

    private static bool IsCjk(int cp)
    {
        foreach (var (lo, hi) in UnicodeTables.CjkRanges)
        {
            if (cp >= lo && cp <= hi) return true;
        }
        return false;
    }

    private static bool IsSpace(string ch) => Spaces.Contains(ch);

    private static int CodePointAt(string grapheme)
    {
        if (grapheme.Length == 0) return 0;
        if (char.IsHighSurrogate(grapheme[0]) && grapheme.Length > 1 && char.IsLowSurrogate(grapheme[1]))
        {
            return char.ConvertToUtf32(grapheme[0], grapheme[1]);
        }
        return grapheme[0];
    }

    /// <summary>Tokenize into break-opportunity units (port of tokenize()).</summary>
    private static List<Token> Tokenize(string text)
    {
        var output = new List<Token>();
        var word = new StringBuilder();
        var pendingOpen = new StringBuilder();

        void FlushWord()
        {
            if (word.Length == 0) return;
            if (pendingOpen.Length > 0)
            {
                word.Insert(0, pendingOpen.ToString());
                pendingOpen.Clear();
            }
            output.Add(new Token(word.ToString(), TokenKind.Word));
            word.Clear();
        }

        void PushCjkUnit(string ch)
        {
            FlushWord();
            if (NoBreakAfter.Contains(ch))
            {
                pendingOpen.Append(ch);
                return;
            }
            var unit = ch;
            if (pendingOpen.Length > 0)
            {
                unit = pendingOpen + unit;
                pendingOpen.Clear();
            }
            if (NoBreakBefore.Contains(ch) && output.Count > 0)
            {
                var prev = output[^1];
                if (prev.Kind != TokenKind.Hard)
                {
                    prev.Text += unit;
                    return;
                }
            }
            output.Add(new Token(unit, TokenKind.Cjk));
        }

        foreach (var g in Graphemes(text))
        {
            if (g == "\n" || g == "\r\n" || g == "\r")
            {
                FlushWord();
                output.Add(new Token("", TokenKind.Hard));
                pendingOpen.Clear();
                continue;
            }
            if (g.Length == 1 && g[0] == UnicodeTables.SoftBreak)
            {
                FlushWord();
                output.Add(new Token("", TokenKind.Soft));
                continue;
            }
            if (IsSpace(g))
            {
                FlushWord();
                if (output.Count > 0 && output[^1].Kind == TokenKind.Space)
                {
                    output[^1].Text += g;
                }
                else
                {
                    output.Add(new Token(g, TokenKind.Space));
                }
                continue;
            }
            var cp = CodePointAt(g);
            if (IsCjk(cp))
            {
                PushCjkUnit(g);
                continue;
            }
            word.Append(g);
            if (g == "-") FlushWord();
        }
        FlushWord();
        if (pendingOpen.Length > 0) output.Add(new Token(pendingOpen.ToString(), TokenKind.Word));
        return output;
    }

    private sealed class MeasureContext
    {
        public required Func<string, double> Measure { get; init; }
        public required double WidthPx { get; init; }
    }

    /// <summary>Longest prefix of text that fits in avail, at least one grapheme.</summary>
    private static (string Head, string Tail) SplitToFit(string text, double avail, MeasureContext m)
    {
        var gs = Graphemes(text);
        if (gs.Count <= 1) return (text, "");

        var lo = 1;
        var hi = gs.Count;
        var best = 1;
        while (lo <= hi)
        {
            var mid = (lo + hi) >> 1;
            var prefix = string.Concat(gs.Take(mid));
            if (m.Measure(prefix) <= avail + Eps)
            {
                best = mid;
                lo = mid + 1;
            }
            else
            {
                hi = mid - 1;
            }
        }
        return (string.Concat(gs.Take(best)), string.Concat(gs.Skip(best)));
    }

    private static (List<TextLine> Lines, bool BrokeWord) WrapTokens(List<Token> tokens, MeasureContext m)
    {
        var avail = m.WidthPx;
        var lines = new List<TextLine>();
        var line = "";
        var brokeWord = false;

        void Flush(bool hard = false)
        {
            lines.Add(new TextLine
            {
                Text = line,
                WidthPx = line.Length > 0 ? m.Measure(line) : 0,
                Hard = hard || line.Length == 0,
            });
            line = "";
        }

        void AppendPiece(string piece)
        {
            if (piece.Length == 0) return;
            // CSS overflow-wrap: 单词放不下时先整体移行；只有「单独占一行仍放不下」
            // 才逐字素切分填满整行（与 Chrome 实测一致，见 text-layout.ts）。
            if (line.Length > 0 && m.Measure(line + piece) > avail + Eps) Flush();
            if (line.Length == 0 && m.Measure(piece) > avail + Eps)
            {
                var rest = piece;
                while (rest.Length > 0 && m.Measure(rest) > avail + Eps)
                {
                    var (head, tail) = SplitToFit(rest, avail, m);
                    brokeWord = true;
                    lines.Add(new TextLine { Text = head, WidthPx = m.Measure(head) });
                    rest = tail;
                }
                line = rest;
                return;
            }
            line += piece;
        }

        foreach (var t in tokens)
        {
            switch (t.Kind)
            {
                case TokenKind.Hard:
                    Flush(true);
                    break;
                case TokenKind.Soft:
                    if (line.Length > 0) Flush();
                    break;
                case TokenKind.Space:
                    line += t.Text;
                    break;
                default:
                    AppendPiece(t.Text);
                    break;
            }
        }
        Flush();
        return (lines, brokeWord);
    }

    /// <summary>Layout text into lines (port of layoutText()).</summary>
    public static TextLayoutResult Layout(string text, TextLayoutOptions options, MeasureTextFn measureText)
    {
        var fontPx = options.FontPx;
        var weight = options.FontWeight;
        var family = options.FontFamily;
        var letterSpacingPx = options.LetterSpacingPx;

        double Measure(string s)
        {
            if (s.Length == 0) return 0;
            var baseWidth = measureText(s, fontPx, weight, family);
            if (letterSpacingPx == 0) return baseWidth;
            return baseWidth + letterSpacingPx * Math.Max(0, Graphemes(s).Count - 1);
        }

        if (!options.Wrap || !double.IsFinite(options.WidthPx) || options.WidthPx <= 0)
        {
            // white-space: pre — only explicit newlines
            var parts = Regex.Split(text, "\r\n|\r|\n");
            var preLines = parts.Select(p => new TextLine
            {
                Text = p,
                WidthPx = Measure(p),
                Hard = p.Length == 0,
            }).ToList();
            return new TextLayoutResult
            {
                Lines = preLines,
                HeightPx = preLines.Count * fontPx * options.LineHeight,
                BrokeWord = false,
            };
        }

        var tokens = Tokenize(text);
        var (lines, brokeWord) = WrapTokens(tokens, new MeasureContext
        {
            Measure = Measure,
            WidthPx = options.WidthPx,
        });
        return new TextLayoutResult
        {
            Lines = lines,
            HeightPx = lines.Count * fontPx * options.LineHeight,
            BrokeWord = brokeWord,
        };
    }
}

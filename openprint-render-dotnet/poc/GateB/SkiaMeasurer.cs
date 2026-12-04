using System.Globalization;
using System.Security.Cryptography;
using SkiaSharp;
using SkiaSharp.HarfBuzz;

namespace GateB;

/// <summary>
/// SkiaSharp + HarfBuzz 字体度量。字体文件显式加载，不使用系统字体目录。
///
/// 度量契约（与 Node oracle 的 rawMeasure 一一对应）：
///   - 使用 HarfBuzz shaping（GPOS kerning、mark positioning），而不是朴素 advance 累加；
///   - 制表符 U+0009 归一化为单个空格（CSS white-space 折叠语义），测量与绘制必须一致；
///   - default-ignorable 字符（ZWSP/ZWNJ/ZWJ/BOM/SHY/变体选择符）由 HarfBuzz 给零宽；
///   - 字形回退链仅在冻结字体集合内：选定字重 → 同族 regular → 另一族 → 其余冻结字体；
///     全部缺失时使用选定字体的 .notdef，并由上层覆盖审计拒绝该模板（不引入系统字体）。
/// </summary>
public sealed class SkiaMeasurer : IDisposable
{
    public sealed record FontFile(string File, string Family, string Weight, long Bytes, string Sha256);

    private readonly Dictionary<(string Family, string Weight), SKTypeface> _typefaces = new();
    private readonly Dictionary<(string Family, string Weight, double Px, SKFontHinting Hinting, bool Subpixel), SKFont> _fonts = new();
    private readonly Dictionary<(string Family, string Weight, double Px, bool Hinted, SKFontHinting Hinting), SKFont> _probeFonts = new();
    private readonly Dictionary<(string Family, string Weight), SKShaper> _shapers = new();
    private readonly Dictionary<(string Family, string Weight), List<(string Family, string Weight)>> _chains = new();
    private readonly Dictionary<(string Family, string Weight, int Codepoint), bool> _coverage = new();

    public string FontDir { get; }
    public List<FontFile> Loaded { get; } = new();
    public List<string> Missing { get; } = new();

    public const string SansFamily = "Noto Sans CJK SC";
    public const string SerifFamily = "Noto Serif CJK SC";

    public SkiaMeasurer(string fontDir)
    {
        FontDir = Path.GetFullPath(fontDir);
        Load("NotoSansCJKsc-Regular.otf", SansFamily, "normal");
        Load("NotoSansCJKsc-Bold.otf", SansFamily, "bold");
        Load("NotoSerifCJKsc-Regular.otf", SerifFamily, "normal");
        Load("NotoSerifCJKsc-Bold.otf", SerifFamily, "bold");
        if (Loaded.Count == 0)
        {
            throw new InvalidOperationException($"no font files loaded from {FontDir}");
        }
    }

    private bool Load(string file, string family, string weight)
    {
        var path = Path.Combine(FontDir, file);
        if (!File.Exists(path))
        {
            Missing.Add(file);
            return false;
        }
        var typeface = SKTypeface.FromFile(path, 0);
        if (typeface is null)
        {
            throw new InvalidOperationException($"SKTypeface.FromFile failed: {path}");
        }
        _typefaces[(family, weight)] = typeface;
        var bytes = File.ReadAllBytes(path);
        Loaded.Add(new FontFile(
            file,
            family,
            weight,
            bytes.LongLength,
            Convert.ToHexString(SHA256.HashData(bytes)).ToLowerInvariant()));
        return true;
    }

    public bool Has(string family, string weight) => _typefaces.ContainsKey((family, weight));

    /// <summary>与 poc/gate-b/node-measure.mjs 的 familyFor() 保持一致。</summary>
    public (string Family, string Weight, bool Substituted) Resolve(string familyKey, string weight)
    {
        var name = familyKey == "serif" ? SerifFamily : SansFamily;
        if (Has(name, weight)) return (name, weight, false);
        if (Has(name, "normal")) return (name, "normal", true);
        var fallbackWeight = Has(SansFamily, weight) ? weight : "normal";
        return (SansFamily, fallbackWeight, true);
    }

    /// <summary>
    /// 取绘制/度量字体。默认 unhinted（Gate B/C 布局基线）；Gate D 绘制用 Slight
    /// 复刻 Node 侧 fontconfig 的 hintslight（只做纵向 hinting），见 Gate D README。
    /// </summary>
    public SKFont GetFont(string family, string weight, double fontPx, SKFontHinting hinting = SKFontHinting.None, bool subpixel = true)
    {
        var key = (family, weight, fontPx, hinting, subpixel);
        if (_fonts.TryGetValue(key, out var cached)) return cached;
        if (!_typefaces.TryGetValue((family, weight), out var typeface))
        {
            throw new InvalidOperationException($"font not loaded: {family}/{weight}");
        }
        var font = new SKFont(typeface, (float)fontPx)
        {
            Hinting = hinting,
            Subpixel = subpixel,
            Edging = SKFontEdging.Antialias,
            LinearMetrics = true,
            BaselineSnap = false,
        };
        _fonts[key] = font;
        return font;
    }

    private SKShaper GetShaper(string family, string weight)
    {
        if (_shapers.TryGetValue((family, weight), out var cached)) return cached;
        var shaper = new SKShaper(_typefaces[(family, weight)]);
        _shapers[(family, weight)] = shaper;
        return shaper;
    }

    /// <summary>
    /// CSS px (96dpi) 下的 advance width。
    /// 先按 Unicode script 分段（Han vs 其他），再在段内做覆盖回退：
    /// Pango 按 script 分段 shaping，混排文本若整串一次性 shaping 会被 Han 脚本影响，
    /// 数字/拉丁会切换到 CJK 比例字形（例如 Noto CJK 的 17–23 号字形），与 Pango 不一致。
    /// </summary>
    public double Measure(string text, double fontPx, string weight, string family)
    {
        if (text.Length == 0) return 0;
        var normalized = NormalizeForMeasure(text);
        var total = 0d;
        foreach (var scriptRun in SplitByScript(normalized))
        {
            foreach (var run in SplitByCoverage(scriptRun, family, weight))
            {
                total += ShapeWidth(run.Text, run.Family, run.Weight, fontPx);
            }
        }
        return total;
    }

    private double ShapeWidth(string text, string family, string weight, double fontPx)
    {
        var font = GetFont(family, weight, fontPx);
        var shaper = GetShaper(family, weight);
        var shaped = shaper.Shape(text, font);
        return shaped.Width;
    }

    /// <summary>
    /// Gate D 绘制入口：与 Measure 完全相同的 script/覆盖率分段与 shaping，
    /// 保证「量什么就画什么」。返回本次绘制的 advance 宽度（CSS px 单位）。
    /// </summary>
    public double DrawShapedText(
        SKCanvas canvas,
        string text,
        double fontPx,
        string weight,
        string family,
        SKPaint paint,
        double x,
        double y,
        SKFontHinting hinting = SKFontHinting.None,
        bool subpixel = true)
    {
        if (string.IsNullOrEmpty(text)) return 0;
        var normalized = NormalizeForMeasure(text);
        var penX = x;
        foreach (var scriptRun in SplitByScript(normalized))
        {
            foreach (var run in SplitByCoverage(scriptRun, family, weight))
            {
                var font = GetFont(run.Family, run.Weight, fontPx, hinting, subpixel);
                var shaper = GetShaper(run.Family, run.Weight);
                var shaped = shaper.Shape(run.Text, font);
                if (shaped.Codepoints.Length > 0)
                {
                    using var builder = new SKTextBlobBuilder();
                    var buffer = builder.AllocatePositionedRun(font, shaped.Codepoints.Length);
                    var glyphs = buffer.Glyphs;
                    var positions = buffer.Positions;
                    for (var i = 0; i < shaped.Codepoints.Length; i++)
                    {
                        glyphs[i] = (ushort)shaped.Codepoints[i];
                        positions[i] = new SKPoint(
                            (float)(penX + shaped.Points[i].X),
                            (float)(y + shaped.Points[i].Y));
                    }
                    using var blob = builder.Build();
                    if (blob is not null) canvas.DrawText(blob, 0, 0, paint);
                }
                penX += shaped.Width;
            }
        }
        return penX - x;
    }

    /// <summary>绘制端的行盒度量（与 node-canvas fontBoundingBoxAscent/Descent 同一字体元数据）。</summary>
    public (double Ascent, double Descent) VerticalMetrics(string family, string weight, double fontPx)
    {
        var font = GetFont(family, weight, fontPx);
        var metrics = font.Metrics;
        var ascent = -metrics.Ascent;
        var descent = metrics.Descent;
        if (ascent <= 0 && descent <= 0) return (fontPx * 0.8, fontPx * 0.2);
        return (ascent, descent);
    }

    private SKFont GetProbeFont(string family, string weight, double fontPx, bool hinted) =>
        GetProbeFont(family, weight, fontPx, hinted ? SKFontHinting.Full : SKFontHinting.None);

    private SKFont GetProbeFont(string family, string weight, double fontPx, SKFontHinting hinting)
    {
        var hinted = hinting == SKFontHinting.Full;
        var key = (family, weight, fontPx, hinted, hinting);
        if (_probeFonts.TryGetValue(key, out var cached)) return cached;
        var font = new SKFont(_typefaces[(family, weight)], (float)fontPx)
        {
            Hinting = hinting,
            Subpixel = !hinted,
            Edging = SKFontEdging.Antialias,
            LinearMetrics = !hinted,
            BaselineSnap = false,
        };
        _probeFonts[key] = font;
        return font;
    }

    /// <summary>
    /// 字符串墨迹包围盒（相对 alphabetic 基线，设备 px）。
    /// node-canvas 3.x 的 actualBoundingBox* 走 Pango ink extents（FreeType hinting，整数像素）；
    /// 这里给出 unhinted/hinted 两组值，供 Gate D 校准。
    /// </summary>
    public (double Ascent, double Descent) InkMetrics(
        string text,
        string family,
        string weight,
        double fontPx,
        bool hinted = false) =>
        InkMetrics(text, family, weight, fontPx, hinted ? SKFontHinting.Full : SKFontHinting.None);

    public (double Ascent, double Descent) InkMetrics(
        string text,
        string family,
        string weight,
        double fontPx,
        SKFontHinting hinting)
    {
        if (string.IsNullOrEmpty(text)) return (0, 0);
        var top = 0.0;
        var bottom = 0.0;
        foreach (var scriptRun in SplitByScript(NormalizeForMeasure(text)))
        {
            foreach (var run in SplitByCoverage(scriptRun, family, weight))
            {
                var runFont = GetProbeFont(run.Family, run.Weight, fontPx, hinting);
                runFont.MeasureText(run.Text, out var bounds, null);
                if (bounds.Top < top) top = bounds.Top;
                if (bounds.Bottom > bottom) bottom = bounds.Bottom;
            }
        }
        return (-top, bottom);
    }

    /// <summary>制表符 → 单空格（CSS 折叠语义）；其余字符原样。测量与绘制必须同一规则。</summary>
    public static string NormalizeForMeasure(string text) =>
        text.IndexOf('\t') >= 0 ? text.Replace('\t', ' ') : text;

    private enum ScriptKind
    {
        Common,
        Han,
        Other,
    }

    private static bool IsHan(int cp) =>
        (cp >= 0x2E80 && cp <= 0x2FFF) ||       // CJK radicals / Kangxi
        (cp >= 0x3005 && cp <= 0x3007) ||       // 々〆〇
        (cp >= 0x3021 && cp <= 0x3029) ||       // Hangzhou numerals
        (cp >= 0x3040 && cp <= 0x30FF) ||       // Hiragana / Katakana
        (cp >= 0x3100 && cp <= 0x312F) ||       // Bopomofo
        (cp >= 0x3130 && cp <= 0x318F) ||       // Hangul compatibility jamo
        (cp >= 0x31A0 && cp <= 0x31BF) ||       // Bopomofo extended
        (cp >= 0x31C0 && cp <= 0x31EF) ||       // CJK strokes
        (cp >= 0x31F0 && cp <= 0x31FF) ||       // Katakana phonetic extensions
        (cp >= 0x3400 && cp <= 0x4DBF) ||       // CJK ext A
        (cp >= 0x4E00 && cp <= 0x9FFF) ||       // CJK unified
        (cp >= 0xA960 && cp <= 0xA97F) ||       // Hangul jamo ext A
        (cp >= 0xAC00 && cp <= 0xD7AF) ||       // Hangul syllables
        (cp >= 0xF900 && cp <= 0xFAFF) ||       // CJK compatibility ideographs
        (cp >= 0x20000 && cp <= 0x3FFFF);       // CJK ext B+

    /// <summary>强脚本字符（字母/数字）；标点、空格、符号、组合标记归为 Common，随相邻脚本段。</summary>
    private static bool IsStrong(int cp)
    {
        var cat = CharUnicodeInfo.GetUnicodeCategory(cp);
        return cat is UnicodeCategory.UppercaseLetter
            or UnicodeCategory.LowercaseLetter
            or UnicodeCategory.TitlecaseLetter
            or UnicodeCategory.ModifierLetter
            or UnicodeCategory.OtherLetter
            or UnicodeCategory.DecimalDigitNumber
            or UnicodeCategory.LetterNumber
            or UnicodeCategory.OtherNumber;
    }

    private static ScriptKind ClassifyGrapheme(string grapheme)
    {
        foreach (var cp in CodePoints(grapheme))
        {
            if (IsDefaultIgnorable(cp) || IsStructural(cp)) continue;
            if (IsHan(cp)) return ScriptKind.Han;
            return IsStrong(cp) ? ScriptKind.Other : ScriptKind.Common;
        }
        return ScriptKind.Common;
    }

    /// <summary>行分隔符不参与字形覆盖（由布局层切行，不绘制）。</summary>
    private static bool IsStructural(int cp) =>
        cp == '\r' || cp == '\n' || cp == 0x2028 || cp == 0x2029;

    /// <summary>
    /// 按 Unicode script 分段。Common（空格/标点/符号）并入前一段；字符串开头的 Common
    /// 并入后一段。与 Pango 的 script itemization 一致，避免整串 shaping 时
    /// 数字/拉丁被 Han 脚本切到 CJK 比例字形。
    /// </summary>
    private static List<string> SplitByScript(string text)
    {
        var runs = new List<string>();
        var current = new System.Text.StringBuilder();
        var pendingCommon = new System.Text.StringBuilder();
        var currentKind = ScriptKind.Common;

        void Flush()
        {
            if (current.Length == 0) return;
            runs.Add(current.ToString());
            current.Clear();
        }

        foreach (var g in TextLayout.Graphemes(text))
        {
            var kind = ClassifyGrapheme(g);
            if (kind == ScriptKind.Common)
            {
                if (current.Length > 0) current.Append(g);
                else pendingCommon.Append(g);
                continue;
            }
            if (current.Length == 0)
            {
                currentKind = kind;
                current.Append(pendingCommon);
                pendingCommon.Clear();
                current.Append(g);
            }
            else if (kind == currentKind)
            {
                current.Append(g);
            }
            else
            {
                Flush();
                currentKind = kind;
                current.Append(g);
            }
        }
        if (current.Length > 0) Flush();
        else if (pendingCommon.Length > 0) runs.Add(pendingCommon.ToString());
        return runs.Count > 0 ? runs : new List<string> { text };
    }

    /// <summary>
    /// default-ignorable 与零宽格式字符：没有字形也必须视为“已覆盖”，
    /// 由 HarfBuzz 按 Unicode 规则给零宽。
    /// </summary>
    private static bool IsDefaultIgnorable(int cp) =>
        cp == 0x00AD ||                       // SOFT HYPHEN
        (cp >= 0x200B && cp <= 0x200F) ||     // ZWSP/ZWNJ/ZWJ/LRM/RLM
        (cp >= 0x202A && cp <= 0x202E) ||     // bidi embedding
        (cp >= 0x2060 && cp <= 0x2064) ||     // WJ/function application/invisible ops
        (cp >= 0x2066 && cp <= 0x2069) ||     // bidi isolates
        cp == 0xFEFF ||                       // BOM / ZWNBSP
        (cp >= 0xFE00 && cp <= 0xFE0F) ||     // variation selectors
        (cp >= 0xE0100 && cp <= 0xE01EF);     // variation selectors supplement

    private static IEnumerable<int> CodePoints(string text)
    {
        for (var i = 0; i < text.Length; i++)
        {
            if (char.IsHighSurrogate(text[i]) && i + 1 < text.Length && char.IsLowSurrogate(text[i + 1]))
            {
                yield return char.ConvertToUtf32(text[i], text[i + 1]);
                i++;
            }
            else
            {
                yield return text[i];
            }
        }
    }

    public bool HasGlyph(string family, string weight, int codepoint)
    {
        var key = (family, weight, codepoint);
        if (_coverage.TryGetValue(key, out var cached)) return cached;
        if (!_typefaces.TryGetValue((family, weight), out var typeface))
        {
            throw new InvalidOperationException($"font not loaded: {family}/{weight}");
        }
        var has = typeface.ContainsGlyph(codepoint);
        _coverage[key] = has;
        return has;
    }

    /// <summary>该字面是否被指定字体完整覆盖（忽略 default-ignorable 与行分隔符）。</summary>
    public bool CoveredBy(string text, string family, string weight)
    {
        foreach (var cp in CodePoints(NormalizeForMeasure(text)))
        {
            if (IsDefaultIgnorable(cp) || IsStructural(cp)) continue;
            if (!HasGlyph(family, weight, cp)) return false;
        }
        return true;
    }

    /// <summary>回退链：选定字重 → 同族 regular → 另一族 → 其余冻结字体。顺序固定、可复现。</summary>
    public List<(string Family, string Weight)> FallbackChain(string family, string weight)
    {
        if (_chains.TryGetValue((family, weight), out var cached)) return cached;
        var other = family == SansFamily ? SerifFamily : SansFamily;
        var chain = new List<(string Family, string Weight)>();
        void Add(string f, string w)
        {
            if (_typefaces.ContainsKey((f, w)) && !chain.Contains((f, w))) chain.Add((f, w));
        }
        Add(family, weight);
        Add(family, "normal");
        Add(other, weight);
        Add(other, "normal");
        Add(SansFamily, weight);
        Add(SansFamily, "normal");
        Add(SerifFamily, weight);
        Add(SerifFamily, "normal");
        _chains[(family, weight)] = chain;
        return chain;
    }

    /// <summary>整条回退链是否覆盖该字面（任一字重/族命中即可；忽略不可见字符与行分隔符）。</summary>
    public bool CoveredByChain(string text, string family, string weight)
    {
        var chain = FallbackChain(family, weight);
        foreach (var cp in CodePoints(NormalizeForMeasure(text)))
        {
            if (IsDefaultIgnorable(cp) || IsStructural(cp)) continue;
            var hit = false;
            foreach (var (f, w) in chain)
            {
                if (HasGlyph(f, w, cp))
                {
                    hit = true;
                    break;
                }
            }
            if (!hit) return false;
        }
        return true;
    }

    /// <summary>未覆盖码点（十六进制），用于 Gate B 覆盖审计。空表示覆盖。</summary>
    public List<string> UncoveredCodepoints(string text, string family, string weight)
    {
        var result = new List<string>();
        var seen = new HashSet<int>();
        var chain = FallbackChain(family, weight);
        foreach (var cp in CodePoints(NormalizeForMeasure(text)))
        {
            if (IsDefaultIgnorable(cp) || IsStructural(cp) || !seen.Add(cp)) continue;
            var hit = false;
            foreach (var (f, w) in chain)
            {
                if (HasGlyph(f, w, cp))
                {
                    hit = true;
                    break;
                }
            }
            if (!hit) result.Add($"U+{cp:X4}");
        }
        return result;
    }

    private sealed record Run(string Text, string Family, string Weight);

    /// <summary>
    /// 按字符覆盖率切分 run：完整覆盖时只有一段（可正常应用 kerning）；
    /// 只有缺字时才切换到回退字体（回退边界处不计算 kerning，与 Pango 的 run 边界一致）。
    /// </summary>
    private List<Run> SplitByCoverage(string text, string family, string weight)
    {
        var chain = FallbackChain(family, weight);
        if (CoveredBy(text, family, weight)) return new List<Run> { new(text, family, weight) };

        var runs = new List<Run>();
        var current = new System.Text.StringBuilder();
        (string Family, string Weight) currentFace = (family, weight);
        foreach (var g in TextLayout.Graphemes(text))
        {
            var face = (family, weight);
            foreach (var (f, w) in chain)
            {
                if (GraphemeCovered(g, f, w))
                {
                    face = (f, w);
                    break;
                }
            }
            if (current.Length > 0 && face != currentFace)
            {
                runs.Add(new Run(current.ToString(), currentFace.Family, currentFace.Weight));
                current.Clear();
            }
            currentFace = face;
            current.Append(g);
        }
        if (current.Length > 0) runs.Add(new Run(current.ToString(), currentFace.Family, currentFace.Weight));
        return runs.Count > 0 ? runs : new List<Run> { new(text, family, weight) };
    }

    private bool GraphemeCovered(string grapheme, string family, string weight)
    {
        foreach (var cp in CodePoints(grapheme))
        {
            if (IsDefaultIgnorable(cp) || IsStructural(cp)) continue;
            if (!HasGlyph(family, weight, cp)) return false;
        }
        return true;
    }

    /// <summary>栅格化单个字形，用于「注册字体是否真的生效」自检。</summary>
    public byte[] Raster(string text, string family, string weight, double fontPx, int width, int height)
    {
        var info = new SKImageInfo(width, height, SKColorType.Rgba8888, SKAlphaType.Premul);
        using var surface = SKSurface.Create(info);
        var canvas = surface.Canvas;
        canvas.Clear(SKColors.White);
        using var paint = new SKPaint { Color = SKColors.Black, IsAntialias = true };
        var font = GetFont(family, weight, fontPx);
        canvas.DrawText(text, 4, 52, font, paint);
        using var image = surface.Snapshot();
        using var bitmap = SKBitmap.FromImage(image);
        return bitmap.Bytes;
    }

    public void Dispose()
    {
        foreach (var sha in _shapers.Values) sha.Dispose();
        foreach (var font in _fonts.Values) font.Dispose();
        foreach (var font in _probeFonts.Values) font.Dispose();
        foreach (var typeface in _typefaces.Values) typeface.Dispose();
        _shapers.Clear();
        _fonts.Clear();
        _probeFonts.Clear();
        _typefaces.Clear();
        _coverage.Clear();
        _chains.Clear();
    }
}

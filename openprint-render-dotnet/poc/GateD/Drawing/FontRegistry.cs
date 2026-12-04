using System.Text.Json;
using System.Text.RegularExpressions;
using GateB;
using SkiaSharp;

namespace GateD;

public sealed class FontMapFile
{
    public FontEntry Sans { get; set; } = new();
    public FontEntry Serif { get; set; } = new();
    public Dictionary<string, string> Tokens { get; set; } = new();
    public string FallbackSerifRegex { get; set; } = "serif|宋|song|simsun";
}

public sealed class FontEntry
{
    public string Family { get; set; } = "";
    public string Regular { get; set; } = "";
    public string Bold { get; set; } = "";
}

/// <summary>
/// Gate D 字体层：冻结 Noto 字体 + 族名映射（与 gate-d/font-map.json、Node noto-fonts.ts 同一份规则）。
/// 绘制与测量都从本类取 (family,weight)，禁止调用方自行拼族名。
/// </summary>
public sealed class FontRegistry : IDisposable
{
    public const double MmPerPx = 25.4 / 96.0;
    public const string DefaultTextFamily = "\"Source Han Sans CN\", \"PingFang SC\", sans-serif";

    /// <summary>
    /// Gate D 绘制/行盒度量使用的 hinting：hintslight（只做纵向 hinting）。
    /// Node 侧 cairo/Pango 走 fontconfig 默认 hinting=True/hintstyle=hintslight，
    /// 即 FT_LOAD_TARGET_LIGHT；SkiaSharp 的 SKFontHinting.Slight 与之对应。
    /// 若用 None，字形纵向墨迹会比 Node 瘦 1–2px，页级 ink bbox 直接差 1–2px。
    /// 仅影响绘制与行盒基线；Gate B/C 布局度量仍用 None（基线已冻结）。
    /// </summary>
    public static readonly SKFontHinting DrawHinting = ParseHinting();

    private static SKFontHinting ParseHinting() =>
        (Environment.GetEnvironmentVariable("OPENPRINT_TEXT_HINT") ?? "").ToLowerInvariant() switch
        {
            "none" => SKFontHinting.None,
            "full" => SKFontHinting.Full,
            _ => SKFontHinting.Slight,
        };

    /// <summary>绘制时的字形水平亚像素定位（默认开启）；OPENPRINT_TEXT_SUBPIXEL=0 关闭，供像素对照实验。</summary>
    private static readonly bool DrawSubpixel =
        Environment.GetEnvironmentVariable("OPENPRINT_TEXT_SUBPIXEL") != "0";

    private readonly SkiaMeasurer _measurer;
    private readonly FontMapFile _map;
    private readonly Regex _fallbackSerif;

    public SkiaMeasurer Measurer => _measurer;
    public IReadOnlyList<SkiaMeasurer.FontFile> Fonts => _measurer.Loaded;
    public string FontDir => _measurer.FontDir;

    public FontRegistry(string fontDir, string fontMapPath)
    {
        var json = File.ReadAllText(fontMapPath);
        _map = JsonSerializer.Deserialize<FontMapFile>(json, new JsonSerializerOptions { PropertyNameCaseInsensitive = true })
               ?? throw new InvalidOperationException("font-map.json parse failed");
        _fallbackSerif = new Regex(_map.FallbackSerifRegex, RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);
        _measurer = new SkiaMeasurer(fontDir);
        if (_measurer.Missing.Count > 0 || _measurer.Loaded.Count != 4)
        {
            throw new InvalidOperationException(
                $"FONT_SETUP_FAILED: loaded={_measurer.Loaded.Count}, missing=[{string.Join(", ", _measurer.Missing)}]");
        }
    }

    public static List<string> ParseCssFamilyList(string value) =>
        value.Split(',')
            .Select(t => t.Trim().Trim('"', '\'').Trim().ToLowerInvariant())
            .Where(t => t.Length > 0)
            .ToList();

    /// <summary>模板声明 → 冻结字体。与 Node classifyFontFamily 同规则。</summary>
    public string ResolveFamily(string? requested, out bool fallback)
    {
        fallback = false;
        var declared = (requested ?? "").Trim();
        if (declared.Length == 0) return _map.Sans.Family;
        foreach (var token in ParseCssFamilyList(declared))
        {
            if (_map.Tokens.TryGetValue(token, out var kind))
            {
                return kind == "serif" ? _map.Serif.Family : _map.Sans.Family;
            }
        }
        fallback = true;
        return _fallbackSerif.IsMatch(declared) ? _map.Serif.Family : _map.Sans.Family;
    }

    public static string WeightOf(bool bold) => bold ? "bold" : "normal";

    public double Measure(string text, double fontPx, string weight, string family) =>
        _measurer.Measure(text, fontPx, weight, family);

    /// <summary>与 CanvasMeasurer.layout 一致：走同一份 TextLayout + 同一份度量。</summary>
    public TextLayoutResult Layout(
        string text,
        double fontPt,
        string? family,
        bool bold,
        double lineHeight,
        double letterSpacingPt,
        double widthMm,
        bool wrap = true)
    {
        var fontPx = fontPt * 96.0 / 72.0;
        var widthPx = widthMm > 0 ? widthMm / MmPerPx : double.PositiveInfinity;
        var resolvedFamily = ResolveFamily(family, out _);
        var weight = WeightOf(bold);
        return TextLayout.Layout(
            string.IsNullOrEmpty(text) ? " " : text,
            new TextLayoutOptions(
                FontPx: fontPx,
                FontFamily: resolvedFamily,
                FontWeight: weight,
                LineHeight: lineHeight,
                LetterSpacingPx: letterSpacingPt * 96.0 / 72.0,
                WidthPx: widthPx,
                Wrap: wrap),
            _measurer.Measure);
    }

    public (double Ascent, double Descent) Metrics(string family, string weight, double fontPx) =>
        _measurer.VerticalMetrics(family, weight, fontPx);

    /// <summary>与 node-canvas actualBoundingBoxAscent/Descent（Pango ink extents）对齐的墨迹度量。</summary>
    public (double Ascent, double Descent) InkMetrics(
        string family,
        string weight,
        double fontPx,
        SKFontHinting hinting = SKFontHinting.None) =>
        _measurer.InkMetrics("中Ag", family, weight, fontPx, hinting);

    private readonly Dictionary<(string Family, string Weight, double Px), (double Ascent, double Descent)> _lineMetrics = new();

    /// <summary>
    /// 绘制行盒用的垂直度量：复刻 text-draw.ts 的 lineMetrics()
    /// （node-canvas 3.x 无 fontBoundingBox，回退到 "中Ag" 的 actualBoundingBox*）。
    /// 与 node 一致使用绘制时的 hinting（hintslight）：Node 的 ink extents 是 FreeType
    /// 纵向 hinting 后的整数像素，基线 = lineTop + (lineMm - A - D)/2 + A，A/D 差 1px
    /// 就会让整行上下偏 0.5px，页级 ink bbox 直接翻成 2px。
    /// </summary>
    public (double Ascent, double Descent) LineMetrics(string family, string weight, double fontPx)
    {
        var key = (family, weight, Math.Round(fontPx, 4));
        if (_lineMetrics.TryGetValue(key, out var cached)) return cached;
        var result = InkMetrics(family, weight, fontPx, DrawHinting);
        if (result.Ascent <= 0 && result.Descent <= 0)
        {
            result = _measurer.VerticalMetrics(family, weight, fontPx);
        }
        _lineMetrics[key] = result;
        return result;
    }

    /// <summary>按 pt + dpi 绘制一行 shaped 文本（x/y 为设备 px，y 是 alphabetic 基线）。</summary>
    public double DrawText(
        SKCanvas canvas,
        string text,
        double fontPt,
        string? family,
        bool bold,
        SKColor color,
        double x,
        double y,
        double dpi,
        double? letterSpacingPt = null)
    {
        if (string.IsNullOrEmpty(text)) return 0;
        var resolved = ResolveFamily(family, out _);
        var weight = WeightOf(bold);
        var fontPx = fontPt * dpi / 72.0;
        using var paint = new SKPaint { Color = color, IsAntialias = true, Style = SKPaintStyle.Fill };
        if (letterSpacingPt is not null && letterSpacingPt.Value != 0)
        {
            var spacing = letterSpacingPt.Value * dpi / 72.0;
            var penX = x;
            foreach (var g in TextLayout.Graphemes(text))
            {
                penX += _measurer.DrawShapedText(canvas, g, fontPx, weight, resolved, paint, penX, y, DrawHinting, DrawSubpixel);
                penX += spacing;
            }
            return penX - x;
        }
        return _measurer.DrawShapedText(canvas, text, fontPx, weight, resolved, paint, x, y, DrawHinting, DrawSubpixel);
    }

    /// <summary>单行宽度（设备 px），用于居中/水印。</summary>
    public double MeasureLine(string text, double fontPt, string? family, bool bold, double dpi)
    {
        var resolved = ResolveFamily(family, out _);
        return _measurer.Measure(text, fontPt * dpi / 72.0, WeightOf(bold), resolved);
    }

    /// <summary>垂直度量探针：与 node-canvas actualBoundingBox* 对照用（设备 px 尺寸）。</summary>
    public List<object> ProbeVerticalMetrics()
    {
        var rows = new List<object>();
        var families = new[] { _map.Sans.Family, _map.Serif.Family };
        var sizes = new[] { 12.0, 16.0, 18.6666666667, 21.3333333333, 24.0, 32.0, 37.3333333333, 42.6666666667, 48.0, 64.0, 85.3333333333 };
        foreach (var family in families)
        foreach (var weight in new[] { "normal", "bold" })
        foreach (var size in sizes)
        {
            var (ascent, descent) = _measurer.VerticalMetrics(family, weight, size);
            var (inkAsc, inkDesc) = _measurer.InkMetrics("中Ag", family, weight, size, hinted: false);
            var (hintAsc, hintDesc) = _measurer.InkMetrics("中Ag", family, weight, size, hinted: true);
            rows.Add(new
            {
                family,
                weight,
                size,
                ascent,
                descent,
                inkAscent = inkAsc,
                inkDescent = inkDesc,
                inkAscentRound = Math.Round(inkAsc, MidpointRounding.AwayFromZero),
                inkDescentRound = Math.Round(inkDesc, MidpointRounding.AwayFromZero),
                hintedAscent = hintAsc,
                hintedDescent = hintDesc,
            });
        }
        return rows;
    }

    /// <summary>字体生效自检：sans/serif、regular/bold 栅格必须不同。</summary>
    public object FontCheck()    {
        byte[] Raster(string family, string weight) => _measurer.Raster("中Ag", family, weight, 48, 96, 96);
        static int Diff(byte[] a, byte[] b)
        {
            var n = Math.Min(a.Length, b.Length);
            var d = Math.Abs(a.Length - b.Length);
            for (var i = 0; i < n; i++) if (a[i] != b[i]) d++;
            return d;
        }
        var sans = Raster(_map.Sans.Family, "normal");
        var serif = Raster(_map.Serif.Family, "normal");
        var sansBold = Raster(_map.Sans.Family, "bold");
        var serifBold = Raster(_map.Serif.Family, "bold");
        var result = new
        {
            @checked = true,
            sansSerifPixelDiffBytes = Diff(sans, serif),
            sansBoldPixelDiffBytes = Diff(sans, sansBold),
            serifBoldPixelDiffBytes = Diff(serif, serifBold),
            fontDir = FontDir,
            files = _measurer.Loaded,
        };
        if (result.sansSerifPixelDiffBytes <= 0) throw new InvalidOperationException("FONT_SETUP_FAILED: sans/serif raster identical");
        if (result.sansBoldPixelDiffBytes <= 0) throw new InvalidOperationException("FONT_SETUP_FAILED: sans bold did not apply");
        if (result.serifBoldPixelDiffBytes <= 0) throw new InvalidOperationException("FONT_SETUP_FAILED: serif bold did not apply");
        return result;
    }

    public void Dispose()
    {
        _measurer.Dispose();
    }
}

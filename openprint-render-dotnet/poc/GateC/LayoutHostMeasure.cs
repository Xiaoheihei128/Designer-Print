using System.Globalization;
using GateB;

namespace GateC;

/// <summary>
/// Jint 宿主的唯一度量实现。Gate C 基线与 Gate F 的 /preview 管线必须使用同一份代码，
/// 否则“测的布局”和“验收的布局”不是同一个。
///
/// 与 poc/gate-c/node-oracle.mjs 的 measure() 逐项一致：
///   fontPx = pt × 96/72；20k 宽缓存由 SkiaMeasurer 内部负责；
///   默认族名按新基线落到 Noto Sans CJK SC（布局引擎当前不向 measurer 传 fontFamily）。
/// </summary>
internal static class LayoutHostMeasure
{
    public static Func<string, double, string, double, bool, string> Create(
        SkiaMeasurer measurer,
        Action? onCall = null)
        => (text, fontSize, fontWeight, widthMm, wrap) =>
        {
            onCall?.Invoke();
            return Measure(measurer, text, fontSize, fontWeight, widthMm, wrap);
        };

    public static string Measure(
        SkiaMeasurer measurer,
        string text,
        double fontSize,
        string fontWeight,
        double widthMm,
        bool wrap)
    {
        var fontPx = fontSize * 96.0 / 72.0;
        var widthPx = wrap == false || !(widthMm > 0) ? double.PositiveInfinity : widthMm / (25.4 / 96.0);
        var weight = fontWeight == "bold" ? "bold" : "normal";
        var (family, resolvedWeight, _) = measurer.Resolve("sans", weight);
        var options = new TextLayoutOptions(
            FontPx: fontPx,
            FontFamily: family,
            FontWeight: resolvedWeight,
            LineHeight: 1.35,
            LetterSpacingPx: 0,
            WidthPx: widthPx,
            Wrap: wrap);
        var layout = TextLayout.Layout(string.IsNullOrEmpty(text) ? " " : text, options, measurer.Measure);
        var heightMm = layout.HeightPx * (25.4 / 96.0);
        return heightMm.ToString("R", CultureInfo.InvariantCulture) + "|" +
               Math.Max(1, layout.Lines.Count).ToString(CultureInfo.InvariantCulture);
    }
}

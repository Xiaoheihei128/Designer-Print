using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text.Json;
using System.Text.Json.Serialization;
using SkiaSharp.HarfBuzz;

namespace GateB;

internal sealed class CorpusCase
{
    public string Id { get; set; } = "";
    public string Subset { get; set; } = "";
    public string Text { get; set; } = "";
    public double FontPt { get; set; }
    public string Weight { get; set; } = "normal";
    public string Family { get; set; } = "sans";
    public double WidthMm { get; set; }
    public bool Wrap { get; set; } = true;
    public double LineHeight { get; set; }
    public double LetterSpacing { get; set; }
}

internal sealed class CaseResult
{
    public string Id { get; set; } = "";
    public string Subset { get; set; } = "";
    public string Family { get; set; } = "";
    public string Weight { get; set; } = "";
    public bool Substituted { get; set; }
    public int Lines { get; set; }
    public double HeightMm { get; set; }
    public List<double> LineWidthsPx { get; set; } = new();
    public double? RawWidthPx { get; set; }
    /// <summary>选定字体本身是否覆盖全部字符（忽略 default-ignorable）。</summary>
    public bool PrimaryCovered { get; set; }
    /// <summary>冻结字体回退链是否覆盖全部字符；false 表示生产必须拒绝该文本。</summary>
    public bool Covered { get; set; }
    public List<string> Uncovered { get; set; } = new();
}

internal sealed class FontCheckResult
{
    public bool Checked { get; set; }
    public long SansSerifPixelDiffBytes { get; set; }
    public string? Reason { get; set; }
}

internal sealed class Report
{
    public string Label { get; set; } = "";
    public string Platform { get; set; } = "";
    public string Arch { get; set; } = "";
    public string Runtime { get; set; } = "";
    public string GeneratedAt { get; set; } = "";
    public long Ms { get; set; }
    public string FontDir { get; set; } = "";
    public List<SkiaMeasurer.FontFile> Fonts { get; set; } = new();
    public List<string> MissingFonts { get; set; } = new();
    public FontCheckResult FontCheck { get; set; } = new();
    public int SubstitutedCount { get; set; }
    public List<CaseResult> Results { get; set; } = new();
}

internal static class Program
{
    private const double MmPerPx = 25.4 / 96;

    private static int Main(string[] args)
    {
        var corpusPath = ArgValue(args, "--corpus");
        var outPath = ArgValue(args, "--out");
        var fontDir = ArgValue(args, "--fonts") ??
            Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "../../../../../runtime/fonts"));
        var label = ArgValue(args, "--label") ?? $"{PlatformName()}-{RuntimeInformation.ProcessArchitecture.ToString().ToLowerInvariant()}";

        if (args.Contains("--probe"))
        {
            return Probe(fontDir);
        }

        if (args.Contains("--trace"))
        {
            return Trace(fontDir);
        }

        if (corpusPath is null || outPath is null)
        {
            Console.Error.WriteLine("usage: GateB --corpus <corpus.json> --out <results.json> [--fonts <dir>] [--label <name>]");
            return 2;
        }

        var cases = JsonSerializer.Deserialize<List<CorpusCase>>(
            File.ReadAllText(corpusPath),
            new JsonSerializerOptions { PropertyNameCaseInsensitive = true });
        if (cases is null || cases.Count == 0)
        {
            Console.Error.WriteLine($"corpus empty or invalid: {corpusPath}");
            return 2;
        }

        using var measurer = new SkiaMeasurer(fontDir);
        var fontCheck = RunFontCheck(measurer);

        var report = new Report
        {
            Label = label,
            Platform = PlatformName(),
            Arch = RuntimeInformation.ProcessArchitecture.ToString().ToLowerInvariant(),
            Runtime = RuntimeInformation.FrameworkDescription,
            GeneratedAt = DateTimeOffset.UtcNow.ToString("o"),
            FontDir = measurer.FontDir,
            Fonts = measurer.Loaded,
            MissingFonts = measurer.Missing,
            FontCheck = fontCheck,
        };

        var sw = Stopwatch.StartNew();
        foreach (var c in cases)
        {
            var (family, weight, substituted) = measurer.Resolve(c.Family, c.Weight);
            var fontPx = c.FontPt * 96 / 72;
            var widthPx = !c.Wrap || c.WidthMm <= 0 ? double.PositiveInfinity : c.WidthMm / MmPerPx;
            var options = new TextLayoutOptions(
                FontPx: fontPx,
                FontFamily: family,
                FontWeight: weight,
                LineHeight: c.LineHeight,
                LetterSpacingPx: c.LetterSpacing != 0 ? c.LetterSpacing * 96 / 72 : 0,
                WidthPx: widthPx,
                Wrap: c.Wrap);

            var layout = TextLayout.Layout(c.Text.Length == 0 ? " " : c.Text, options, measurer.Measure);
            var hasExplicitNewline = c.Text.Contains('\r') || c.Text.Contains('\n');

            report.Results.Add(new CaseResult
            {
                Id = c.Id,
                Subset = c.Subset,
                Family = family,
                Weight = weight,
                Substituted = substituted,
                Lines = Math.Max(1, layout.Lines.Count),
                HeightMm = layout.HeightPx * MmPerPx,
                LineWidthsPx = layout.Lines.Select(l => l.WidthPx).ToList(),
                RawWidthPx = hasExplicitNewline ? null : measurer.Measure(c.Text, fontPx, weight, family),
                PrimaryCovered = measurer.CoveredBy(c.Text, family, weight),
                Covered = measurer.CoveredByChain(c.Text, family, weight),
                Uncovered = measurer.UncoveredCodepoints(c.Text, family, weight),
            });
        }
        sw.Stop();
        report.Ms = sw.ElapsedMilliseconds;
        report.SubstitutedCount = report.Results.Count(r => r.Substituted);

        var jsonOptions = new JsonSerializerOptions
        {
            PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
            WriteIndented = false,
        };
        Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(outPath))!);
        File.WriteAllText(outPath, JsonSerializer.Serialize(report, jsonOptions) + "\n");

        Console.WriteLine($"[gate-b] {label} measured {report.Results.Count} cases in {report.Ms}ms -> {Path.GetFullPath(outPath)}");
        Console.WriteLine($"[gate-b] fonts: {string.Join(", ", report.Fonts.Select(f => $"{f.Family}/{f.Weight}"))}");
        if (report.MissingFonts.Count > 0)
        {
            Console.WriteLine($"[gate-b] WARN missing font files: {string.Join(", ", report.MissingFonts)}");
        }
        if (report.SubstitutedCount > 0)
        {
            Console.WriteLine($"[gate-b] WARN {report.SubstitutedCount} cases used substituted weight");
        }
        Console.WriteLine($"[gate-b] fontCheck: {JsonSerializer.Serialize(fontCheck)}");
        return 0;
    }

    /// <summary>诊断模式：打印 shaping 后的宽度、字形 ID 与覆盖情况，定位两侧度量差异。</summary>
    private static int Probe(string fontDir)
    {
        using var measurer = new SkiaMeasurer(fontDir);
        var px = 14d * 96 / 72;
        var texts = new[]
        {
            " ", "  ", "\t", "A", "AV", "Test", "RPT-2026-0001", "http://x",
            "中", "合", "列 1", "​", "零宽空格​前后",
            "­", "‍", "﻿", "́", "é",
            "\U0001F642", "表情符号\U0001F642与中文混排", "\U0001F600", "\U00010000", "￿",
            "项目A\t数值1\t合格",
            // 宽度异常审计（serif，14pt）：整串与分片
            "批次 B20261126 外观 100% 合格",
            "批次", "B20261126", "外观", "100%", "合格",
            "检验报告 No.2026025", "检验报告", "No.2026025",
            "AVATAR", "Wave", "Téšt",
            "0", "1", "2", "6", "%", "B", "N", "o", ".",
            "100", "100%", "B2026", "No.", "2026", "0123456789",
        };
        foreach (var (family, weight) in new[]
        {
            (SkiaMeasurer.SansFamily, "normal"),
            (SkiaMeasurer.SerifFamily, "normal"),
        })
        {
            var font = measurer.GetFont(family, weight, px);
            Console.WriteLine($"== {family}/{weight} px={px:F3} typeface={font.Typeface.FamilyName}");
            foreach (var text in texts)
            {
                var shaped = measurer.Measure(text, px, weight, family);
                var naive = font.MeasureText(text);
                var uncovered = string.Join(",", measurer.UncoveredCodepoints(text, family, weight));
                Console.WriteLine(
                    $"   {JsonSerializer.Serialize(text),-34} shaped={shaped,9:F4} naive={naive,9:F4} " +
                    $"primary={measurer.CoveredBy(text, family, weight)} uncovered=[{uncovered}]");
            }
        }
        return 0;
    }

    /// <summary>逐字形打印 shaping 结果（glyph id / x 位置 / advance），用于定位 kerning 差异。</summary>
    private static int Trace(string fontDir)
    {
        using var measurer = new SkiaMeasurer(fontDir);
        var px = 14d * 96 / 72;
        var texts = new[]
        {
            "批次 B20261126 外观 100% 合格",
            "批次", "B20261126", "外观", "100%", "合格",
            "批次 ", " B", "6 ", " 外", "观 ", " 1", "0%", " 合",
            "No.2026025",
        };
        foreach (var (family, weight) in new[]
        {
            (SkiaMeasurer.SerifFamily, "normal"),
            (SkiaMeasurer.SansFamily, "normal"),
        })
        {
            var font = measurer.GetFont(family, weight, px);
            using var shaper = new SKShaper(font.Typeface);
            Console.WriteLine($"== {family}/{weight} px={px:F4}");
            foreach (var text in texts)
            {
                var r = shaper.Shape(text, font);
                var parts = new List<string>();
                var prev = 0f;
                for (var i = 0; i < r.Codepoints.Length; i++)
                {
                    var x = r.Points[i].X;
                    parts.Add($"{r.Codepoints[i]}:{x - prev:F4}");
                    prev = x;
                }
                Console.WriteLine($"   {JsonSerializer.Serialize(text),-44} width={r.Width,9:F4} [{string.Join(" ", parts)}]");
            }
        }
        return 0;
    }

    private static FontCheckResult RunFontCheck(SkiaMeasurer measurer)
    {
        var haveSans = measurer.Has(SkiaMeasurer.SansFamily, "normal");
        var haveSerif = measurer.Has(SkiaMeasurer.SerifFamily, "normal");
        if (!haveSans || !haveSerif)
        {
            return new FontCheckResult { Checked = false, Reason = "need sans+serif regular" };
        }
        var a = measurer.Raster("中", SkiaMeasurer.SansFamily, "normal", 48, 64, 64);
        var b = measurer.Raster("中", SkiaMeasurer.SerifFamily, "normal", 48, 64, 64);
        long diff = 0;
        for (var i = 0; i < a.Length; i++)
        {
            if (a[i] != b[i]) diff++;
        }
        if (diff == 0)
        {
            throw new InvalidOperationException(
                "FONT_SETUP_FAILED: raster of U+4E2D is identical for sans and serif; fonts are not effective");
        }
        return new FontCheckResult { Checked = true, SansSerifPixelDiffBytes = diff };
    }

    private static string PlatformName()
    {
        if (OperatingSystem.IsWindows()) return "windows";
        if (OperatingSystem.IsLinux()) return "linux";
        if (OperatingSystem.IsMacOS()) return "macos";
        return "unknown";
    }

    private static string? ArgValue(string[] args, string flag)
    {
        for (var i = 0; i < args.Length - 1; i++)
        {
            if (args[i] == flag) return args[i + 1];
        }
        return null;
    }
}

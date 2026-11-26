using System.Diagnostics;
using System.Globalization;
using System.Text;
using System.Text.Json;
using GateB;
using GateC;
using Jint;

// Gate C: execute the real third-party bundle in Jint with a real SkiaSharp+HarfBuzz
// measurer, producing LayoutResult JSON that can be compared against the Node oracle
// (Pango + same fonts, same bundle, same cases).
//
// Usage:
//   dotnet run --project GateC -c Release -- \
//     [--cases ../gate-a/out/cases] [--out ../gate-c/out/csharp-cases] \
//     [--bundle ../gate-c/dist/layout.bundle.js] [--fonts runtime/fonts] [--label windows-x64]

var processStarted = Stopwatch.StartNew();
var here = AppContext.BaseDirectory;
var repoRoot = FindRepoRoot(here);
var casesDir = Path.GetFullPath(ArgValue(args, "--cases") ??
    Path.Combine(repoRoot, "openprint-render-dotnet", "poc", "gate-a", "out", "cases"));
var outDir = Path.GetFullPath(ArgValue(args, "--out") ??
    Path.Combine(repoRoot, "openprint-render-dotnet", "poc", "gate-c", "out", "csharp-cases"));
var bundlePath = Path.GetFullPath(ArgValue(args, "--bundle") ??
    Path.Combine(repoRoot, "openprint-render-dotnet", "poc", "gate-c", "dist", "layout.bundle.js"));
var fontDir = Path.GetFullPath(ArgValue(args, "--fonts") ??
    Path.Combine(repoRoot, "openprint-render-dotnet", "runtime", "fonts"));
var label = ArgValue(args, "--label") ??
    $"{PlatformName()}-{System.Runtime.InteropServices.RuntimeInformation.ProcessArchitecture.ToString().ToLowerInvariant()}";

if (!File.Exists(bundlePath))
{
    Console.Error.WriteLine($"[gate-c-cs] bundle not found: {bundlePath}");
    return 2;
}
if (!Directory.Exists(casesDir))
{
    Console.Error.WriteLine($"[gate-c-cs] cases dir not found: {casesDir}");
    return 2;
}

using var measurer = new SkiaMeasurer(fontDir);
if (measurer.Missing.Count > 0 || measurer.Loaded.Count != 4)
{
    Console.Error.WriteLine(
        $"[gate-c-cs] FONT_SETUP_FAILED: loaded={measurer.Loaded.Count}, missing=[{string.Join(", ", measurer.Missing)}]");
    return 2;
}
var fontCheck = RunFontCheck(measurer);
var bundle = File.ReadAllText(bundlePath);

var measureCalls = 0L;

// 度量实现抽到 LayoutHostMeasure，Gate F 的 /preview 管线链接同一份源码。
var measure = LayoutHostMeasure.Create(measurer, () => measureCalls++);

var cases = LoadCases(casesDir);

if (args.Contains("--bench"))
{
    var startupBeforeBenchMs = processStarted.Elapsed.TotalMilliseconds;
    return Bench.Run(
        cases,
        bundle,
        bundlePath,
        measure,
        () => measureCalls,
        processStarted,
        startupBeforeBenchMs,
        args,
        repoRoot);
}

var engine = LayoutEngineHost.Create(measure);
engine.Execute(bundle, "layout.bundle.js");

Directory.CreateDirectory(outDir);

var summary = new List<CaseResult>();
for (var i = 0; i < cases.Count; i++)
{
    var job = cases[i];
    var seq = (i + 1).ToString("D2", CultureInfo.InvariantCulture);
    engine.SetValue("__templateJson", job.TemplateJson);
    engine.SetValue("__dataJson", job.DataJson);
    engine.SetValue("__optionsJson", job.OptionsJson);

    var sw = Stopwatch.StartNew();
    try
    {
        var value = engine.Evaluate("__op_layout(__templateJson, __dataJson, __optionsJson)");
        var layoutJson = value.AsString();
        sw.Stop();
        File.WriteAllText(
            Path.Combine(outDir, $"{seq}.json"),
            "{\"name\":" + JsonSerializer.Serialize(job.Name) + ",\"ms\":" +
            sw.ElapsedMilliseconds.ToString(CultureInfo.InvariantCulture) + ",\"layout\":" +
            layoutJson + "}\n",
            new UTF8Encoding(false));
        summary.Add(new CaseResult(i + 1, job.Name, true, sw.ElapsedMilliseconds, layoutJson.Length, null));
        Console.WriteLine($"[gate-c-cs] {i + 1}/{cases.Count} {job.Name}: {sw.ElapsedMilliseconds}ms, {layoutJson.Length} bytes");
    }
    catch (Exception ex)
    {
        sw.Stop();
        var message = ex.ToString();
        File.WriteAllText(
            Path.Combine(outDir, $"{seq}.json"),
            "{\"name\":" + JsonSerializer.Serialize(job.Name) + ",\"error\":" +
            JsonSerializer.Serialize(message) + "}\n",
            new UTF8Encoding(false));
        summary.Add(new CaseResult(i + 1, job.Name, false, sw.ElapsedMilliseconds, 0, message));
        Console.Error.WriteLine($"[gate-c-cs] {i + 1}/{cases.Count} {job.Name}: ERROR {ex.Message}");
    }
}

File.WriteAllText(
    Path.Combine(outDir, "_summary.json"),
    JsonSerializer.Serialize(summary, new JsonSerializerOptions { WriteIndented = true }) + "\n",
    new UTF8Encoding(false));
File.WriteAllText(
    Path.Combine(outDir, "_meta.json"),
    JsonSerializer.Serialize(
        new
        {
            label,
            platform = PlatformName(),
            runtime = System.Runtime.InteropServices.RuntimeInformation.FrameworkDescription,
            fontDir,
            fonts = measurer.Loaded,
            missingFonts = measurer.Missing,
            fontCheck,
            bundle = new { path = bundlePath, bytes = new FileInfo(bundlePath).Length },
            measureCalls,
        },
        new JsonSerializerOptions { WriteIndented = true, PropertyNamingPolicy = JsonNamingPolicy.CamelCase }) + "\n",
    new UTF8Encoding(false));

var failed = summary.Count(s => !s.Ok);
Console.WriteLine($"[gate-c-cs] done: {summary.Count - failed}/{summary.Count} ok -> {outDir}");
Console.WriteLine($"[gate-c-cs] measureCalls={measureCalls} fontCheck={JsonSerializer.Serialize(fontCheck)}");
return failed == 0 ? 0 : 1;

static FontCheckResult RunFontCheck(SkiaMeasurer measurer)
{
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

static List<LayoutJob> LoadCases(string dir)
{
    var files = Directory.GetFiles(dir, "*.json").OrderBy(f => f, StringComparer.Ordinal).ToList();
    if (files.Count == 0) throw new InvalidDataException($"no case files in {dir}");

    var jobs = new List<LayoutJob>();
    foreach (var file in files)
    {
        using var doc = JsonDocument.Parse(File.ReadAllText(file));
        var root = doc.RootElement;
        if (!root.TryGetProperty("template", out var templateEl))
            throw new InvalidDataException($"{file}: missing template");
        var name = root.TryGetProperty("name", out var nameEl) && nameEl.ValueKind == JsonValueKind.String
            ? nameEl.GetString() ?? Path.GetFileNameWithoutExtension(file)
            : Path.GetFileNameWithoutExtension(file);
        var dataJson = root.TryGetProperty("data", out var dataEl) ? dataEl.GetRawText() : "{}";
        var optionsJson = root.TryGetProperty("options", out var optionsEl)
            ? optionsEl.GetRawText()
            : "{\"maxPages\":50,\"rowSpanHeight\":\"expand\"}";
        jobs.Add(new LayoutJob(name, templateEl.GetRawText(), dataJson, optionsJson));
    }
    return jobs;
}

static string? ArgValue(string[] args, string flag)
{
    for (var i = 0; i < args.Length - 1; i++)
    {
        if (args[i] == flag) return args[i + 1];
    }
    return null;
}

static string PlatformName()
{
    if (OperatingSystem.IsWindows()) return "windows";
    if (OperatingSystem.IsLinux()) return "linux";
    if (OperatingSystem.IsMacOS()) return "macos";
    return "unknown";
}

static string FindRepoRoot(string start)
{
    var dir = new DirectoryInfo(start);
    while (dir != null)
    {
        if (Directory.Exists(Path.Combine(dir.FullName, "report-designer")) &&
            Directory.Exists(Path.Combine(dir.FullName, "native-renderer")))
        {
            return dir.FullName;
        }
        dir = dir.Parent;
    }
    return Directory.GetCurrentDirectory();
}

internal sealed record LayoutJob(string Name, string TemplateJson, string DataJson, string OptionsJson);

internal sealed record CaseResult(int Index, string Name, bool Ok, long Ms, int Bytes, string? Error);

internal sealed class FontCheckResult
{
    public bool Checked { get; set; }
    public long SansSerifPixelDiffBytes { get; set; }
    public string? Reason { get; set; }
}

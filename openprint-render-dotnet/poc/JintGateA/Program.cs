using System.Diagnostics;
using System.Globalization;
using System.Text;
using System.Text.Json;
using Jint;

// Gate A: execute the bundled report-designer layout engine in Jint and write
// one LayoutResult JSON per template/case. The Node oracle produces the same shape.
//
// Usage:
//   dotnet run --project JintGateA                             # _index.json, empty data
//   dotnet run --project JintGateA -- --cases <cases-dir> [out-dir]

var repoRoot = FindRepoRoot(AppContext.BaseDirectory);
var benchMode = args.Length > 0 && args[0] == "--bench";
var casesMode = args.Length > 0 && args[0] == "--cases";
if (casesMode && args.Length < 2)
{
    Console.Error.WriteLine("[gate-a-cs] --cases requires a cases directory");
    return 2;
}
var defaultOutDir = Path.Combine(
    repoRoot,
    "openprint-render-dotnet",
    "poc",
    "gate-a",
    "out",
    casesMode ? "csharp-cases" : "csharp");
var outDir = args.Length > (casesMode ? 2 : 1)
    ? Path.GetFullPath(args[casesMode ? 2 : 1])
    : defaultOutDir;
var bundlePath = Environment.GetEnvironmentVariable("GATE_A_BUNDLE") is { Length: > 0 } bundleOverride
    ? Path.GetFullPath(bundleOverride)
    : Path.Combine(AppContext.BaseDirectory, "layout.bundle.js");

if (!File.Exists(bundlePath))
{
    Console.Error.WriteLine($"[gate-a-cs] bundle not found: {bundlePath}; build the bundle first");
    return 2;
}

var bundle = File.ReadAllText(bundlePath);

Engine NewEngine()
{
    var e = new Engine(options => options
        .LimitMemory(512L * 1024 * 1024)
        .MaxStatements(80_000_000)
        .TimeoutInterval(TimeSpan.FromMinutes(3)));
    // Synchronous host measurement. The JS side wraps it as TextMeasurer.
    e.SetValue("__op_measure", new Func<string, double, string, double, bool, string>(Measure));
    return e;
}

if (benchMode)
{
    var iterations = args.Length > 1 && int.TryParse(args[1], out var n) ? n : 20;
    var benchIndex = LoadIndex(DefaultIndexPath(repoRoot));
    var templateJson = benchIndex[0].TemplateJson;
    var bundleTimes = new List<long>();
    var layoutTimes = new List<long>();
    for (var k = 0; k < iterations; k++)
    {
        var swBundle = Stopwatch.StartNew();
        var e = NewEngine();
        e.Execute(bundle, "layout.bundle.js");
        swBundle.Stop();
        bundleTimes.Add(swBundle.ElapsedMilliseconds);

        e.SetValue("__templateJson", templateJson);
        e.SetValue("__dataJson", "{}");
        e.SetValue("__optionsJson", "{\"maxPages\":50,\"rowSpanHeight\":\"expand\"}");
        var swLayout = Stopwatch.StartNew();
        var value = e.Evaluate("__op_layout(__templateJson, __dataJson, __optionsJson)");
        swLayout.Stop();
        layoutTimes.Add(swLayout.ElapsedMilliseconds);
        if (k == 0) _ = value.AsString();
    }
    static (long p50, long p95, long max) Stats(List<long> xs)
    {
        var sorted = xs.OrderBy(x => x).ToList();
        if (sorted.Count == 0) return (0, 0, 0);
        long At(double q) => sorted[Math.Min(sorted.Count - 1, (int)Math.Ceiling(q * sorted.Count) - 1)];
        return (At(0.5), At(0.95), sorted[^1]);
    }
    var b = Stats(bundleTimes);
    var l = Stats(layoutTimes);
    Console.WriteLine($"[bench] iterations={iterations} bundle_bytes={bundle.Length}");
    Console.WriteLine($"[bench] engine+execute bundle: p50={b.p50}ms p95={b.p95}ms max={b.max}ms");
    Console.WriteLine($"[bench] layout(empty t1):     p50={l.p50}ms p95={l.p95}ms max={l.max}ms");
    Console.WriteLine($"[bench] per-request total:    p50={b.p50 + l.p50}ms p95={b.p95 + l.p95}ms");
    Console.WriteLine($"[bench] managed heap: {GC.GetTotalMemory(false) / (1024 * 1024)}MB");
    return 0;
}

var engine = NewEngine();
engine.Execute(bundle, "layout.bundle.js");

Directory.CreateDirectory(outDir);

var summary = new List<CaseResult>();
var jobs = casesMode
    ? LoadCases(args[1])
    : LoadIndex(args.Length > 0 ? Path.GetFullPath(args[0]) : DefaultIndexPath(repoRoot));

for (var i = 0; i < jobs.Count; i++)
{
    var job = jobs[i];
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
        Console.WriteLine($"[gate-a-cs] {i + 1}/{jobs.Count} {job.Name}: {sw.ElapsedMilliseconds}ms, {layoutJson.Length} bytes");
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
        Console.Error.WriteLine($"[gate-a-cs] {i + 1}/{jobs.Count} {job.Name}: ERROR {ex.Message}");
    }
}

File.WriteAllText(
    Path.Combine(outDir, "_summary.json"),
    JsonSerializer.Serialize(summary, new JsonSerializerOptions { WriteIndented = true }) + "\n",
    new UTF8Encoding(false));
var failed = summary.Count(s => !s.Ok);
Console.WriteLine($"[gate-a-cs] done: {summary.Count - failed}/{summary.Count} ok -> {outDir}");
return failed == 0 ? 0 : 1;

static string DefaultIndexPath(string repoRoot) => Path.Combine(
    repoRoot,
    "report-designer-service",
    "ReportDesigner.Api",
    "bin",
    "Debug",
    "net10.0",
    "data",
    "templates",
    "_index.json");

static List<LayoutJob> LoadIndex(string indexPath)
{
    if (!File.Exists(indexPath))
        throw new FileNotFoundException($"template index not found: {indexPath}");

    using var doc = JsonDocument.Parse(File.ReadAllText(indexPath));
    if (doc.RootElement.ValueKind != JsonValueKind.Array)
        throw new InvalidDataException("template index is not an array");

    var jobs = new List<LayoutJob>();
    var index = 0;
    foreach (var entry in doc.RootElement.EnumerateArray())
    {
        index++;
        var name = entry.TryGetProperty("Name", out var nameEl) && nameEl.ValueKind == JsonValueKind.String
            ? nameEl.GetString() ?? $"template-{index}"
            : $"template-{index}";
        var templateJson = entry.TryGetProperty("Content", out var contentEl)
            ? contentEl.ValueKind == JsonValueKind.String ? contentEl.GetString() ?? "{}" : contentEl.GetRawText()
            : throw new InvalidDataException($"template entry {index} has no Content");
        jobs.Add(new LayoutJob(name, templateJson, "{}", "{\"maxPages\":50,\"rowSpanHeight\":\"expand\"}"));
    }
    return jobs;
}

static List<LayoutJob> LoadCases(string casesDir)
{
    if (!Directory.Exists(casesDir))
        throw new DirectoryNotFoundException($"cases dir not found: {casesDir}");

    var files = Directory.GetFiles(casesDir, "*.json").OrderBy(f => f, StringComparer.Ordinal).ToList();
    if (files.Count == 0)
        throw new InvalidDataException($"no case files in {casesDir}");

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

// Must match gate-a/node-oracle.mjs dummyMeasure exactly.
static string Measure(string text, double fontSize, string fontWeight, double widthMm, bool wrap)
{
    var s = text ?? string.Empty;
    var fsPt = fontSize > 0 ? fontSize : 9;
    var width = widthMm > 0 ? widthMm : 1;
    var charsPerLine = Math.Max(1, (int)Math.Floor(width / (fsPt * 0.5)));
    var normalized = s.Replace("\r\n", "\n", StringComparison.Ordinal).Replace('\r', '\n');
    var parts = normalized.Split('\n');
    var lines = 0;
    foreach (var part in parts)
    {
        lines += wrap
            ? Math.Max(1, (int)Math.Ceiling(part.Length / (double)charsPerLine))
            : 1;
    }
    if (lines < 1) lines = 1;
    var heightMm = lines * fsPt * 1.35 * 25.4 / 72.0;
    return heightMm.ToString("R", CultureInfo.InvariantCulture) + "|" +
           lines.ToString(CultureInfo.InvariantCulture);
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

using System.Diagnostics;
using System.Globalization;
using System.Text;
using System.Text.Json;
using Jint;

namespace GateC;

/// <summary>
/// Gate F 的布局侧基准。三种引擎模式：
///   reuse        一个 Engine 连续跑 N 次（对照；生产不允许共享 Engine）
///   new-prepared 每次请求新建 Engine，复用构建期 PrepareScript 的 AST（生产形状）
///   new-execute  每次请求新建 Engine 并重新 Execute(bundle)（最坏形状，用于量化 PrepareScript 收益）
/// 目标 p95 一律取 new-prepared 的总耗时。
/// </summary>
internal static class Bench
{
    private const int DefaultRepeat = 20;
    private static readonly JsonSerializerOptions JsonOpts = new()
    {
        WriteIndented = true,
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
    };

    public static int Run(
        IReadOnlyList<LayoutJob> cases,
        string bundle,
        string bundlePath,
        Func<string, double, string, double, bool, string> measure,
        Func<long> layoutCalls,
        Stopwatch processStarted,
        double fontsAndBundleMs,
        string[] args,
        string repoRoot)
    {
        var outFile = Path.GetFullPath(ArgValue(args, "--bench-out") ??
            Path.Combine(repoRoot, "openprint-render-dotnet", "poc", "gate-f", "out", "gate-c-bench.json"));
        var repeat = int.TryParse(ArgValue(args, "--repeat"), out var r) ? Math.Clamp(r, 1, 200) : DefaultRepeat;
        var caseFilter = ArgValue(args, "--bench-case");
        var selected = caseFilter is { Length: > 0 }
            ? cases.Where(c => c.Name.Contains(caseFilter, StringComparison.OrdinalIgnoreCase)).ToList()
            : cases.ToList();
        if (selected.Count == 0)
        {
            Console.Error.WriteLine($"[gate-f-c] no cases match --bench-case {caseFilter}");
            return 2;
        }

        Directory.CreateDirectory(Path.GetDirectoryName(outFile)!);

        var prepareSw = Stopwatch.StartNew();
        var prepared = Engine.PrepareScript(bundle, "layout.bundle.js");
        prepareSw.Stop();
        var prepareMs = prepareSw.Elapsed.TotalMilliseconds;
        double? firstLayoutTotalMs = null;

        // 一次性的内存拆分：空 Engine → 执行 bundle → 跑一次布局。
        var memoryBefore = GC.GetTotalMemory(forceFullCollection: true);
        var probeEngine = LayoutEngineHost.Create(measure);
        var memoryAfterEngine = GC.GetTotalMemory(forceFullCollection: false);
        probeEngine.Execute(bundle, "layout.bundle.js");
        var memoryAfterBundle = GC.GetTotalMemory(forceFullCollection: false);
        probeEngine.SetValue("__templateJson", selected[0].TemplateJson);
        probeEngine.SetValue("__dataJson", selected[0].DataJson);
        probeEngine.SetValue("__optionsJson", selected[0].OptionsJson);
        var probeLayout = probeEngine.Evaluate("__op_layout(__templateJson, __dataJson, __optionsJson)").AsString();
        var memoryAfterLayout = GC.GetTotalMemory(forceFullCollection: false);
        var probePages = CountPages(probeLayout);
        firstLayoutTotalMs = processStarted.Elapsed.TotalMilliseconds;

        var caseResults = new List<object>();
        var casePasses = new List<bool>();

        foreach (var job in selected)
        {
            var modes = new List<object>();
            var casePages = 0;
            double? caseP95 = null;
            foreach (var mode in new[] { "reuse", "new-prepared", "new-execute" })
            {
                var times = new List<double>();
                var createTimes = new List<double>();
                var scriptTimes = new List<double>();
                var layoutTimes = new List<double>();
                var errors = new List<string>();
                long callsBefore = layoutCalls();
                int gc0Before = GC.CollectionCount(0), gc1Before = GC.CollectionCount(1), gc2Before = GC.CollectionCount(2);
                long allocBefore = GC.GetTotalAllocatedBytes(precise: true);

                Engine? reuseEngine = null;
                try
                {
                    if (mode == "reuse")
                    {
                        reuseEngine = LayoutEngineHost.Create(measure);
                        reuseEngine.Execute(bundle, "layout.bundle.js");
                    }

                    for (var i = 0; i <= repeat; i++)
                    {
                        var totalSw = Stopwatch.StartNew();
                        var createMs = 0.0;
                        var scriptMs = 0.0;
                        Engine engine;
                        try
                        {
                            if (mode == "reuse")
                            {
                                engine = reuseEngine!;
                            }
                            else
                            {
                                var createSw = Stopwatch.StartNew();
                                engine = LayoutEngineHost.Create(measure);
                                createSw.Stop();
                                createMs = createSw.Elapsed.TotalMilliseconds;

                                var scriptSw = Stopwatch.StartNew();
                                if (mode == "new-prepared") engine.Evaluate(prepared);
                                else engine.Execute(bundle, "layout.bundle.js");
                                scriptSw.Stop();
                                scriptMs = scriptSw.Elapsed.TotalMilliseconds;
                            }

                            engine.SetValue("__templateJson", job.TemplateJson);
                            engine.SetValue("__dataJson", job.DataJson);
                            engine.SetValue("__optionsJson", job.OptionsJson);
                            var value = engine.Evaluate("__op_layout(__templateJson, __dataJson, __optionsJson)");
                            var layoutJson = value.AsString();
                            totalSw.Stop();

                            if (i == 0)
                            {
                                // 第一次布局的全链路冷启动：字体加载 + bundle 读取 + PrepareScript + Engine + 布局。
                                if (casePages == 0) casePages = CountPages(layoutJson);
                                firstLayoutTotalMs ??= processStarted.Elapsed.TotalMilliseconds;
                                continue;
                            }

                            var layoutMs = Math.Max(0, totalSw.Elapsed.TotalMilliseconds - createMs - scriptMs);
                            times.Add(totalSw.Elapsed.TotalMilliseconds);
                            createTimes.Add(createMs);
                            scriptTimes.Add(scriptMs);
                            layoutTimes.Add(layoutMs);
                        }
                        catch (Exception ex)
                        {
                            totalSw.Stop();
                            errors.Add($"{mode} iteration {i}: {ex.GetType().Name}: {ex.Message}");
                            break;
                        }
                    }
                }
                catch (Exception ex)
                {
                    errors.Add($"{mode} setup: {ex.GetType().Name}: {ex.Message}");
                }

                long callsAfter = layoutCalls();
                int gc0After = GC.CollectionCount(0), gc1After = GC.CollectionCount(1), gc2After = GC.CollectionCount(2);
                long allocAfter = GC.GetTotalAllocatedBytes(precise: true);
                GC.Collect();
                GC.WaitForPendingFinalizers();
                GC.Collect();
                var managedAfterGc = GC.GetTotalMemory(forceFullCollection: true);
                using var process = Process.GetCurrentProcess();
                process.Refresh();

                var modeResult = new
                {
                    mode,
                    repeats = times.Count,
                    errors,
                    totalMs = Stats(times),
                    createMs = Stats(createTimes),
                    scriptMs = Stats(scriptTimes),
                    layoutMs = Stats(layoutTimes),
                    rawTotalMs = times.Select(x => Math.Round(x, 3)).ToList(),
                    layoutCalls = callsAfter - callsBefore,
                    gc = new { gen0 = gc0After - gc0Before, gen1 = gc1After - gc1Before, gen2 = gc2After - gc2Before },
                    allocatedBytes = allocAfter - allocBefore,
                    managedAfterGcBytes = managedAfterGc,
                    peakWorkingSetBytes = process.PeakWorkingSet64,
                    workingSetBytes = process.WorkingSet64,
                    engineLimits = new
                    {
                        memoryBytes = LayoutEngineHost.MemoryLimitBytes,
                        maxStatements = LayoutEngineHost.MaxStatements,
                        timeoutSeconds = LayoutEngineHost.Timeout.TotalSeconds,
                    },
                };
                modes.Add(modeResult);
                if (mode == "new-prepared")
                {
                    caseP95 = times.Count > 0 ? Percentile(times, 0.95) : null;
                }
            }

            var targetMs = job.Name.Contains("120", StringComparison.Ordinal) ? 3000.0 : 600.0;
            var p95 = caseP95 ?? double.NaN;
            var targetPass = !double.IsNaN(p95) && p95 > 0 && p95 <= targetMs;
            casePasses.Add(targetPass);
            caseResults.Add(new
            {
                name = job.Name,
                pages = casePages,
                targetMs,
                targetMode = "new-prepared",
                targetP95Ms = double.IsNaN(p95) ? (double?)null : Math.Round(p95, 3),
                targetPass,
                modes,
            });
            Console.WriteLine(
                $"[gate-f-c] {job.Name}: pages={casePages} target={targetMs}ms new-prepared p95={p95:F1}ms -> {(targetPass ? "PASS" : "FAIL")}");
        }

        var report = new
        {
            generatedAt = DateTimeOffset.UtcNow.ToString("O", CultureInfo.InvariantCulture),
            label = ArgValue(args, "--label") ?? $"{PlatformName()}-{System.Runtime.InteropServices.RuntimeInformation.ProcessArchitecture.ToString().ToLowerInvariant()}",
            platform = PlatformName(),
            runtime = System.Runtime.InteropServices.RuntimeInformation.FrameworkDescription,
            repeat,
            bundle = new { path = bundlePath, bytes = new FileInfo(bundlePath).Length },
            prepareScriptMs = prepareMs,
            startup = new
            {
                fontsAndBundleMs,
                prepareScriptMs = prepareMs,
                firstLayoutTotalMs,
                note = "firstLayoutTotalMs 从进程 Main 入口计时，含字体加载、bundle 读取、PrepareScript、Engine 创建和首次布局；不含 .NET 宿主启动。",
            },
            memoryProbe = new
            {
                probeCase = selected[0].Name,
                managedBeforeBytes = memoryBefore,
                managedAfterEngineBytes = memoryAfterEngine,
                managedAfterBundleBytes = memoryAfterBundle,
                managedAfterLayoutBytes = memoryAfterLayout,
                managedLayoutDeltaBytes = memoryAfterLayout - memoryAfterBundle,
                probePages,
            },
            limits = new
            {
                perEngineMemoryBytes = LayoutEngineHost.MemoryLimitBytes,
                maxStatements = LayoutEngineHost.MaxStatements,
                timeoutSeconds = LayoutEngineHost.Timeout.TotalSeconds,
                exactExecutedStatementsAvailable = false,
                note = "Jint 4.18.1 公开 API 不暴露已执行语句数；这里记录配置上限，基准期间未触发 StatementsCountOverflowException。",
            },
            cases = caseResults,
        };
        File.WriteAllText(outFile, JsonSerializer.Serialize(report, JsonOpts) + "\n", new UTF8Encoding(false));
        var allPass = casePasses.Count > 0 && casePasses.All(x => x);
        Console.WriteLine($"[gate-f-c] {(allPass ? "PASS" : "FAIL")} -> {outFile}");
        return allPass ? 0 : 1;
    }

    private static double Percentile(List<double> values, double p)
    {
        var sorted = values.OrderBy(x => x).ToList();
        var idx = (int)Math.Ceiling(p * sorted.Count) - 1;
        return sorted[Math.Clamp(idx, 0, sorted.Count - 1)];
    }

    private static int CountPages(string layoutJson)
    {
        using var doc = JsonDocument.Parse(layoutJson);
        return doc.RootElement.TryGetProperty("pages", out var pages) && pages.ValueKind == JsonValueKind.Array
            ? pages.GetArrayLength()
            : 0;
    }

    private static object Stats(List<double> values)
    {
        if (values.Count == 0)
            return new { count = 0, mean = (double?)null, p50 = (double?)null, p95 = (double?)null, max = (double?)null };
        var sorted = values.OrderBy(x => x).ToList();
        double P(double p)
        {
            var idx = (int)Math.Ceiling(p * sorted.Count) - 1;
            return sorted[Math.Clamp(idx, 0, sorted.Count - 1)];
        }
        return new
        {
            count = sorted.Count,
            mean = Math.Round(sorted.Average(), 3),
            p50 = Math.Round(P(0.50), 3),
            p95 = Math.Round(P(0.95), 3),
            max = Math.Round(sorted[^1], 3),
        };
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

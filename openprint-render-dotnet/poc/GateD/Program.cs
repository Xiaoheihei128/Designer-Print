using System.Diagnostics;
using System.Net;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using GateB;
using GateC;
using GateD;
using Jint;
using SkiaSharp;
using ZXing;

namespace GateD;

internal static class Program
{
    private static readonly JsonSerializerOptions JsonOpts = new()
    {
        PropertyNameCaseInsensitive = true,
        WriteIndented = true,
    };

    private sealed record CaseJob(string Seq, string Name, LayoutResultDto Layout);

    private sealed record ExpectedCode(string Value, string Kind);

    private static int Main(string[] args)
    {
        var processStarted = Stopwatch.StartNew();
        var opts = Cli.Parse(args);
        if (opts.ShowHelp)
        {
            Console.WriteLine("""
                usage: GateD [options]
                  --cases <dir>       LayoutResult 案例目录（默认 poc/gate-c/out/csharp-cases）
                  --fixtures <dir>    Gate A 案例（含 data，用于扫码期望值；默认 poc/gate-a/out/cases）
                  --out <dir>         PNG 输出目录（默认 poc/gate-d/out/csharp-png）
                  --font-dir <dir>    字体目录（默认 runtime/fonts）
                  --font-map <file>   族名映射（默认 poc/gate-d/font-map.json）
                  --dpi <list>        渲染 dpi（默认 96,192）
                  --select <list>     案例序号（默认 02,03,07,08,11,31,33,34）
                  --format <png|jpeg> 请求格式（默认 png；含码模板会强制 png）
                  --quality <n>       jpeg 质量（默认 92）
                  --scan              渲染 96/144/192/288 并解码 CODE128/QR
                  --scan-dpi <list>   （默认 96,144,192,288）
                  --policy            运行图片/SSRF/SVG 策略测试
                  --decode <dir>      解码目录下所有 png/jpg 的 CODE128/QR（对照 Node 基线可扫性）
                  --bench             Gate F：渲染 p95 / 并发 2 / 峰值内存（不写普通 PNG 目录）
                  --bench-case <seq>  基准案例编号（默认 02；单页 sample-01）
                  --bench-page <n>    基准页下标（默认 0）
                  --bench-dpi <n>     基准 dpi（默认 192）
                  --bench-repeat <n>  单线程与每个并发 worker 的测量次数（默认 20）
                  --bench-concurrency <n> 并发 worker 数（默认 2）
                  --bench-out <file>  基准 JSON（默认 poc/gate-f/out/gate-d-bench.json）
                  --pipeline          Gate F：布局(Jint)+绘制(Skia)+PNG 的 /preview 端到端基准
                  --pipeline-cases <dir> 模板/数据目录（默认 poc/gate-f/cases）
                  --pipeline-bundle <file> layout.bundle.js（默认 poc/gate-c/dist/layout.bundle.js）
                  --pipeline-case <substr> 只跑名称包含该子串的用例
                  --pipeline-page <n> 绘制页下标（默认 0）
                  --pipeline-out <file> 管线 JSON（默认 poc/gate-f/out/gate-pipeline-bench.json）
                  --bench-repeat <n>  管线/渲染测量次数（默认 20）
                  --bench-dpi <n>     管线/渲染 dpi（默认 192）
                """);
            return 0;
        }

        FontRegistry fonts;
        try
        {
            fonts = new FontRegistry(opts.FontDir, opts.FontMap);
            var fontCheck = fonts.FontCheck();
            Console.WriteLine($"[gate-d] fonts OK: {string.Join(", ", fonts.Fonts.Select(f => f.File))}");
            Console.WriteLine($"[gate-d] fontCheck: {JsonSerializer.Serialize(fontCheck, JsonOpts)}");
        }
        catch (Exception ex)
        {
            Console.Error.WriteLine($"[gate-d] FONT_SETUP_FAILED: {ex.Message}");
            return 3;
        }

        using (fonts)
        {
            if (opts.FontMetricsOut is { Length: > 0 } metricsOut)
            {
                var rows = fonts.ProbeVerticalMetrics();
                Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(metricsOut))!);
                File.WriteAllText(metricsOut, JsonSerializer.Serialize(rows, JsonOpts) + "\n");
                Console.WriteLine($"[gate-d] font metrics -> {metricsOut}");
                return 0;
            }
            var images = new ImageRenderer(svgFonts: fonts);
            var text = new TextRenderer(fonts);
            var shapes = new ShapeRenderer();
            var controls = new ControlRenderer(fonts, text, images, shapes);
            var tables = new TableRenderer(fonts, text, images, controls);
            var pages = new PageRenderer(fonts, controls, tables);

            if (opts.Pipeline)
            {
                return RunPipeline(opts, pages, processStarted);
            }
            if (opts.Bench)
            {
                return RunBench(opts, pages, processStarted);
            }

            var exit = 0;
            if (opts.DecodeDir is { Length: > 0 } decodeDir)
            {
                DecodeDirectory(decodeDir);
                return 0;
            }
            if (!opts.SkipRender)
            {
                exit |= RenderCases(opts, fonts, pages);
            }
            if (opts.Scan)
            {
                exit |= RunScan(opts, fonts, pages);
            }
            if (opts.Policy)
            {
                exit |= RunPolicy(opts);
            }
            return exit;
        }
    }

    /// <summary>
    /// Gate F 的 /preview 端到端基准：模板/数据 → Jint 布局 → LayoutResult → Skia 绘制 → PNG。
    /// 每次迭代新建 Engine（生产形状：Engine 不是线程安全的），PrepareScript 只做一次。
    /// 不含 HTTP 监听/鉴权/队列/网络传输，这些是宿主层固定开销，PoC 尚无宿主。
    /// </summary>
    private static int RunPipeline(Cli opts, PageRenderer renderer, Stopwatch processStarted)
    {
        var startupBeforePipelineMs = processStarted.Elapsed.TotalMilliseconds;
        var inputs = LoadPipelineInputs(opts.PipelineCases, opts.PipelineCase, out var loadErrors);
        foreach (var err in loadErrors) Console.Error.WriteLine($"[gate-f-p] {err}");
        if (inputs.Count == 0) return 2;

        if (!File.Exists(opts.PipelineBundle))
        {
            Console.Error.WriteLine($"[gate-f-p] bundle not found: {opts.PipelineBundle}");
            return 2;
        }

        using var measurer = new SkiaMeasurer(opts.FontDir);
        if (measurer.Loaded.Count != 4 || measurer.Missing.Count > 0)
        {
            Console.Error.WriteLine(
                $"[gate-f-p] FONT_SETUP_FAILED: loaded={measurer.Loaded.Count}, missing=[{string.Join(", ", measurer.Missing)}]");
            return 2;
        }

        var bundle = File.ReadAllText(opts.PipelineBundle);
        var prepareSw = Stopwatch.StartNew();
        var prepared = Engine.PrepareScript(bundle, "layout.bundle.js");
        prepareSw.Stop();
        var loadScript = new Action<Engine>(e => e.Evaluate(prepared));

        var measureCalls = 0L;
        var measure = LayoutHostMeasure.Create(measurer, () => measureCalls++);
        var dpi = opts.BenchDpi;
        double? firstPreviewTotalMs = null;
        var caseResults = new List<object>();
        var casePasses = new List<bool>();
        var allErrors = new List<string>();

        foreach (var input in inputs)
        {
            var totals = new List<double>();
            var engineTimes = new List<double>();
            var scriptTimes = new List<double>();
            var layoutTimes = new List<double>();
            var parseTimes = new List<double>();
            var renderTimes = new List<double>();
            var encodeTimes = new List<double>();
            var errors = new List<string>();
            long callsBefore = measureCalls;
            int gc0Before = GC.CollectionCount(0), gc1Before = GC.CollectionCount(1), gc2Before = GC.CollectionCount(2);
            long allocBefore = GC.GetTotalAllocatedBytes(precise: true);
            var pages = 0;
            var pageIndex = 0;
            var pageNo = 0;
            PipelineSample? last = null;

            for (var i = 0; i <= opts.BenchRepeat; i++)
            {
                try
                {
                    var s = PipelineOnce(input, loadScript, renderer, measure, dpi, opts.PipelinePage);
                    if (i == 0)
                    {
                        // 第一次迭代是预热：字体 shaping 缓存、JIT、Skia 初始化都计入冷启动。
                        pages = s.Pages;
                        pageIndex = s.PageIndex;
                        pageNo = s.PageNo;
                        last = s;
                        firstPreviewTotalMs ??= processStarted.Elapsed.TotalMilliseconds;
                        continue;
                    }

                    totals.Add(s.TotalMs);
                    engineTimes.Add(s.EngineMs);
                    scriptTimes.Add(s.ScriptMs);
                    layoutTimes.Add(s.LayoutMs);
                    parseTimes.Add(s.ParseMs);
                    renderTimes.Add(s.RenderMs);
                    encodeTimes.Add(s.EncodeMs);
                    last = s;
                }
                catch (Exception ex)
                {
                    errors.Add($"iteration {i}: {ex.GetType().Name}: {ex.Message}");
                    break;
                }
            }

            // engineTimes 含 Engine 构造 + 执行 PrepareScript 的 AST；layout/parse/render/encode 已独立计时。
            var p95 = totals.Count > 0 ? Percentile(totals, 0.95) : double.NaN;
            var layoutP95 = layoutTimes.Count > 0 ? Percentile(layoutTimes, 0.95) : double.NaN;
            var renderP95 = renderTimes.Count > 0 ? Percentile(renderTimes, 0.95) : double.NaN;
            var encodeP95 = encodeTimes.Count > 0 ? Percentile(encodeTimes, 0.95) : double.NaN;
            var targetMs = 3000.0;
            var pass = !double.IsNaN(p95) && p95 > 0 && p95 <= targetMs && errors.Count == 0;
            casePasses.Add(pass);
            if (errors.Count > 0) allErrors.AddRange(errors.Select(e => $"{input.Name}: {e}"));
            caseResults.Add(new
            {
                name = input.Name,
                file = input.Seq,
                pages,
                pageIndex,
                pageNo,
                dpi,
                targetMs,
                targetP95Ms = double.IsNaN(p95) ? (double?)null : Math.Round(p95, 3),
                targetPass = pass,
                repeats = totals.Count,
                errors,
                measureCalls = measureCalls - callsBefore,
                totalMs = Stats(totals),
                engineCreateMs = Stats(engineTimes),
                scriptMs = Stats(scriptTimes),
                layoutMs = Stats(layoutTimes),
                parseMs = Stats(parseTimes),
                renderMs = Stats(renderTimes),
                encodeMs = Stats(encodeTimes),
                gc = new
                {
                    gen0 = GC.CollectionCount(0) - gc0Before,
                    gen1 = GC.CollectionCount(1) - gc1Before,
                    gen2 = GC.CollectionCount(2) - gc2Before,
                },
                allocatedBytes = GC.GetTotalAllocatedBytes(precise: true) - allocBefore,
                rawTotalMs = totals.Select(x => Math.Round(x, 3)).ToList(),
                lastSample = last is null ? (object?)null : new
                {
                    bytes = last.Bytes,
                    widthPx = last.Width,
                    heightPx = last.Height,
                },
            });
            Console.WriteLine(
                $"[gate-f-p] {input.Name}: pages={pages} p95={p95:F1}ms (layout={layoutP95:F1}ms render={renderP95:F1}ms encode={encodeP95:F1}ms) -> {(pass ? "PASS" : "FAIL")}");
        }

        // 并发全链路：每个 worker 独立 Engine + 绘制栈 + 字体注册；
        // 峰值内存比生产（共享字体）更保守，用作 ≤2GB 的上界。
        var concInput = inputs.FirstOrDefault(x => x.Name.Contains("a4", StringComparison.OrdinalIgnoreCase)) ?? inputs[0];
        var concTimes = new List<double>();
        var concErrors = new List<string>();
        var concWallMs = 0.0;
        var concThroughput = 0.0;
        long concPeakBytes = 0;
        var concStacks = new List<(SkiaMeasurer Measurer, RenderStack Stack)>();
        try
        {
            for (var w = 0; w < opts.BenchConcurrency; w++)
                concStacks.Add((new SkiaMeasurer(opts.FontDir), BuildStack(opts.FontDir, opts.FontMap)));

            using var barrier = new Barrier(concStacks.Count);
            var tasks = concStacks.Select(worker => Task.Run(() =>
            {
                var times = new List<double>();
                var errors = new List<string>();
                try
                {
                    var workerMeasure = LayoutHostMeasure.Create(worker.Measurer);
                    barrier.SignalAndWait();
                    for (var i = 0; i < opts.BenchRepeat; i++)
                    {
                        var sample = PipelineOnce(concInput, loadScript, worker.Stack.Renderer, workerMeasure, dpi, opts.PipelinePage);
                        times.Add(sample.TotalMs);
                    }
                }
                catch (Exception ex)
                {
                    errors.Add($"{ex.GetType().Name}: {ex.Message}");
                }
                return (times, errors);
            })).ToArray();

            var wallSw = Stopwatch.StartNew();
            try
            {
                Task.WaitAll(tasks);
            }
            catch (AggregateException ex)
            {
                concErrors.AddRange(ex.Flatten().InnerExceptions.Select(e => $"{ex.GetType().Name}: {e.Message}"));
            }
            wallSw.Stop();
            concWallMs = wallSw.Elapsed.TotalMilliseconds;
            foreach (var t in tasks)
            {
                if (!t.IsCompletedSuccessfully) continue;
                concTimes.AddRange(t.Result.times);
                concErrors.AddRange(t.Result.errors);
            }
            if (concTimes.Count > 0 && concWallMs > 0)
                concThroughput = concTimes.Count / (concWallMs / 1000.0);
        }
        catch (Exception ex)
        {
            concErrors.Add($"concurrency setup: {ex.GetType().Name}: {ex.Message}");
        }
        finally
        {
            foreach (var s in concStacks)
            {
                s.Stack.Dispose();
                s.Measurer.Dispose();
            }
        }
        using (var concProcess = Process.GetCurrentProcess())
        {
            concProcess.Refresh();
            concPeakBytes = concProcess.PeakWorkingSet64;
        }
        var concPass = concErrors.Count == 0 &&
                       concTimes.Count == opts.BenchConcurrency * opts.BenchRepeat &&
                       concPeakBytes <= 2L * 1024 * 1024 * 1024;
        Console.WriteLine(
            $"[gate-f-p] concurrency {opts.BenchConcurrency}x{opts.BenchRepeat} on {concInput.Name}: {concTimes.Count} done, {concErrors.Count} err, peak={(concPeakBytes / 1048576.0):F0}MB -> {(concPass ? "PASS" : "FAIL")}");

        using var process = Process.GetCurrentProcess();
        process.Refresh();
        var peakWorkingSetBytes = process.PeakWorkingSet64;
        GC.Collect();
        GC.WaitForPendingFinalizers();
        GC.Collect();
        var managedAfterGc = GC.GetTotalMemory(forceFullCollection: true);

        var previewPass = casePasses.Count > 0 && casePasses.All(x => x) && allErrors.Count == 0;
        var passAll = previewPass && concPass;
        var report = new
        {
            generatedAt = DateTimeOffset.UtcNow.ToString("O"),
            label = opts.BenchLabel,
            platform = Environment.OSVersion.Platform.ToString(),
            os = Environment.OSVersion.VersionString,
            dotnet = Environment.Version.ToString(),
            bundle = new { path = opts.PipelineBundle, bytes = new FileInfo(opts.PipelineBundle).Length },
            prepareScriptMs = Math.Round(prepareSw.Elapsed.TotalMilliseconds, 3),
            startup = new
            {
                startupBeforePipelineMs = Math.Round(startupBeforePipelineMs, 3),
                firstPreviewTotalMs = firstPreviewTotalMs is null ? (double?)null : Math.Round(firstPreviewTotalMs.Value, 3),
                note = "firstPreviewTotalMs 从进程 Main 入口计时，含字体加载/FontCheck/绘制栈构造、bundle 读取、PrepareScript、首次布局+绘制+PNG；不含 .NET 宿主启动与 HTTP 传输。",
            },
            targets = new { previewP95Ms = 3000, coldStartMs = 5000 },
            dpi,
            pageIndex = opts.PipelinePage,
            repeat = opts.BenchRepeat,
            concurrency = new
            {
                caseName = concInput.Name,
                workers = opts.BenchConcurrency,
                iterationsPerWorker = opts.BenchRepeat,
                completed = concTimes.Count,
                failed = concErrors.Count,
                errors = concErrors,
                wallMs = Math.Round(concWallMs, 3),
                throughputPagesPerSec = Math.Round(concThroughput, 3),
                totalMs = Stats(concTimes),
                peakWorkingSetBytes = concPeakBytes,
                pass = concPass,
                note = "全链路并发（每个 worker 独立 Jint Engine + 绘制栈 + 字体注册）；内存峰值比生产共享字体更保守。",
            },
            peakWorkingSetBytes,
            managedAfterGcBytes = managedAfterGc,
            cases = caseResults,
            pass = passAll,
            checks = new
            {
                previewP95 = previewPass,
                noErrors = allErrors.Count == 0 && concErrors.Count == 0,
                coldStart = firstPreviewTotalMs is null || firstPreviewTotalMs <= 5000,
                concurrencyNoOom = concPass,
            },
        };

        var outFile = Path.GetFullPath(opts.PipelineOut);
        Directory.CreateDirectory(Path.GetDirectoryName(outFile)!);
        File.WriteAllText(outFile, JsonSerializer.Serialize(report, JsonOpts) + "\n", new UTF8Encoding(false));
        Console.WriteLine($"[gate-f-p] {(passAll ? "PASS" : "FAIL")} -> {outFile}");
        return passAll ? 0 : 1;
    }

    private sealed record PipelineSample(
        double TotalMs,
        double EngineMs,
        double ScriptMs,
        double LayoutMs,
        double ParseMs,
        double RenderMs,
        double EncodeMs,
        int Bytes,
        int Width,
        int Height,
        int Pages,
        int PageIndex,
        int PageNo);

    /// <summary>
    /// 一次完整的 /preview 管线：新 Engine → 执行 prepared AST → 布局 → 反序列化 → 绘制 → PNG。
    /// </summary>
    private static PipelineSample PipelineOnce(
        PipelineInput input,
        Action<Engine> loadScript,
        PageRenderer renderer,
        Func<string, double, string, double, bool, string> measure,
        int dpi,
        int pageIndex)
    {
        var totalSw = Stopwatch.StartNew();
        var engineSw = Stopwatch.StartNew();
        var engine = LayoutEngineHost.Create(measure);
        engineSw.Stop();
        var scriptSw = Stopwatch.StartNew();
        loadScript(engine);
        scriptSw.Stop();
        engine.SetValue("__templateJson", input.TemplateJson);
        engine.SetValue("__dataJson", input.DataJson);
        engine.SetValue("__optionsJson", input.OptionsJson);

        var layoutSw = Stopwatch.StartNew();
        var layoutJson = engine.Evaluate("__op_layout(__templateJson, __dataJson, __optionsJson)").AsString();
        layoutSw.Stop();

        var parseSw = Stopwatch.StartNew();
        var layout = JsonSerializer.Deserialize<LayoutResultDto>(layoutJson, JsonOpts)
                     ?? throw new InvalidOperationException("layout deserialize returned null");
        parseSw.Stop();
        if (layout.Pages.Count == 0)
            throw new InvalidOperationException("layout produced no pages");

        var idx = Math.Min(pageIndex, layout.Pages.Count - 1);
        var page = layout.Pages[idx];
        OutputEncoder.AssertOutputBudget(layout, dpi, layout.Pages.Count);
        var format = OutputEncoder.ResolveFormat("png", layout);
        var sample = RenderOnce(renderer, new CaseJob(input.Seq, input.Name, layout), page, dpi, format);
        totalSw.Stop();

        return new PipelineSample(
            totalSw.Elapsed.TotalMilliseconds,
            engineSw.Elapsed.TotalMilliseconds,
            scriptSw.Elapsed.TotalMilliseconds,
            layoutSw.Elapsed.TotalMilliseconds,
            parseSw.Elapsed.TotalMilliseconds,
            sample.RenderMs,
            sample.EncodeMs,
            sample.Bytes,
            sample.Width,
            sample.Height,
            layout.Pages.Count,
            page.Index,
            page.PageNo);
    }

    private sealed record PipelineInput(string Seq, string Name, string TemplateJson, string DataJson, string OptionsJson);

    private static List<PipelineInput> LoadPipelineInputs(string dir, string filter, out List<string> errors)
    {
        errors = new List<string>();
        var inputs = new List<PipelineInput>();
        if (!Directory.Exists(dir))
        {
            errors.Add($"pipeline cases dir not found: {dir}");
            return inputs;
        }
        foreach (var file in Directory.GetFiles(dir, "*.json").OrderBy(f => f, StringComparer.Ordinal))
        {
            using var doc = JsonDocument.Parse(File.ReadAllText(file));
            var root = doc.RootElement;
            if (!root.TryGetProperty("template", out var templateEl))
            {
                errors.Add($"{Path.GetFileName(file)}: missing template");
                continue;
            }
            var name = root.TryGetProperty("name", out var nameEl) && nameEl.ValueKind == JsonValueKind.String
                ? nameEl.GetString() ?? Path.GetFileNameWithoutExtension(file)
                : Path.GetFileNameWithoutExtension(file);
            if (filter is { Length: > 0 } && !name.Contains(filter, StringComparison.OrdinalIgnoreCase))
                continue;
            var dataJson = root.TryGetProperty("data", out var dataEl) ? dataEl.GetRawText() : "{}";
            var optionsJson = root.TryGetProperty("options", out var optionsEl)
                ? optionsEl.GetRawText()
                : "{\"maxPages\":50,\"rowSpanHeight\":\"expand\"}";
            inputs.Add(new PipelineInput(Path.GetFileNameWithoutExtension(file), name, templateEl.GetRawText(), dataJson, optionsJson));
        }
        if (inputs.Count == 0) errors.Add($"no pipeline cases in {dir}" + (filter is { Length: > 0 } ? $" matching {filter}" : ""));
        return inputs;
    }

    private static int RunBench(Cli opts, PageRenderer renderer, Stopwatch processStarted)
    {
        var startupBeforeBenchMs = processStarted.Elapsed.TotalMilliseconds;
        var jobs = LoadCases(opts.CasesDir, new[] { opts.BenchCase }, out var loadErrors);
        foreach (var err in loadErrors) Console.Error.WriteLine($"[gate-f-d] {err}");
        if (jobs.Count == 0) return 2;

        var job = jobs[0];
        if (opts.BenchPageIndex < 0 || opts.BenchPageIndex >= job.Layout.Pages.Count)
        {
            Console.Error.WriteLine(
                $"[gate-f-d] case {job.Seq} has {job.Layout.Pages.Count} page(s); --bench-page {opts.BenchPageIndex} out of range");
            return 2;
        }

        var page = job.Layout.Pages[opts.BenchPageIndex];
        var dpi = opts.BenchDpi;
        var format = OutputEncoder.ResolveFormat("png", job.Layout);
        OutputEncoder.AssertOutputBudget(job.Layout, dpi, job.Layout.Pages.Count);

        // 预热：字体/图片缓存、JIT、Skia 初始化都算在冷启动里，不计入 steady-state p95。
        var warm = RenderOnce(renderer, job, page, dpi, format);
        var firstRenderTotalMs = processStarted.Elapsed.TotalMilliseconds;

        var singleTimes = new List<double>();
        var singleRender = new List<double>();
        var singleEncode = new List<double>();
        var singleBytes = new List<int>();
        var singleErrors = new List<string>();
        var lastSample = warm;
        for (var i = 0; i < opts.BenchRepeat; i++)
        {
            try
            {
                var s = RenderOnce(renderer, job, page, dpi, format);
                lastSample = s;
                singleTimes.Add(s.TotalMs);
                singleRender.Add(s.RenderMs);
                singleEncode.Add(s.EncodeMs);
                singleBytes.Add(s.Bytes);
            }
            catch (Exception ex)
            {
                singleErrors.Add($"single iteration {i}: {ex.GetType().Name}: {ex.Message}");
                break;
            }
        }

        // 并发：每个 worker 独立 FontRegistry + 绘制栈，避免 ImageRenderer 的 Dictionary 竞争。
        // 生产宿主会共享字体；这里故意不共享，内存峰值是偏保守的上界。
        var stacks = new List<RenderStack>();
        var stackInitSw = Stopwatch.StartNew();
        var concurrentTimes = new List<double>();
        var concurrentErrors = new List<string>();
        var wallMs = 0.0;
        var throughput = 0.0;
        var peakWorkingSetBytes = 0L;
        try
        {
            for (var i = 0; i < opts.BenchConcurrency; i++)
            {
                stacks.Add(BuildStack(opts.FontDir, opts.FontMap));
            }
            stackInitSw.Stop();

            using var barrier = new Barrier(stacks.Count);
            var tasks = stacks.Select(stack => Task.Run(() =>
            {
                var times = new List<double>();
                var errors = new List<string>();
                try
                {
                    barrier.SignalAndWait();
                    for (var i = 0; i < opts.BenchRepeat; i++)
                    {
                        var s = RenderOnce(stack.Renderer, job, page, dpi, format);
                        times.Add(s.TotalMs);
                    }
                }
                catch (Exception ex)
                {
                    errors.Add($"{ex.GetType().Name}: {ex.Message}");
                }
                return (times, errors);
            })).ToArray();

            var wallSw = Stopwatch.StartNew();
            try
            {
                Task.WaitAll(tasks);
            }
            catch (AggregateException ex)
            {
                concurrentErrors.AddRange(ex.Flatten().InnerExceptions.Select(e => $"{e.GetType().Name}: {e.Message}"));
            }
            wallSw.Stop();
            wallMs = wallSw.Elapsed.TotalMilliseconds;

            foreach (var t in tasks)
            {
                if (t.IsCompletedSuccessfully)
                {
                    concurrentTimes.AddRange(t.Result.times);
                    concurrentErrors.AddRange(t.Result.errors);
                }
            }
            if (concurrentTimes.Count > 0 && wallMs > 0)
                throughput = concurrentTimes.Count / (wallMs / 1000.0);
        }
        catch (Exception ex)
        {
            stackInitSw.Stop();
            concurrentErrors.Add($"concurrency setup: {ex.GetType().Name}: {ex.Message}");
        }
        finally
        {
            foreach (var s in stacks) s.Dispose();
        }

        using var process = Process.GetCurrentProcess();
        process.Refresh();
        peakWorkingSetBytes = process.PeakWorkingSet64;
        GC.Collect();
        GC.WaitForPendingFinalizers();
        GC.Collect();
        var managedAfterGc = GC.GetTotalMemory(forceFullCollection: true);

        var singleP95 = singleTimes.Count > 0 ? Percentile(singleTimes, 0.95) : double.NaN;
        var singlePass = !double.IsNaN(singleP95) && singleP95 <= 2000;
        var concurrentPass = concurrentErrors.Count == 0 &&
                             concurrentTimes.Count == opts.BenchConcurrency * opts.BenchRepeat &&
                             peakWorkingSetBytes <= 2L * 1024 * 1024 * 1024;
        var coldPass = firstRenderTotalMs <= 5000;
        var pass = singlePass && concurrentPass && coldPass;

        var report = new
        {
            generatedAt = DateTimeOffset.UtcNow.ToString("O"),
            label = opts.BenchLabel,
            platform = Environment.OSVersion.Platform.ToString(),
            os = Environment.OSVersion.VersionString,
            dotnet = Environment.Version.ToString(),
            caseInfo = new
            {
                seq = job.Seq,
                name = job.Name,
                pageIndex = page.Index,
                pageNo = page.PageNo,
                pages = job.Layout.Pages.Count,
                dpi,
                format,
                widthPx = lastSample.Width,
                heightPx = lastSample.Height,
                bytes = lastSample.Bytes,
            },
            targets = new
            {
                renderP95Ms = 2000,
                concurrencyPeakBytes = 2L * 1024 * 1024 * 1024,
                coldStartMs = 5000,
            },
            startup = new
            {
                startupBeforeBenchMs,
                firstRenderTotalMs,
                note = "firstRenderTotalMs 从进程 Main 入口计时，含字体加载、FontCheck、绘制栈构造和首次渲染；不含 .NET 宿主启动。",
            },
            singleThread = new
            {
                repeats = singleTimes.Count,
                errors = singleErrors,
                totalMs = Stats(singleTimes),
                renderMs = Stats(singleRender),
                encodeMs = Stats(singleEncode),
                p95Ms = double.IsNaN(singleP95) ? (double?)null : Math.Round(singleP95, 3),
                bytes = singleBytes.Count == 0 ? null : new
                {
                    min = singleBytes.Min(),
                    max = singleBytes.Max(),
                    mean = Math.Round(singleBytes.Average(), 1),
                },
                rawTotalMs = singleTimes.Select(x => Math.Round(x, 3)).ToList(),
            },
            concurrency = new
            {
                workers = opts.BenchConcurrency,
                iterationsPerWorker = opts.BenchRepeat,
                completed = concurrentTimes.Count,
                failed = concurrentErrors.Count,
                errors = concurrentErrors,
                wallMs = Math.Round(wallMs, 3),
                throughputPagesPerSec = Math.Round(throughput, 3),
                totalMs = Stats(concurrentTimes),
                rawTotalMs = concurrentTimes.Select(x => Math.Round(x, 3)).ToList(),
                stackInitMs = Math.Round(stackInitSw.Elapsed.TotalMilliseconds, 3),
                peakWorkingSetBytes,
                managedAfterGcBytes = managedAfterGc,
                note = "两个 worker 各自加载字体/绘制栈；生产共享字体，所以峰值内存偏保守。",
            },
            pass,
            checks = new
            {
                renderP95 = singlePass,
                concurrencyNoOom = concurrentPass,
                coldStart = coldPass,
            },
            endToEndNote = "Gate F 的 /preview 上界 = GateC 的 new-prepared p95 + 本文件 singleThread.p95Ms；PoC 没有 HTTP 宿主，未做同进程 pipeline。",
        };

        var outFile = Path.GetFullPath(opts.BenchOut);
        Directory.CreateDirectory(Path.GetDirectoryName(outFile)!);
        File.WriteAllText(outFile, JsonSerializer.Serialize(report, JsonOpts) + "\n", new UTF8Encoding(false));
        Console.WriteLine(
            $"[gate-f-d] {job.Seq}/{page.Index} dpi={dpi}: render p95={singleP95:F1}ms, concurrency={opts.BenchConcurrency}x{opts.BenchRepeat} peak={(peakWorkingSetBytes / 1048576.0):F0}MB, cold={firstRenderTotalMs:F0}ms -> {(pass ? "PASS" : "FAIL")}");
        Console.WriteLine($"[gate-f-d] {(pass ? "PASS" : "FAIL")} -> {outFile}");
        return pass ? 0 : 1;
    }

    private sealed record RenderBenchSample(double TotalMs, double RenderMs, double EncodeMs, int Bytes, int Width, int Height);

    private sealed record RenderStack(FontRegistry Fonts, PageRenderer Renderer) : IDisposable
    {
        public void Dispose() => Fonts.Dispose();
    }

    private static RenderStack BuildStack(string fontDir, string fontMap)
    {
        var fonts = new FontRegistry(fontDir, fontMap);
        try
        {
            var images = new ImageRenderer(svgFonts: fonts);
            var text = new TextRenderer(fonts);
            var shapes = new ShapeRenderer();
            var controls = new ControlRenderer(fonts, text, images, shapes);
            var tables = new TableRenderer(fonts, text, images, controls);
            return new RenderStack(fonts, new PageRenderer(fonts, controls, tables));
        }
        catch
        {
            fonts.Dispose();
            throw;
        }
    }

    private static RenderBenchSample RenderOnce(
        PageRenderer renderer, CaseJob job, LayoutPageDto page, int dpi, string format)
    {
        var sw = Stopwatch.StartNew();
        using var rendered = renderer.Render(job.Layout, page, dpi);
        var renderMs = sw.Elapsed.TotalMilliseconds;
        sw.Restart();
        var bytes = OutputEncoder.Encode(rendered, format, 100);
        var encodeMs = sw.Elapsed.TotalMilliseconds;
        var total = renderMs + encodeMs;
        return new RenderBenchSample(total, renderMs, encodeMs, bytes.Length, rendered.WidthPx, rendered.HeightPx);
    }

    private static double Percentile(List<double> values, double p)
    {
        var sorted = values.OrderBy(x => x).ToList();
        var idx = (int)Math.Ceiling(p * sorted.Count) - 1;
        return sorted[Math.Clamp(idx, 0, sorted.Count - 1)];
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

    private static int RenderCases(Cli opts, FontRegistry fonts, PageRenderer renderer)
    {
        var jobs = LoadCases(opts.CasesDir, opts.Select, out var loadErrors);
        foreach (var err in loadErrors) Console.Error.WriteLine($"[gate-d] {err}");
        if (jobs.Count == 0) return 2;

        Directory.CreateDirectory(opts.OutDir);
        var summary = new List<object>();
        var metaFontCheck = fonts.FontCheck();
        var fontProfile = string.Join("|", fonts.Fonts
            .OrderBy(f => f.File, StringComparer.Ordinal)
            .Select(f => $"{f.Family}:{f.Weight}:{f.Sha256}"));
        var profileHash = Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(
            System.Text.Encoding.UTF8.GetBytes(fontProfile))).ToLowerInvariant();

        foreach (var job in jobs)
        {
            OutputEncoder.AssertOutputBudget(job.Layout, opts.Dpis[0], job.Layout.Pages.Count);
            var effectiveFormat = OutputEncoder.ResolveFormat(opts.Format, job.Layout);
            foreach (var dpi in opts.Dpis)
            {
                var started = DateTime.UtcNow;
                OutputEncoder.AssertOutputBudget(job.Layout, dpi, job.Layout.Pages.Count);
                var caseDir = Path.Combine(opts.OutDir, $"case-{job.Seq}", $"dpi-{dpi}");
                Directory.CreateDirectory(caseDir);
                foreach (var page in job.Layout.Pages)
                {
                    using var rendered = renderer.Render(job.Layout, page, dpi);
                    var bytes = OutputEncoder.Encode(rendered, effectiveFormat, opts.Quality);
                    var ext = effectiveFormat == "jpeg" ? "jpg" : "png";
                    File.WriteAllBytes(Path.Combine(caseDir, $"page-{page.Index:D3}.{ext}"), bytes);
                    summary.Add(new
                    {
                        @case = job.Seq,
                        name = job.Name,
                        dpi,
                        index = page.Index,
                        pageNo = page.PageNo,
                        widthPx = rendered.WidthPx,
                        heightPx = rendered.HeightPx,
                        bytes = bytes.Length,
                        format = effectiveFormat,
                    });
                }
                var ms = (DateTime.UtcNow - started).TotalMilliseconds;
                Console.WriteLine($"[gate-d] case {job.Seq} {job.Name} dpi={dpi}: {job.Layout.Pages.Count} page(s), {ms:F0}ms");
            }
        }

        File.WriteAllText(Path.Combine(opts.OutDir, "_summary.json"), JsonSerializer.Serialize(summary, JsonOpts) + "\n");
        File.WriteAllText(
            Path.Combine(opts.OutDir, "_meta.json"),
            JsonSerializer.Serialize(new
            {
                label = "csharp-skia-harfbuzz-noto",
                platform = Environment.OSVersion.Platform.ToString(),
                os = Environment.OSVersion.VersionString,
                dotnet = Environment.Version.ToString(),
                skia = typeof(SKCanvas).Assembly.GetName().Version?.ToString(),
                fontCheck = metaFontCheck,
                fontProfileHash = profileHash,
                fontFiles = fonts.Fonts,
                casesDir = opts.CasesDir,
                select = opts.Select,
                dpis = opts.Dpis,
                format = opts.Format,
            }, JsonOpts) + "\n");
        Console.WriteLine($"[gate-d] done: {summary.Count} page(s) -> {opts.OutDir}");
        return loadErrors.Count > 0 ? 1 : 0;
    }

    /// <summary>
    /// 解码目录内全部 png/jpg（CODE128+QR），用于逐 dpi 对照 Node 基线与 C# 的可扫性。
    /// 只打印结果，不做判定；判定在 --scan。
    /// </summary>
    private static void DecodeDirectory(string dir)
    {
        if (!Directory.Exists(dir))
        {
            Console.Error.WriteLine($"[gate-d-decode] missing dir: {dir}");
            Environment.ExitCode = 2;
            return;
        }
        foreach (var file in Directory.EnumerateFiles(dir, "*", SearchOption.AllDirectories)
                     .Where(f => f.EndsWith(".png", StringComparison.OrdinalIgnoreCase)
                                 || f.EndsWith(".jpg", StringComparison.OrdinalIgnoreCase)
                                 || f.EndsWith(".jpeg", StringComparison.OrdinalIgnoreCase))
                     .OrderBy(f => f, StringComparer.Ordinal))
        {
            using var bitmap = SKBitmap.Decode(file);
            if (bitmap is null)
            {
                Console.WriteLine($"[gate-d-decode] {Path.GetRelativePath(dir, file)}: DECODE_ERROR");
                continue;
            }
            List<ScanHit> hits;
            try
            {
                hits = ScanDecoder.DecodeAll(bitmap, new[] { BarcodeFormat.QR_CODE, BarcodeFormat.CODE_128 });
            }
            catch (Exception ex)
            {
                Console.WriteLine($"[gate-d-decode] {Path.GetRelativePath(dir, file)}: ERROR {ex.GetType().Name}: {ex.Message}");
                continue;
            }
            var desc = hits.Count == 0 ? "(none)" : string.Join(" | ", hits.Select(h => $"{h.Format}:{h.Text}"));
            Console.WriteLine($"[gate-d-decode] {Path.GetRelativePath(dir, file)}: {desc}");
        }
    }

    private static int RunScan(Cli opts, FontRegistry fonts, PageRenderer renderer)
    {
        var scanOut = Path.Combine(opts.OutDir, "scan");
        Directory.CreateDirectory(scanOut);
        var jobs = LoadCases(opts.CasesDir, opts.Select, out _);
        var results = new List<object>();
        var overall = true;

        foreach (var job in jobs)
        {
            var expected = CollectExpectedCodes(job, opts.FixturesDir);
            if (expected.Count == 0) continue;
            foreach (var dpi in opts.ScanDpis)
            {
                var decoded = new List<ScanHit>();
                foreach (var page in job.Layout.Pages)
                {
                    using var rendered = renderer.Render(job.Layout, page, dpi);
                    var dpiDir = Path.Combine(scanOut, $"case-{job.Seq}", $"dpi-{dpi}");
                    Directory.CreateDirectory(dpiDir);
                    File.WriteAllBytes(
                        Path.Combine(dpiDir, $"page-{page.Index:D3}.png"),
                        OutputEncoder.Encode(rendered, "png"));
                    decoded.AddRange(ScanDecoder.DecodeAll(
                        rendered.Bitmap,
                        new[] { BarcodeFormat.QR_CODE, BarcodeFormat.CODE_128 }));
                }
                // 按 (kind, value) 配对：同一值既有 QR 又有条码期望时，不能只凭值算命中。
                bool IsMatched(ExpectedCode e) =>
                    decoded.Any(d => d.Text == e.Value && KindMatches(e.Kind, d.Format));
                var matched = expected.Where(IsMatched).Select(e => $"{e.Kind}:{e.Value}").ToList();
                var missed = expected.Where(e => !IsMatched(e)).Select(e => $"{e.Kind}:{e.Value}").ToList();
                var extra = decoded
                    .Where(d => expected.All(e => e.Value != d.Text))
                    .Select(d => $"{d.Format}:{d.Text}")
                    .Distinct()
                    .ToList();
                var pass = missed.Count == 0;
                overall &= pass;
                results.Add(new
                {
                    @case = job.Seq,
                    dpi,
                    expected = expected.Select(e => new { e.Value, e.Kind }),
                    decoded = decoded.Select(d => new { d.Text, d.Format }),
                    matched,
                    missed,
                    extra,
                    pass,
                });
                Console.WriteLine(
                    $"[gate-d-scan] case {job.Seq} dpi={dpi}: {matched.Count}/{expected.Count} decoded" +
                    (pass ? "" : $" MISSED=[{string.Join(", ", missed)}]"));
            }
        }

        if (results.Count == 0)
        {
            Console.Error.WriteLine("[gate-d-scan] FAIL: 没有任何案例含预期码值（检查 --cases/--fixtures），不产出 PASS");
            return 1;
        }

        File.WriteAllText(
            Path.Combine(scanOut, "_scan-report.json"),
            JsonSerializer.Serialize(new { pass = overall, results }, JsonOpts) + "\n");
        Console.WriteLine($"[gate-d-scan] {(overall ? "PASS" : "FAIL")} -> {scanOut}");
        return overall ? 0 : 1;
    }

    private static bool KindMatches(string kind, string format) => kind switch
    {
        "qr" => format == BarcodeFormat.QR_CODE.ToString(),
        "barcode" => format != BarcodeFormat.QR_CODE.ToString(),
        _ => true, // unknown 只按值匹配，避免掩盖信息
    };

    private static List<ExpectedCode> CollectExpectedCodes(CaseJob job, string fixturesDir)
    {
        var list = new List<ExpectedCode>();
        JsonElement? data = null;
        var fixture = FindFixture(fixturesDir, job.Seq);
        if (fixture is not null)
        {
            using var doc = JsonDocument.Parse(File.ReadAllText(fixture));
            if (doc.RootElement.TryGetProperty("data", out var dataEl)) data = dataEl.Clone();
        }

        void Add(string? value, string kind)
        {
            if (string.IsNullOrEmpty(value)) return;
            if (list.All(x => x.Value != value || x.Kind != kind)) list.Add(new ExpectedCode(value, kind));
        }

        void Walk(PlacedNodeDto node)
        {
            if (node.IsTable)
            {
                foreach (var row in (node.HeaderRows ?? []).Concat(node.Rows ?? []).Concat(node.FooterRows ?? []))
                foreach (var cell in row.Cells)
                foreach (var part in cell.Parts ?? [])
                {
                    if (part.Kind != "svg") continue;
                    var kind = part.Meta?.FormatKind == "qrcode" ? "qr"
                        : part.Meta?.FormatKind == "barcode" ? "barcode"
                        : "unknown";
                    Add(part.Meta?.Value, kind);
                }
                return;
            }
            if (node.Content?.Kind != "svg") return;
            var type = JsonHelpers.Str(node.Control, "type");
            var kind2 = type == "qrcode" ? "qr" : type == "barcode" ? "barcode" : "unknown";
            var binding = JsonHelpers.Str(node.Control, "binding");
            var value = binding is not null ? ResolveSimplePath(data, binding) : null;
            Add(value, kind2);
        }

        foreach (var page in job.Layout.Pages)
        foreach (var node in page.Header.Concat(page.Body).Concat(page.Footer))
        {
            Walk(node);
        }
        return list;
    }

    private static string? FindFixture(string fixturesDir, string seq)
    {
        if (!Directory.Exists(fixturesDir)) return null;
        return Directory.EnumerateFiles(fixturesDir, "*.json")
            .Where(f => Path.GetFileName(f).StartsWith(seq + "-", StringComparison.Ordinal))
            .OrderBy(f => f, StringComparer.Ordinal)
            .FirstOrDefault();
    }

    private static string? ResolveSimplePath(JsonElement? data, string path)
    {
        if (data is not { } root) return null;
        var current = root;
        foreach (var raw in path.Split('.'))
        {
            var seg = raw.Trim();
            if (seg.EndsWith("[]", StringComparison.Ordinal)) return null; // 数组路径不在扫码期望值范围内
            if (current.ValueKind != JsonValueKind.Object || !current.TryGetProperty(seg, out current)) return null;
        }
        return current.ValueKind switch
        {
            JsonValueKind.String => current.GetString(),
            JsonValueKind.Number => current.GetRawText(),
            JsonValueKind.True => "true",
            JsonValueKind.False => "false",
            _ => null,
        };
    }

    private static int RunPolicy(Cli opts)
    {
        const string png1x1 =
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
        var results = new List<object>();
        var overall = true;

        void Check(string name, bool expected, Func<bool> run)
        {
            string detail = "";
            bool actual;
            try
            {
                actual = run();
            }
            catch (Exception ex)
            {
                actual = false;
                detail = ex.Message;
            }
            var pass = actual == expected;
            overall &= pass;
            results.Add(new { name, expected, actual, pass, detail });
            Console.WriteLine($"[gate-d-policy] {(pass ? "PASS" : "FAIL")} {name}: expected={expected} actual={actual} {detail}");
        }

        var plain = new ImageRenderer();
        Check("data png allowed", true, () => plain.IsAllowed($"data:image/png;base64,{png1x1}", out _));
        Check("data svg allowed", true, () => plain.IsAllowed("data:image/svg+xml;base64,PHN2Zy8+", out _));
        Check("inline svg allowed", true, () => plain.IsAllowed("<svg viewBox=\"0 0 1 1\"><path d=\"M0 0L1 1Z\"/></svg>", out _));
        Check("data text/html rejected", false, () => plain.IsAllowed("data:text/html;base64,PGI+,", out _));
        Check("file: rejected", false, () => plain.IsAllowed("file:///etc/passwd", out _));
        Check("bare unix path rejected", false, () => plain.IsAllowed("/etc/passwd", out _));
        Check("bare windows path rejected", false, () => plain.IsAllowed(@"C:\Windows\win.ini", out _));
        Check("blob: rejected", false, () => plain.IsAllowed("blob:http://example.com/uuid", out _));
        Check("javascript: rejected", false, () => plain.IsAllowed("javascript:alert(1)", out _));
        Check("loopback ipv4 rejected", false, () => plain.IsAllowed("http://127.0.0.1/a.png", out _));
        Check("private 10/8 rejected", false, () => plain.IsAllowed("http://10.0.0.1/a.png", out _));
        Check("private 192.168/16 rejected", false, () => plain.IsAllowed("http://192.168.1.5/a.png", out _));
        Check("link-local 169.254 rejected", false, () => plain.IsAllowed("http://169.254.169.254/latest/meta-data", out _));
        Check("ipv6 loopback rejected", false, () => plain.IsAllowed("http://[::1]/a.png", out _));
        Check("ipv6 unique-local rejected", false, () => plain.IsAllowed("http://[fc00::1]/a.png", out _));
        Check("public https allowed", true, () => plain.IsAllowed("https://8.8.8.8/a.png", out _));

        var allow = new ImageRenderer(allowedHosts: new[] { "cdn.example.com" });
        Check("allowlist hit allowed", true, () => allow.IsAllowed("https://cdn.example.com/a.png", out _));
        Check("allowlist miss rejected", false, () => allow.IsAllowed("https://evil.example.com/a.png", out _));

        using (var surface = SKSurface.Create(new SKImageInfo(64, 64, SKColorType.Bgra8888, SKAlphaType.Premul)))
        {
            var canvas = surface.Canvas;
            canvas.Clear(SKColors.White);
            Check("data png draws", true, () => plain.Draw(
                canvas, $"data:image/png;base64,{png1x1}", 0, 0, 10, 10, "contain", 96 / 25.4, out _));
            Check("file: draw rejected", false, () => plain.Draw(
                canvas, "file:///etc/passwd", 0, 0, 10, 10, "contain", 96 / 25.4, out _));
            Check("unsupported svg element rejected", false, () => plain.Draw(
                canvas, "<svg viewBox=\"0 0 10 10\"><circle cx=\"5\" cy=\"5\" r=\"4\"/></svg>", 0, 0, 10, 10, "contain", 96 / 25.4, out _));
            Check("svg script rejected", false, () => plain.Draw(
                canvas, "<svg viewBox=\"0 0 10 10\"><script>alert(1)</script></svg>", 0, 0, 10, 10, "contain", 96 / 25.4, out _));
            Check("svg doctype rejected", false, () => plain.Draw(
                canvas, "<!DOCTYPE svg [<!ENTITY x \"y\">]><svg viewBox=\"0 0 10 10\"><path d=\"M0 0L1 1\"/></svg>",
                0, 0, 10, 10, "contain", 96 / 25.4, out _));
            Check("svg path draws", true, () => plain.Draw(
                canvas, "<svg viewBox=\"0 0 10 10\"><path d=\"M0 0L10 10\" stroke=\"#000\"/></svg>", 0, 0, 10, 10, "contain", 96 / 25.4, out _));
            // QR showText 组合 SVG：白底 rect + 嵌套 svg + caption text 必须可解析
            Check("svg rect + nested + text draws", true, () => plain.Draw(
                canvas,
                "<svg viewBox=\"0 0 10 12\"><rect width=\"10\" height=\"12\" fill=\"#fff\"/><svg x=\"0\" y=\"0\" width=\"10\" height=\"10\" viewBox=\"0 0 10 10\"><path d=\"M0 0h10v10H0z\" fill=\"#000\"/></svg><text x=\"5\" y=\"11\" text-anchor=\"middle\" font-size=\"1.5\">A</text></svg>",
                0, 0, 10, 12, "contain", 96 / 25.4, out _));
        }

        var handler = new StubHandler(png1x1);
        using (var http = new HttpClient(handler))
        {
            var remote = new ImageRenderer(http);
            using var surface = SKSurface.Create(new SKImageInfo(64, 64, SKColorType.Bgra8888, SKAlphaType.Premul));
            string httpDrawError = "";
            Check("http image draws", true, () => remote.Draw(
                surface.Canvas, "https://8.8.8.8/a.png", 0, 0, 10, 10, "contain", 96 / 25.4, out httpDrawError));
            Console.WriteLine($"[gate-d-policy]   http image draws error: {httpDrawError}");
            var callsBefore = handler.Calls;
            var localhostOk = remote.Draw(
                surface.Canvas, "http://localhost/a.png", 0, 0, 10, 10, "contain", 96 / 25.4, out var localhostError);
            Check("localhost resolves private rejected before request", false, () => localhostOk);
            Check("localhost made no http request", false, () => handler.Calls != callsBefore);
            _ = localhostError;

            var htmlHandler = new StubHandler(png1x1, "text/html");
            using var htmlHttp = new HttpClient(htmlHandler);
            var htmlImages = new ImageRenderer(htmlHttp);
            Check("http wrong content-type rejected", false, () => htmlImages.Draw(
                surface.Canvas, "https://8.8.8.8/a.png", 0, 0, 10, 10, "contain", 96 / 25.4, out _));
        }

        var reportPath = Path.Combine(opts.OutDir, "_policy-report.json");
        Directory.CreateDirectory(opts.OutDir);
        File.WriteAllText(reportPath, JsonSerializer.Serialize(new { pass = overall, results }, JsonOpts) + "\n");
        Console.WriteLine($"[gate-d-policy] {(overall ? "PASS" : "FAIL")} -> {reportPath}");
        return overall ? 0 : 1;
    }

    private static List<CaseJob> LoadCases(string casesDir, IReadOnlyList<string> select, out List<string> errors)
    {
        errors = new List<string>();
        var jobs = new List<CaseJob>();
        foreach (var seq in select)
        {
            var file = Path.Combine(casesDir, $"{seq}.json");
            if (!File.Exists(file))
            {
                errors.Add($"missing case {file}");
                continue;
            }
            using var doc = JsonDocument.Parse(File.ReadAllText(file));
            if (!doc.RootElement.TryGetProperty("layout", out var layoutEl))
            {
                errors.Add($"case {seq} has no layout");
                continue;
            }
            var name = doc.RootElement.TryGetProperty("name", out var nameEl) && nameEl.ValueKind == JsonValueKind.String
                ? nameEl.GetString() ?? seq
                : seq;
            var layout = layoutEl.Deserialize<LayoutResultDto>(JsonOpts);
            if (layout is null)
            {
                errors.Add($"case {seq} layout deserialize failed");
                continue;
            }
            jobs.Add(new CaseJob(seq, name, layout));
        }
        return jobs;
    }

    private sealed class StubHandler : HttpMessageHandler
    {
        private readonly string _base64;
        private readonly string _contentType;
        public int Calls { get; private set; }

        public StubHandler(string base64, string contentType = "image/png")
        {
            _base64 = base64;
            _contentType = contentType;
        }

        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken) =>
            Task.FromResult(Send(request, cancellationToken));

        /// <summary>ImageRenderer.Draw 走同步 HttpClient.Send；只覆写 SendAsync 会让基类抛 NotSupportedException（曾把该策略用例误判为 FAIL）。</summary>
        protected override HttpResponseMessage Send(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            Calls++;
            var content = new ByteArrayContent(Convert.FromBase64String(_base64));
            content.Headers.ContentType = new MediaTypeHeaderValue(_contentType);
            return new HttpResponseMessage(HttpStatusCode.OK) { Content = content };
        }
    }
}

internal sealed class Cli
{
    public string CasesDir { get; private set; } = "";
    public string FixturesDir { get; private set; } = "";
    public string OutDir { get; private set; } = "";
    public string FontDir { get; private set; } = "";
    public string FontMap { get; private set; } = "";
    public List<int> Dpis { get; private set; } = new() { 96, 192 };
    public List<int> ScanDpis { get; private set; } = new() { 96, 144, 192, 288 };
    public List<string> Select { get; private set; } = new() { "02", "03", "07", "08", "11", "31", "33", "34" };
    public string Format { get; private set; } = "png";
    public int Quality { get; private set; } = 92;
    public bool Scan { get; private set; }
    public bool Policy { get; private set; }
    public bool SkipRender { get; private set; }
    public bool Bench { get; private set; }
    public string BenchCase { get; private set; } = "02";
    public int BenchPageIndex { get; private set; }
    public int BenchDpi { get; private set; } = 192;
    public int BenchRepeat { get; private set; } = 20;
    public int BenchConcurrency { get; private set; } = 2;
    public string BenchOut { get; private set; } = "";
    public string BenchLabel { get; private set; } = "gate-f";
    public bool Pipeline { get; private set; }
    public string PipelineCases { get; private set; } = "";
    public string PipelineBundle { get; private set; } = "";
    public string PipelineOut { get; private set; } = "";
    public string PipelineCase { get; private set; } = "";
    public int PipelinePage { get; private set; }
    public bool ShowHelp { get; private set; }
    public string? FontMetricsOut { get; private set; }
    public string? DecodeDir { get; private set; }

    public static Cli Parse(string[] args)
    {
        var root = FindRepoRoot();
        var poi = Path.Combine(root, "openprint-render-dotnet", "poc");
        var cli = new Cli
        {
            CasesDir = Path.Combine(poi, "gate-c", "out", "csharp-cases"),
            FixturesDir = Path.Combine(poi, "gate-a", "out", "cases"),
            OutDir = Path.Combine(poi, "gate-d", "out", "csharp-png"),
            FontDir = Environment.GetEnvironmentVariable("OPENPRINT_FONT_DIR")
                      ?? Path.Combine(root, "openprint-render-dotnet", "runtime", "fonts"),
            FontMap = Path.Combine(poi, "gate-d", "font-map.json"),
            BenchOut = Path.Combine(poi, "gate-f", "out", "gate-d-bench.json"),
            PipelineCases = Path.Combine(poi, "gate-f", "cases"),
            PipelineBundle = Path.Combine(poi, "gate-c", "dist", "layout.bundle.js"),
            PipelineOut = Path.Combine(poi, "gate-f", "out", "gate-pipeline-bench.json"),
        };

        string? Arg(string flag)
        {
            var i = Array.IndexOf(args, flag);
            return i >= 0 && i + 1 < args.Length ? args[i + 1] : null;
        }

        static List<int> Ints(string? value) =>
            (value ?? "").Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
                .Select(s => int.TryParse(s, out var n) ? n : -1)
                .Where(n => n > 0)
                .ToList();

        cli.CasesDir = Path.GetFullPath(Arg("--cases") ?? cli.CasesDir);
        cli.FixturesDir = Path.GetFullPath(Arg("--fixtures") ?? cli.FixturesDir);
        cli.OutDir = Path.GetFullPath(Arg("--out") ?? cli.OutDir);
        cli.FontDir = Path.GetFullPath(Arg("--font-dir") ?? cli.FontDir);
        cli.FontMap = Path.GetFullPath(Arg("--font-map") ?? cli.FontMap);
        var dpis = Ints(Arg("--dpi"));
        if (dpis.Count > 0) cli.Dpis = dpis;
        var scanDpis = Ints(Arg("--scan-dpi"));
        if (scanDpis.Count > 0) cli.ScanDpis = scanDpis;
        var select = (Arg("--select") ?? "").Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
        if (select.Length > 0) cli.Select = select.ToList();
        cli.Format = Arg("--format") ?? cli.Format;
        if (int.TryParse(Arg("--quality"), out var q)) cli.Quality = q;
        cli.Scan = args.Contains("--scan") || args.Contains("--scan-only");
        cli.Policy = args.Contains("--policy") || args.Contains("--policy-only");
        cli.SkipRender = args.Contains("--scan-only") || args.Contains("--policy-only");
        cli.Bench = args.Contains("--bench");
        cli.BenchCase = Arg("--bench-case") ?? cli.BenchCase;
        if (int.TryParse(Arg("--bench-page"), out var benchPage)) cli.BenchPageIndex = Math.Max(0, benchPage);
        if (int.TryParse(Arg("--bench-dpi"), out var benchDpi) && benchDpi > 0) cli.BenchDpi = benchDpi;
        if (int.TryParse(Arg("--bench-repeat"), out var benchRepeat)) cli.BenchRepeat = Math.Clamp(benchRepeat, 1, 200);
        if (int.TryParse(Arg("--bench-concurrency"), out var benchConcurrency)) cli.BenchConcurrency = Math.Clamp(benchConcurrency, 1, 4);
        cli.BenchOut = Path.GetFullPath(Arg("--bench-out") ?? cli.BenchOut);
        cli.BenchLabel = Arg("--label") ?? $"gate-f-{(OperatingSystem.IsWindows() ? "windows" : OperatingSystem.IsLinux() ? "linux" : "unknown")}";
        cli.Pipeline = args.Contains("--pipeline");
        cli.PipelineCases = Path.GetFullPath(Arg("--pipeline-cases") ?? cli.PipelineCases);
        cli.PipelineBundle = Path.GetFullPath(Arg("--pipeline-bundle") ?? cli.PipelineBundle);
        cli.PipelineOut = Path.GetFullPath(Arg("--pipeline-out") ?? cli.PipelineOut);
        cli.PipelineCase = Arg("--pipeline-case") ?? "";
        if (int.TryParse(Arg("--pipeline-page"), out var pipelinePage)) cli.PipelinePage = Math.Max(0, pipelinePage);
        cli.ShowHelp = args.Contains("--help") || args.Contains("-h");
        cli.FontMetricsOut = Arg("--font-metrics");
        cli.DecodeDir = Arg("--decode");
        return cli;
    }

    private static string FindRepoRoot()
    {
        var dir = new DirectoryInfo(Directory.GetCurrentDirectory());
        while (dir is not null)
        {
            if (Directory.Exists(Path.Combine(dir.FullName, "report-designer")) &&
                Directory.Exists(Path.Combine(dir.FullName, "openprint-render-dotnet")))
            {
                return dir.FullName;
            }
            dir = dir.Parent;
        }
        return Directory.GetCurrentDirectory();
    }
}

using System.Diagnostics;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using GateB;
using GateC;
using GateD;
using Jint;
using Jint.Runtime;

namespace OpenPrint.Render.Api.Rendering;

/// <summary>
/// 单线程渲染 worker：持有自己的字体注册、度量器与 Skia 绘制栈。
/// SkiaMeasurer 的内部缓存不是线程安全的，因此一个 worker 同一时刻只处理一个请求；
/// 并发由多个 worker 提供（/preview 1 个、/render 2 个）。
/// </summary>
public sealed class RenderWorker : IDisposable
{
    private static readonly JsonSerializerOptions JsonOpts = new()
    {
        PropertyNameCaseInsensitive = true,
    };

    private readonly FontRegistry _fonts;
    private readonly PageRenderer _renderer;
    private readonly Func<string, double, string, double, bool, string> _measure;
    private readonly LayoutScript _script;

    public string FontDir => _fonts.FontDir;
    public string FontProfileHash { get; }
    public IReadOnlyList<string> FontFiles { get; }
    public IReadOnlyList<SkiaMeasurer.FontFile> Fonts => _fonts.Fonts;

    public RenderWorker(string fontDir, string fontMapPath, LayoutScript script)
    {
        _script = script;
        _fonts = new FontRegistry(fontDir, fontMapPath);
        try
        {
            var images = new ImageRenderer(svgFonts: _fonts);
            var text = new TextRenderer(_fonts);
            var shapes = new ShapeRenderer();
            var controls = new ControlRenderer(_fonts, text, images, shapes);
            var tables = new TableRenderer(_fonts, text, images, controls);
            _renderer = new PageRenderer(_fonts, controls, tables);
            _measure = LayoutHostMeasure.Create(_fonts.Measurer);
            FontFiles = _fonts.Fonts.Select(f => f.File).OrderBy(f => f, StringComparer.Ordinal).ToArray();
            FontProfileHash = ComputeFontProfileHash(_fonts);
        }
        catch
        {
            _fonts.Dispose();
            throw;
        }
    }

    public RenderOutput Render(RenderJob job, CancellationToken cancellationToken)
    {
        var dpi = ResolveDpi(job.Dpi);
        var remaining = job.DeadlineUtc - DateTime.UtcNow;
        if (remaining <= TimeSpan.Zero)
        {
            throw new TimeoutException("渲染超时（排队阶段已耗尽预算）");
        }
        cancellationToken.ThrowIfCancellationRequested();

        try
        {
            var total = Stopwatch.StartNew();
            using var engine = _script.CreateEngine(_measure, remaining);

            engine.SetValue("__templateJson", job.TemplateJson);
            engine.SetValue("__dataJson", job.DataJson);
            engine.SetValue("__optionsJson", VersionInfo.DefaultOptionsJson);
            var layoutJson = engine.Evaluate("__op_layout(__templateJson, __dataJson, __optionsJson)")
                .AsString();
            if (string.IsNullOrWhiteSpace(layoutJson))
            {
                throw new RenderFailureException(500, "RENDER_FAILED", "布局引擎返回空结果");
            }
            var layoutMs = total.Elapsed.TotalMilliseconds;

            cancellationToken.ThrowIfCancellationRequested();
            EnsureWithinDeadline(job);

            var layout = JsonSerializer.Deserialize<LayoutResultDto>(layoutJson, JsonOpts)
                         ?? throw new RenderFailureException(500, "RENDER_FAILED", "布局结果反序列化为空");
            if (layout.Pages is null || layout.Pages.Count == 0)
            {
                throw new RenderFailureException(500, "RENDER_FAILED", "布局没有产生任何页面");
            }
            if (!string.Equals(layout.LayoutSpecVersion, VersionInfo.LayoutSpecVersion, StringComparison.Ordinal))
            {
                throw new RenderFailureException(
                    422,
                    "TEMPLATE_UNSUPPORTED",
                    $"LayoutSpecVersion={layout.LayoutSpecVersion ?? "null"}，服务只支持 {VersionInfo.LayoutSpecVersion}");
            }

            OutputEncoder.AssertOutputBudget(layout, dpi, layout.Pages.Count);
            var format = OutputEncoder.ResolveFormat(job.Format, layout);
            var pageIndex = job.PageIndex ?? 0;
            if (pageIndex < 0 || pageIndex >= layout.Pages.Count)
            {
                throw new RenderFailureException(
                    500,
                    "RENDER_FAILED",
                    $"页不存在（pageIndex={pageIndex}，共 {layout.Pages.Count} 页）");
            }

            var page = layout.Pages[pageIndex];
            var renderSw = Stopwatch.StartNew();
            using var rendered = _renderer.Render(layout, page, dpi);
            var renderMs = renderSw.Elapsed.TotalMilliseconds;

            cancellationToken.ThrowIfCancellationRequested();
            EnsureWithinDeadline(job);

            var encodeSw = Stopwatch.StartNew();
            var quality = (int)Math.Clamp(Math.Round((job.Quality ?? 0.92) * 100), 1, 100);
            var bytes = OutputEncoder.Encode(rendered, format, quality);
            var encodeMs = encodeSw.Elapsed.TotalMilliseconds;

            cancellationToken.ThrowIfCancellationRequested();
            EnsureWithinDeadline(job);

            return new RenderOutput(
                bytes,
                format == "jpeg" ? "image/jpeg" : "image/png",
                page.Index,
                page.PageNo,
                layout.Pages.Count,
                rendered.WidthPx,
                rendered.HeightPx,
                layout.LayoutSpecVersion!,
                VersionInfo.RendererVersion,
                layoutMs,
                renderMs,
                encodeMs,
                job.Etag,
                FromCache: false);
        }
        catch (RenderFailureException)
        {
            throw;
        }
        catch (OperationCanceledException)
        {
            throw;
        }
        catch (TimeoutException)
        {
            throw new RenderFailureException(504, "TIMEOUT", "渲染超时");
        }
        catch (ExecutionCanceledException)
        {
            throw new RenderFailureException(504, "TIMEOUT", "渲染超时");
        }
        catch (MemoryLimitExceededException ex)
        {
            throw new RenderFailureException(413, "RENDER_TOO_LARGE", $"渲染内存超限: {ex.Message}");
        }
        catch (StatementsCountOverflowException ex)
        {
            throw new RenderFailureException(500, "RENDER_FAILED", $"布局语句数超限: {ex.Message}");
        }
        catch (RecursionDepthOverflowException ex)
        {
            throw new RenderFailureException(422, "TEMPLATE_INVALID", $"模板嵌套过深: {ex.Message}");
        }
        catch (JavaScriptException ex)
        {
            throw new RenderFailureException(422, "TEMPLATE_INVALID", $"布局引擎拒绝模板: {ex.Message}");
        }
        catch (JintException ex)
        {
            throw new RenderFailureException(500, "RENDER_FAILED", $"Jint 执行失败: {ex.Message}");
        }
        catch (GateDRenderException ex)
        {
            throw MapRenderException(ex);
        }
        catch (JsonException ex)
        {
            throw new RenderFailureException(500, "RENDER_FAILED", $"布局结果解析失败: {ex.Message}");
        }
        catch (OutOfMemoryException)
        {
            throw new RenderFailureException(413, "RENDER_TOO_LARGE", "渲染内存不足");
        }
    }

    private static int ResolveDpi(double? requested)
    {
        var value = requested ?? 192;
        if (!double.IsFinite(value) || value < 0 || value > 1000 || value != Math.Truncate(value))
        {
            throw new RenderFailureException(
                500,
                "RENDER_FAILED",
                $"不支持的 dpi={value}（可选 {string.Join(" / ", VersionInfo.SupportedDpi)}）");
        }
        var dpi = (int)value;
        if (!VersionInfo.SupportedDpi.Contains(dpi))
        {
            throw new RenderFailureException(
                500,
                "RENDER_FAILED",
                $"不支持的 dpi={dpi}（可选 {string.Join(" / ", VersionInfo.SupportedDpi)}）");
        }
        return dpi;
    }

    private static void EnsureWithinDeadline(RenderJob job)
    {
        if (DateTime.UtcNow > job.DeadlineUtc)
        {
            throw new RenderFailureException(504, "TIMEOUT", "渲染超时");
        }
    }

    private static RenderFailureException MapRenderException(GateDRenderException ex)
    {
        var status = ex.Code switch
        {
            "TEMPLATE_UNSUPPORTED" or "TEMPLATE_INVALID" => 422,
            "RENDER_TOO_LARGE" => 413,
            _ => 500,
        };
        return new RenderFailureException(status, ex.Code, ex.Message);
    }

    private static string ComputeFontProfileHash(FontRegistry fonts)
    {
        var profile = string.Join("|", fonts.Fonts
            .OrderBy(f => f.File, StringComparer.Ordinal)
            .Select(f => $"{f.Family}:{f.Weight}:{f.Sha256}"));
        return Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(profile))).ToLowerInvariant();
    }

    public void Dispose() => _fonts.Dispose();
}

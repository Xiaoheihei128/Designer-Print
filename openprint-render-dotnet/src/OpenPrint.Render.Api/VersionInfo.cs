namespace OpenPrint.Render.Api;

public static class VersionInfo
{
    /// <summary>本宿主版本；写入 X-Renderer-Version，并参与 ETag/缓存键。</summary>
    public const string RendererVersion = "0.1.0-dotnet";

    /// <summary>与 report-designer LAYOUT_SPEC_VERSION 对齐；不匹配的 LayoutResult 直接 422。</summary>
    public const string LayoutSpecVersion = "1.1";

    public const string DefaultOptionsJson = "{\"maxPages\":50,\"rowSpanHeight\":\"expand\"}";

    public static readonly int[] SupportedDpi = [96, 144, 192, 288, 384];
}

namespace OpenPrint.Render.Api.Rendering;

public sealed record RenderJob(
    string TemplateJson,
    string DataJson,
    double? Dpi,
    string? Format,
    double? Quality,
    int? PageIndex,
    string? RequestId,
    string CacheKey,
    string Etag,
    DateTime DeadlineUtc);

public sealed record RenderOutput(
    byte[] Bytes,
    string Mime,
    int PageIndex,
    int PageNo,
    int PageCount,
    int WidthPx,
    int HeightPx,
    string LayoutSpecVersion,
    string RendererVersion,
    double LayoutMs,
    double RenderMs,
    double EncodeMs,
    string Etag,
    bool FromCache)
{
    public double TotalMs => LayoutMs + RenderMs + EncodeMs;
    public RenderOutput AsCached() => this with { FromCache = true };
}

public sealed class RenderFailureException : Exception
{
    public int StatusCode { get; }
    public string Code { get; }

    public RenderFailureException(int statusCode, string code, string message)
        : base(message)
    {
        StatusCode = statusCode;
        Code = code;
    }
}

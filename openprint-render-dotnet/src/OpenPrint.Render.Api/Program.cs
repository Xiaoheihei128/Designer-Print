using OpenPrint.Render.Api;
using OpenPrint.Render.Api.Hmac;
using OpenPrint.Render.Api.Http;
using OpenPrint.Render.Api.Rendering;
using HostOptions = OpenPrint.Render.Api.HostOptions;

try
{
    return await RunAsync(args);
}
catch (Exception ex)
{
    Console.Error.WriteLine($"[openprint-render] startup failed: {ex.Message}");
    return 1;
}

static async Task<int> RunAsync(string[] args)
{
    var builder = WebApplication.CreateBuilder(args);
    var options = HostOptions.Load(builder.Environment.ContentRootPath, args);

    builder.WebHost.UseUrls(options.Urls);
    builder.WebHost.UseShutdownTimeout(TimeSpan.FromSeconds(15));
    builder.WebHost.ConfigureKestrel(kestrel =>
    {
        kestrel.AddServerHeader = false;
        // 由 RawBodyMiddleware 统一执行 8MB 上限并返回 JSON 413；Kestrel 不再抢先中断。
        kestrel.Limits.MaxRequestBodySize = null;
        kestrel.Limits.RequestHeadersTimeout = TimeSpan.FromSeconds(30);
        kestrel.Limits.KeepAliveTimeout = TimeSpan.FromMinutes(2);
    });
    builder.Logging.SetMinimumLevel(LogLevel.Information);

    builder.Services.AddSingleton(options);
    builder.Services.AddSingleton(_ => new LayoutScript(options.BundlePath, options.BundleSha256Expected));
    builder.Services.AddSingleton<HmacAuthenticator>();
    builder.Services.AddSingleton<RenderHost>();

    await using var app = builder.Build();
    // 强制在监听前完成字体/bundle/manifest 校验；失败则进程退出，不接受匿名降级。
    var host = app.Services.GetRequiredService<RenderHost>();
    var logger = app.Services.GetRequiredService<ILoggerFactory>().CreateLogger("OpenPrint.Render.Api");

    app.UseMiddleware<ErrorHandlingMiddleware>();
    app.UseMiddleware<RawBodyMiddleware>();
    app.UseMiddleware<HmacMiddleware>();
    RenderEndpoints.Map(app, options, host, logger);

    logger.LogInformation(
        "listening on {Urls} (enabled={Enabled}, bundle={BundleSha256})",
        options.Urls,
        options.Enabled,
        host.BundleSha256);

    await app.RunAsync();
    return 0;
}

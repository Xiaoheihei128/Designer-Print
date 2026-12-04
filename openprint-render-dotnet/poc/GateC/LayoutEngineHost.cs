using Jint;

namespace GateC;

/// <summary>
/// Jint 宿主的唯一构造入口。Gate C 的逐字节比对与 Gate F 的性能测试必须使用同一组
/// 限制参数，避免“测的引擎”和“验收的引擎”不是同一个。
/// </summary>
internal static class LayoutEngineHost
{
    public const long MemoryLimitBytes = 512L * 1024 * 1024;
    public const int MaxStatements = 80_000_000;
    public static readonly TimeSpan Timeout = TimeSpan.FromMinutes(3);

    public static Engine Create(
        Func<string, double, string, double, bool, string> measure,
        TimeSpan? timeout = null)
    {
        var effectiveTimeout = timeout is { } requested && requested > TimeSpan.Zero
            ? requested
            : Timeout;
        var engine = new Engine(options => options
            .LimitMemory(MemoryLimitBytes)
            .MaxStatements(MaxStatements)
            .TimeoutInterval(effectiveTimeout));
        engine.SetValue("__op_measure", new Func<string, double, string, double, bool, string>(measure));
        return engine;
    }
}

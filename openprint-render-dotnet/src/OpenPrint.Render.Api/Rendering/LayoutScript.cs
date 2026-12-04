using System.Security.Cryptography;
using System.Text;
using GateC;
using Jint;

namespace OpenPrint.Render.Api.Rendering;

/// <summary>
/// 布局 bundle 的进程级单例：启动时校验 SHA-256，PrepareScript 只做一次，
/// 每个请求新建 Engine 后执行同一份 prepared AST（Engine 不是线程安全的）。
/// </summary>
public sealed class LayoutScript
{
    private readonly Action<Engine> _load;
    private readonly byte[] _sourceBytes;

    public string Sha256 { get; }
    public string Path { get; }
    public int Bytes => _sourceBytes.Length;

    public LayoutScript(string bundlePath, string? expectedSha256)
    {
        Path = bundlePath;
        _sourceBytes = File.ReadAllBytes(bundlePath);
        if (_sourceBytes.Length == 0)
        {
            throw new InvalidOperationException($"布局 bundle 为空: {bundlePath}");
        }

        Sha256 = Convert.ToHexString(SHA256.HashData(_sourceBytes)).ToLowerInvariant();
        if (!string.IsNullOrWhiteSpace(expectedSha256) &&
            !string.Equals(Sha256, expectedSha256.Trim(), StringComparison.OrdinalIgnoreCase))
        {
            throw new InvalidOperationException(
                $"布局 bundle SHA-256 不匹配（fail closed）：实际 {Sha256}，期望 {expectedSha256}");
        }

        var source = Encoding.UTF8.GetString(_sourceBytes);
        var prepared = Engine.PrepareScript(source, "layout.bundle.js");
        _load = engine => engine.Evaluate(prepared);
    }

    public Engine CreateEngine(
        Func<string, double, string, double, bool, string> measure,
        TimeSpan timeout)
    {
        var engine = LayoutEngineHost.Create(measure, timeout);
        _load(engine);
        return engine;
    }
}

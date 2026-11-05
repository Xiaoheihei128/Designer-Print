using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Threading;
using System.Threading.Tasks;

namespace ReportDesigner.Api.Services;

/// <summary>
/// 内存版 jobStore —— 单进程, 零依赖, 适合 dev/test/单机部署
///
/// 注意事项:
///   - 多实例部署时会各自存各自的 job(用户可能被路由到错的实例)
///     生产请改 Redis 版
///   - 进程重启 = 所有 job 丢失(刚好 5 分钟短 TTL 可接受)
/// </summary>
public sealed class MemoryPrintJobStore : IPrintJobStore, IDisposable
{
    // ConcurrentDictionary: 多线程安全
    private readonly ConcurrentDictionary<string, JobEntry> _jobs = new();

    // 静态单例: 全进程共享同一个存储
    private static readonly Lazy<MemoryPrintJobStore> _instance =
        new(() => new MemoryPrintJobStore());

    public static MemoryPrintJobStore Instance => _instance.Value;

    private readonly Timer _sweeper;

    private MemoryPrintJobStore()
    {
        // 每分钟扫一次过期项
        _sweeper = new Timer(
            _ => SweepExpired(),
            null,
            dueTime: TimeSpan.FromMinutes(1),
            period: TimeSpan.FromMinutes(1));
    }

    public Task<string> SaveAsync(string json, TimeSpan? ttl = null)
    {
        var effectiveTtl = ttl ?? TimeSpan.FromMinutes(5);
        var jobId = $"job_{Guid.NewGuid():N}";
        var entry = new JobEntry
        {
            Json = json,
            ExpireAt = DateTime.UtcNow.Add(effectiveTtl),
        };
        _jobs[jobId] = entry;
        return Task.FromResult(jobId);
    }

    public Task<string?> TakeAsync(string jobId)
    {
        if (string.IsNullOrEmpty(jobId)) return Task.FromResult<string?>(null);

        if (!_jobs.TryRemove(jobId, out var entry))
        {
            return Task.FromResult<string?>(null);
        }

        // 过期了返回 null(虽然已经删了, 显式判断给调用方更明确的信息)
        if (entry.ExpireAt < DateTime.UtcNow)
        {
            return Task.FromResult<string?>(null);
        }

        return Task.FromResult<string?>(entry.Json);
    }

    /// <summary>扫过期 —— 防止内存无限增长</summary>
    private void SweepExpired()
    {
        var now = DateTime.UtcNow;
        var expiredKeys = new List<string>();
        foreach (var kvp in _jobs)
        {
            if (kvp.Value.ExpireAt < now)
                expiredKeys.Add(kvp.Key);
        }
        foreach (var k in expiredKeys)
            _jobs.TryRemove(k, out _);
    }

    /// <summary>调试用: 当前 job 数量</summary>
    public int Count => _jobs.Count;

    public void Dispose()
    {
        _sweeper?.Dispose();
    }

    private sealed class JobEntry
    {
        public required string Json { get; init; }
        public required DateTime ExpireAt { get; init; }
    }
}

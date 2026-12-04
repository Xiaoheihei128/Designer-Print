using OpenPrint.Render.Api.Http;

namespace OpenPrint.Render.Api.Rendering;

/// <summary>
/// /preview 调度器，语义对齐 native-renderer/src/server/preview-service.ts：
/// - 同一 sessionId 串行；新请求取代尚未完成的旧请求（旧请求 409 SUPERSEDED）；
/// - 仅当该会话已有渲染在执行时，新请求延迟 350ms 起步（忙会话去抖合并）；空闲会话立即执行；
/// - 总超时从提交起算（含排队），超时 504 TIMEOUT；
/// - 队列按条数有界，满则 429 BUSY（Retry-After: 1）；
/// - 客户端断开只取消本次请求（409 CANCELLED），不影响会话内更新请求；
/// - 失败不降级，成功结果由调用方写入预览缓存。
/// 渲染本身是同步 CPU 工作，每个 worker 在自己的线程上串行执行。
/// </summary>
public sealed class PreviewScheduler : IAsyncDisposable
{
    private sealed class Pending
    {
        public required string SessionId { get; init; }
        public required RenderJob Job { get; init; }
        public required TaskCompletionSource<RenderOutput> Completion { get; init; }
        public required CancellationTokenSource Cancellation { get; init; }
        public CancellationTokenRegistration Registration { get; set; }
        public Timer? Timer { get; set; }
        public long ReadyAtMs { get; set; }
        public bool Settled { get; set; }
        public string? CancelReason { get; set; }
    }

    private readonly object _gate = new();
    private readonly List<Pending> _queue = new();
    private readonly Dictionary<string, Pending> _running = new(StringComparer.Ordinal);
    private readonly RenderWorker[] _workers;
    private readonly Task[] _loops;
    private readonly SemaphoreSlim _wake = new(0);
    private readonly CancellationTokenSource _shutdown = new();
    private readonly int _debounceMs;
    private readonly int _timeoutMs;
    private readonly int _maxQueue;
    private readonly ILogger _logger;
    private int _runningCount;

    public PreviewScheduler(
        IReadOnlyList<RenderWorker> workers,
        int debounceMs,
        int timeoutMs,
        int maxQueue,
        ILogger logger)
    {
        _workers = workers.ToArray();
        _debounceMs = Math.Clamp(debounceMs, 0, 5_000);
        _timeoutMs = Math.Max(1, timeoutMs);
        _maxQueue = Math.Max(0, maxQueue);
        _logger = logger;
        _loops = _workers.Select(worker => Task.Run(() => LoopAsync(worker))).ToArray();
    }

    public (int Queued, int Running, int Waiting, int Capacity) Stats()
    {
        lock (_gate)
        {
            return (_queue.Count, _runningCount, _queue.Count, _maxQueue);
        }
    }

    /// <summary>
    /// 取代同会话未完成请求（不提交新任务）。
    /// 对齐 preview-service.ts：/preview 在查缓存之前就先取代旧请求，保证最新请求优先。
    /// </summary>
    public void Supersede(string sessionId)
    {
        var removedQueued = false;
        lock (_gate)
        {
            if (_shutdown.IsCancellationRequested) return;
            removedQueued = SupersedeLocked(sessionId, "SUPERSEDED");
        }
        if (removedQueued) _wake.Release();
    }

    /// <summary>提交一次预览；同一 sessionId 的旧请求被立即结算为 409 SUPERSEDED。</summary>
    public async Task<RenderOutput> SubmitAsync(
        string sessionId,
        RenderJob job,
        CancellationToken requestAborted)
    {
        requestAborted.ThrowIfCancellationRequested();

        var completion = new TaskCompletionSource<RenderOutput>(TaskCreationOptions.RunContinuationsAsynchronously);
        Pending pending;
        lock (_gate)
        {
            if (_shutdown.IsCancellationRequested)
            {
                throw new RenderFailureException(409, "CANCELLED", "预览服务已关闭");
            }

            // 队列可能有被取代的条目被移除；SubmitAsync 末尾本来就会 _wake.Release()。
            _ = SupersedeLocked(sessionId, "SUPERSEDED");

            if (_queue.Count >= _maxQueue)
            {
                throw new ApiException(429, "BUSY", $"预览队列已满（{_maxQueue}），请稍后重试", retryAfterSeconds: 1);
            }

            var busy = _running.ContainsKey(sessionId);
            pending = new Pending
            {
                SessionId = sessionId,
                Job = job,
                Completion = completion,
                Cancellation = CancellationTokenSource.CreateLinkedTokenSource(requestAborted),
                ReadyAtMs = Environment.TickCount64 + (busy ? _debounceMs : 0),
            };
            pending.Timer = new Timer(
                state => OnTimeout((Pending)state!),
                pending,
                _timeoutMs,
                Timeout.Infinite);
            _queue.Add(pending);
        }

        // 注册放在锁外：取消回调会再次进入锁；若提交前客户端已断开，链接 CTS 已取消，
        // 这里会立即回调并结算本次请求。
        if (requestAborted.CanBeCanceled)
        {
            pending.Registration = requestAborted.Register(state => OnRequestAborted((Pending)state!), pending);
        }
        _wake.Release();

        try
        {
            return await completion.Task.ConfigureAwait(false);
        }
        finally
        {
            pending.Registration.Unregister();
        }
    }

    private async Task LoopAsync(RenderWorker worker)
    {
        try
        {
            while (true)
            {
                Pending? next = null;
                var waitMs = Timeout.Infinite;
                lock (_gate)
                {
                    if (_shutdown.IsCancellationRequested) return;

                    var now = Environment.TickCount64;
                    for (var i = 0; i < _queue.Count; i++)
                    {
                        var candidate = _queue[i];
                        if (candidate.Settled)
                        {
                            _queue.RemoveAt(i--);
                            continue;
                        }
                        if (_running.ContainsKey(candidate.SessionId)) continue;
                        if (candidate.ReadyAtMs <= now)
                        {
                            _queue.RemoveAt(i);
                            _running[candidate.SessionId] = candidate;
                            _runningCount++;
                            next = candidate;
                            break;
                        }
                        var delay = (int)Math.Min(int.MaxValue, candidate.ReadyAtMs - now);
                        if (waitMs == Timeout.Infinite || delay < waitMs) waitMs = delay;
                    }

                    if (next is null && _runningCount > 0 && _queue.Count == 0)
                    {
                        waitMs = Timeout.Infinite;
                    }
                }

                if (next is not null)
                {
                    await RunAsync(worker, next).ConfigureAwait(false);
                    _wake.Release();
                    continue;
                }

                await _wake.WaitAsync(waitMs, _shutdown.Token).ConfigureAwait(false);
            }
        }
        catch (OperationCanceledException) when (_shutdown.IsCancellationRequested)
        {
            // 正常停机。
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "preview scheduler loop failed");
        }
    }

    private async Task RunAsync(RenderWorker worker, Pending pending)
    {
        RenderOutput? output = null;
        try
        {
            lock (_gate)
            {
                if (pending.Settled) return;
            }

            var remaining = pending.Job.DeadlineUtc - DateTime.UtcNow;
            if (remaining <= TimeSpan.Zero)
            {
                throw new RenderFailureException(504, "TIMEOUT", $"预览超时（{_timeoutMs}ms）");
            }

            output = await Task.Run(
                () => worker.Render(pending.Job, pending.Cancellation.Token),
                CancellationToken.None).ConfigureAwait(false);

            var accepted = false;
            lock (_gate)
            {
                if (!pending.Settled)
                {
                    SettleLocked(pending, output, null);
                    accepted = true;
                }
            }
            if (!accepted) output = null;
        }
        catch (OperationCanceledException)
        {
            lock (_gate)
            {
                if (!pending.Settled)
                {
                    SettleLocked(pending, null, ErrorFor(pending.CancelReason ?? "CANCELLED"));
                }
            }
        }
        catch (RenderFailureException ex)
        {
            lock (_gate)
            {
                if (!pending.Settled) SettleLocked(pending, null, ex);
            }
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "preview render failed session={SessionId}", pending.SessionId);
            lock (_gate)
            {
                if (!pending.Settled)
                {
                    SettleLocked(
                        pending,
                        null,
                        new RenderFailureException(500, "RENDER_FAILED", "预览渲染失败"));
                }
            }
        }
        finally
        {
            lock (_gate)
            {
                if (_running.TryGetValue(pending.SessionId, out var current) &&
                    ReferenceEquals(current, pending))
                {
                    _running.Remove(pending.SessionId);
                }
                _runningCount--;
            }
        }
    }

    private void OnTimeout(Pending pending)
    {
        var removed = false;
        lock (_gate)
        {
            if (pending.Settled) return;
            removed = RemoveQueuedLocked(pending);
            pending.CancelReason = "TIMEOUT";
            SettleLocked(pending, null, ErrorFor("TIMEOUT"));
            pending.Cancellation.Cancel();
        }
        if (removed) _wake.Release();
    }

    private void OnRequestAborted(Pending pending)
    {
        var removed = false;
        lock (_gate)
        {
            if (pending.Settled) return;
            removed = RemoveQueuedLocked(pending);
            pending.CancelReason = "CANCELLED";
            SettleLocked(pending, null, ErrorFor("CANCELLED"));
            pending.Cancellation.Cancel();
        }
        if (removed) _wake.Release();
    }

    private bool SupersedeLocked(string sessionId, string reason)
    {
        if (_running.TryGetValue(sessionId, out var current) && !current.Settled)
        {
            current.CancelReason = reason;
            SettleLocked(current, null, ErrorFor(reason));
            current.Cancellation.Cancel();
        }

        var removedQueued = false;
        for (var i = _queue.Count - 1; i >= 0; i--)
        {
            var queued = _queue[i];
            if (!string.Equals(queued.SessionId, sessionId, StringComparison.Ordinal)) continue;
            _queue.RemoveAt(i);
            removedQueued = true;
            if (queued.Settled) continue;
            queued.CancelReason = reason;
            SettleLocked(queued, null, ErrorFor(reason));
            queued.Cancellation.Cancel();
        }
        return removedQueued;
    }

    private bool RemoveQueuedLocked(Pending pending)
    {
        var index = _queue.IndexOf(pending);
        if (index < 0) return false;
        _queue.RemoveAt(index);
        return true;
    }

    private void SettleLocked(Pending pending, RenderOutput? output, Exception? error)
    {
        if (pending.Settled) return;
        pending.Settled = true;
        pending.Timer?.Dispose();
        pending.Timer = null;
        if (output is not null)
        {
            pending.Completion.TrySetResult(output);
        }
        else
        {
            pending.Completion.TrySetException(
                error ?? new RenderFailureException(500, "RENDER_FAILED", "预览渲染失败"));
        }
    }

    private RenderFailureException ErrorFor(string reason) => reason switch
    {
        "SUPERSEDED" => new RenderFailureException(409, "SUPERSEDED", "请求已被更新的预览取代"),
        "TIMEOUT" => new RenderFailureException(504, "TIMEOUT", $"预览超时（{_timeoutMs}ms）"),
        _ => new RenderFailureException(409, "CANCELLED", "请求已取消"),
    };

    public async ValueTask DisposeAsync()
    {
        _shutdown.Cancel();
        lock (_gate)
        {
            foreach (var pending in _queue)
            {
                if (pending.Settled) continue;
                pending.CancelReason = "CANCELLED";
                SettleLocked(pending, null, ErrorFor("CANCELLED"));
                pending.Cancellation.Cancel();
            }
            _queue.Clear();
            foreach (var pending in _running.Values)
            {
                if (pending.Settled) continue;
                pending.CancelReason = "CANCELLED";
                SettleLocked(pending, null, ErrorFor("CANCELLED"));
                pending.Cancellation.Cancel();
            }
        }

        try
        {
            await Task.WhenAll(_loops).WaitAsync(TimeSpan.FromSeconds(10)).ConfigureAwait(false);
        }
        catch
        {
            // 停机超时：进程即将退出，交给操作系统回收。
        }

        _wake.Dispose();
        _shutdown.Dispose();
        // 只有 loop 全部退出后才能释放字体/绘制栈。
        if (_loops.All(loop => loop.IsCompleted))
        {
            foreach (var worker in _workers) worker.Dispose();
        }
    }
}

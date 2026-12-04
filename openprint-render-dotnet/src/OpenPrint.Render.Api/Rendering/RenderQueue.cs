using System.Threading.Channels;
using OpenPrint.Render.Api.Http;

namespace OpenPrint.Render.Api.Rendering;

/// <summary>
/// 有界队列 + 固定 worker 池。与 native-renderer 的 PreviewService 调度对齐的最小实现：
/// 总超时含排队；队列满 429 BUSY；每个请求由独立 worker 串行执行。
/// 尚未实现 /preview 的 350ms 去抖与同会话取代（见 README 宿主限制）。
/// </summary>
public sealed class RenderQueue : IAsyncDisposable
{
    private sealed class WorkItem
    {
        public required RenderJob Job { get; init; }
        public required CancellationToken Token { get; init; }
        public required TaskCompletionSource<RenderOutput> Completion { get; init; }
    }

    private readonly Channel<WorkItem> _channel;
    private readonly RenderWorker[] _workers;
    private readonly Task[] _loops;
    private readonly CancellationTokenSource _shutdown = new();
    private readonly ILogger<RenderQueue> _logger;
    private readonly string _name;
    private readonly int _capacity;
    private int _queued;
    private int _running;

    public RenderQueue(
        string name,
        IReadOnlyList<RenderWorker> workers,
        int capacity,
        ILogger<RenderQueue> logger)
    {
        _name = name;
        _workers = workers.ToArray();
        _logger = logger;
        _capacity = capacity;
        _channel = Channel.CreateBounded<WorkItem>(new BoundedChannelOptions(capacity)
        {
            FullMode = BoundedChannelFullMode.Wait,
            SingleWriter = false,
            SingleReader = false,
            AllowSynchronousContinuations = false,
        });
        _loops = _workers.Select(worker => Task.Run(() => ConsumeAsync(worker))).ToArray();
    }

    public (int Queued, int Running, int Waiting, int Capacity) Stats()
        => (Volatile.Read(ref _queued), Volatile.Read(ref _running), _channel.Reader.Count, _capacity);

    public async Task<RenderOutput> SubmitAsync(RenderJob job, CancellationToken requestAborted)
    {
        var completion = new TaskCompletionSource<RenderOutput>(TaskCreationOptions.RunContinuationsAsynchronously);
        var item = new WorkItem
        {
            Job = job,
            Token = requestAborted,
            Completion = completion,
        };

        using var registration = requestAborted.Register(
            static state =>
            {
                var work = (WorkItem)state!;
                work.Completion.TrySetCanceled(work.Token);
            },
            item);

        Interlocked.Increment(ref _queued);
        if (!_channel.Writer.TryWrite(item))
        {
            Interlocked.Decrement(ref _queued);
            throw new ApiException(
                429,
                "BUSY",
                $"{_name} 队列已满，请稍后重试",
                retryAfterSeconds: 1);
        }

        return await completion.Task.ConfigureAwait(false);
    }

    private async Task ConsumeAsync(RenderWorker worker)
    {
        try
        {
            await foreach (var item in _channel.Reader.ReadAllAsync(_shutdown.Token))
            {
                Interlocked.Decrement(ref _queued);
                Interlocked.Increment(ref _running);
                try
                {
                    if (item.Token.IsCancellationRequested)
                    {
                        item.Completion.TrySetCanceled(item.Token);
                        continue;
                    }

                    var output = worker.Render(item.Job, item.Token);
                    item.Completion.TrySetResult(output);
                }
                catch (OperationCanceledException)
                {
                    item.Completion.TrySetCanceled(item.Token);
                }
                catch (Exception ex)
                {
                    if (ex is not RenderFailureException && ex is not ApiException)
                    {
                        _logger.LogError(ex, "{Queue} worker failed", _name);
                    }
                    item.Completion.TrySetException(ex);
                }
                finally
                {
                    Interlocked.Decrement(ref _running);
                }
            }
        }
        catch (OperationCanceledException) when (_shutdown.IsCancellationRequested)
        {
            // 正常停机。
        }
    }

    public async ValueTask DisposeAsync()
    {
        _channel.Writer.TryComplete();
        try
        {
            await Task.WhenAll(_loops).WaitAsync(TimeSpan.FromSeconds(10));
        }
        catch
        {
            _shutdown.Cancel();
            try
            {
                await Task.WhenAll(_loops).WaitAsync(TimeSpan.FromSeconds(5));
            }
            catch
            {
                // 停机超时：进程即将退出。
            }
        }

        while (_channel.Reader.TryRead(out var pending))
        {
            Interlocked.Decrement(ref _queued);
            pending.Completion.TrySetCanceled();
        }

        foreach (var worker in _workers) worker.Dispose();
        _shutdown.Dispose();
    }
}

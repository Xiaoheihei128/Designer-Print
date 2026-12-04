namespace OpenPrint.Render.Api.Rendering;

/// <summary>
/// 进程内 LRU + TTL 图片缓存。按条目数和总字节数双重限额，避免 128×20MB 把内存打爆；
/// 缓存只存最终字节与响应元数据，不存模板/业务数据。
/// </summary>
public sealed class RenderCache
{
    private sealed class Entry
    {
        public required string Key { get; init; }
        public required RenderOutput Output { get; init; }
        public required long ExpiresAtMs { get; init; }
    }

    private readonly object _gate = new();
    private readonly Dictionary<string, LinkedListNode<Entry>> _map = new(StringComparer.Ordinal);
    private readonly LinkedList<Entry> _lru = new();
    private readonly int _ttlMs;
    private readonly int _maxEntries;
    private readonly long _maxBytes;
    private long _bytes;
    private int _count;

    public RenderCache(int ttlMs, int maxEntries, long maxBytes)
    {
        _ttlMs = ttlMs;
        _maxEntries = maxEntries;
        _maxBytes = maxBytes;
    }

    public bool Enabled => _ttlMs > 0 && _maxEntries > 0 && _maxBytes > 0;

    public RenderOutput? TryGet(string key)
    {
        if (!Enabled) return null;
        var now = Environment.TickCount64;
        lock (_gate)
        {
            if (!_map.TryGetValue(key, out var node)) return null;
            if (node.Value.ExpiresAtMs <= now)
            {
                Remove(node);
                return null;
            }
            _lru.Remove(node);
            _lru.AddFirst(node);
            return node.Value.Output.AsCached();
        }
    }

    public void Set(RenderOutput output)
    {
        if (!Enabled) return;
        var size = output.Bytes.LongLength;
        if (size > _maxBytes) return;

        var entry = new Entry
        {
            Key = output.Etag,
            Output = output,
            ExpiresAtMs = Environment.TickCount64 + _ttlMs,
        };

        lock (_gate)
        {
            if (_map.TryGetValue(entry.Key, out var existing)) Remove(existing);

            var node = _lru.AddFirst(entry);
            _map[entry.Key] = node;
            _bytes += size;
            _count++;

            while ((_count > _maxEntries || _bytes > _maxBytes) && _lru.Count > 1)
            {
                Remove(_lru.Last!);
            }
        }
    }

    public (int Entries, long Bytes) Stats()
    {
        lock (_gate)
        {
            return (_count, _bytes);
        }
    }

    private void Remove(LinkedListNode<Entry> node)
    {
        var entry = node.Value;
        _lru.Remove(node);
        _map.Remove(entry.Key);
        _bytes -= entry.Output.Bytes.LongLength;
        _count--;
    }
}

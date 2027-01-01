using System.Diagnostics;
using System.Runtime.ExceptionServices;
using Windows.Graphics;

namespace Fischless.GameCapture.Graphics.Helpers;

// A session has one producer on its WGC thread and one consumer under its
// capture lock. The producer returns unused frames to the pool on arrival.
// Otherwise, after a long OCR pass, the next capture could read the oldest
// frame that still fit in the pool.
internal sealed class WgcFrameInbox<TFrame> where TFrame : class, IDisposable
{
    // The renderer and this inbox can each hold a pool frame. WGC needs
    // one more slot to deliver the image that will replace the pending one.
    public const int PoolSize = 3;

    // The lock only protects a swap. Never wait on WGC while holding it.
    private readonly object _gate = new();
    /// <summary>Serializes reads with resize and final cleanup.</summary>
    private readonly WgcCapturePump _pump;
    /// <summary>Lifetime of the session that created this pool.</summary>
    private readonly WgcCaptureGeneration _generation;
    /// <summary>Reads this session's pool on its owning thread.</summary>
    private readonly Func<TFrame?> _takeNext;
    /// <summary>Returns the native exposure timestamp in 100 ns units.</summary>
    private readonly Func<TFrame, long> _timestamp;
    /// <summary>Returns the bounds of that exposure.</summary>
    private readonly Func<TFrame, SizeInt32> _size;
    /// <summary>Marks acquisition in the same QPC units as the renderer.</summary>
    private readonly Func<long> _clock;
    /// <summary>Cached action posted for a batch of notifications.</summary>
    private readonly Action _receive;
    /// <summary>One when a receive operation is already queued.</summary>
    private int _scheduled;
    /// <summary>First native read error, delivered to the existing capture error handler.</summary>
    private ExceptionDispatchInfo? _readFailure;

    // Only the producer advances this clock. Consuming a frame does not
    // make an older image eligible to fill the inbox.
    private long _latest;
    /// <summary>Owned here until it is taken or superseded.</summary>
    private TFrame? _pending;
    /// <summary>Acquisition time of the pending image.</summary>
    private long _receivedAt;
    /// <summary>Dimensions of the pending image.</summary>
    private SizeInt32 _pendingSize;

    /// <summary>Bind the inbox to this pool and its capture clock.</summary>
    public WgcFrameInbox(WgcCapturePump pump, WgcCaptureGeneration generation, Func<TFrame?> takeNext,
        Func<TFrame, long> timestamp, Func<TFrame, SizeInt32> size, Func<long>? clock = null)
    {
        _pump = pump;
        _generation = generation;
        _takeNext = takeNext;
        _timestamp = timestamp;
        _size = size;
        _clock = clock ?? Stopwatch.GetTimestamp;
        _receive = Receive;
    }

    /// <summary>Signal an arrival without waiting on a queued resize.</summary>
    public void SignalArrival()
    {
        _generation.SignalArrival();
        ScheduleRead();
    }

    /// <summary>Queue at most one drain, including a retry after a failed capture.</summary>
    private void ScheduleRead()
    {
        if (_generation.IsActive && Volatile.Read(ref _readFailure) is null &&
            Interlocked.Exchange(ref _scheduled, 1) == 0 && !_pump.TryPostFrameRead(_receive))
            Interlocked.Exchange(ref _scheduled, 0);
    }

    /// <summary>Keep the latest exposure and its original acquisition time.</summary>
    private void Receive()
    {
        // An arrival during the drain may queue one more pass. Clearing the
        // flag at the end could strand that last image in the pool.
        Interlocked.Exchange(ref _scheduled, 0);
        if (Volatile.Read(ref _readFailure) is not null) return;
        try
        {
            Drain();
        }
        catch (Exception error)
        {
            // The driver may already have reported a resize. Discard old
            // pixels before surfacing the failure on the consumer thread.
            try { Clear(); }
            catch (Exception cleanup) { error = new AggregateException(error, cleanup); }
            Volatile.Write(ref _readFailure, ExceptionDispatchInfo.Capture(error));
        }
    }

    /// <summary>Return superseded frames promptly and yield to queued resize/stop after one pool's worth.</summary>
    private void Drain()
    {
        for (var i = 0; i < PoolSize && _generation.IsActive; i++)
        {
            var frame = _takeNext();
            if (frame is null) return;
            try
            {
                var now = _clock();
                var at = _timestamp(frame);
                if (at <= _latest) continue;
                var size = _size(frame);
                if (!_generation.IsActive) return;
                lock (_gate)
                {
                    _latest = at;
                    _receivedAt = now;
                    _pendingSize = size;
                    (_pending, frame) = (frame, _pending);
                }
            }
            finally
            {
                frame?.Dispose();
            }
        }
    }

    /// <summary>Transfer the latest frame to the renderer, or leave its cached image unchanged.</summary>
    public TFrame? Take(out GameCaptureSourceInfo? source, out SizeInt32 size, GameCaptureCallTiming? timing = null)
    {
        source = null;
        size = default;
        if (timing is not null)
        {
            timing.FrameDelivery = "latest";
            timing.LastStage = "pool";
            timing.PoolStartedAtTicks = Stopwatch.GetTimestamp();
        }

        try
        {
            if (Interlocked.Exchange(ref _readFailure, null) is { } error)
            {
                // No third notification is required to recover if the last
                // frame arrived while the failing batch was still running.
                ScheduleRead();
                error.Throw();
            }

            long timestamp, received;
            TFrame? frame;
            lock (_gate)
            {
                timestamp = _latest;
                received = _receivedAt;
                size = _pendingSize;
                frame = _pending;
                _pending = null;
            }

            if (frame is null)
            {
                if (timing is not null) timing.PoolResult = "empty";
                return null;
            }

            try
            {
                // Only this thread acquires source identities. The timestamp
                // tells the consumer how long the image waited in the inbox.
                source = _generation.TryAcquire(timestamp, received);
                if (timing is not null)
                {
                    timing.AcquiredSource = source;
                    timing.PoolResult = source is null ? "rejected_identity" : "acquired";
                }

                if (source is null) return null;
                var owned = frame;
                frame = null;
                return owned;
            }
            finally
            {
                frame?.Dispose();
            }
        }
        catch (Exception error)
        {
            if (timing is not null)
            {
                timing.PoolResult = "threw";
                timing.RecordFailure(error);
            }
            throw;
        }
        finally
        {
            if (timing is not null) timing.PoolCompletedAtTicks = Stopwatch.GetTimestamp();
        }
    }

    /// <summary>Use arrival delivery by default. Request "on_demand" to measure the two-pull baseline.</summary>
    internal static bool UseLatest(Dictionary<string, object>? settings)
    {
        if (settings is null || !settings.TryGetValue("FrameDelivery", out var value)) return true;
        return value switch
        {
            "latest" => true,
            "on_demand" => false,
            _ => throw new ArgumentException("FrameDelivery must be latest or on_demand.", nameof(settings))
        };
    }

    /// <summary>Discard the old pool's image on the pump, before resize or final disposal.</summary>
    public void Clear()
    {
        TFrame? old;
        lock (_gate)
        {
            old = _pending;
            _pending = null;
        }

        old?.Dispose();
    }
}

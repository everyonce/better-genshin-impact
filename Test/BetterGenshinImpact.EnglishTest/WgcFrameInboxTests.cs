using System.Collections.Concurrent;
using Fischless.GameCapture;
using Fischless.GameCapture.Graphics.Helpers;
using Windows.Graphics;
using Xunit;

namespace BetterGenshinImpact.EnglishTest;

/// <summary>A pool with three slots and a slower consumer models WGC ownership without starting an app.</summary>
public sealed class WgcFrameInboxTests : IDisposable
{
    /// <summary>Limit test waits even when a regression would deadlock the pump.</summary>
    private static readonly TimeSpan Timeout = TimeSpan.FromSeconds(5);
    /// <summary>Run each test on its own WGC pump.</summary>
    private readonly WgcCapturePump _pump = new();
    /// <summary>Lifetime and exposure clock for the test.</summary>
    private readonly WgcCaptureGeneration _generation = new();
    /// <summary>Frames that WGC has ready to deliver.</summary>
    private readonly ConcurrentQueue<Frame> _ready = new();
    /// <summary>Track ownership through final teardown.</summary>
    private readonly List<Frame> _created = [];
    /// <summary>Active delivery path, bound to this pool.</summary>
    private readonly WgcFrameInbox<Frame> _inbox;
    /// <summary>Number of pool slots reserved by outstanding frames.</summary>
    private int _busy;
    /// <summary>Fake QPC acquisition clock.</summary>
    private long _clock;
    /// <summary>One-shot hook to signal or throw during a native call.</summary>
    private Action? _duringPull;
    /// <summary>Number of attempts, including empty reads.</summary>
    private int _pulls;

    /// <summary>Construct the real delivery path around the fake pool.</summary>
    public WgcFrameInboxTests()
    {
        _inbox = new WgcFrameInbox<Frame>(_pump, _generation, Pull, f => f.Timestamp, f => f.Bounds, () => ++_clock);
    }

    /// <summary>Reproduce a callback or driver error inside TryGetNextFrame.</summary>
    private Frame? Pull()
    {
        _pulls++;
        Interlocked.Exchange(ref _duringPull, null)?.Invoke();
        return _ready.TryDequeue(out var frame) ? frame : null;
    }

    /// <summary>Fail if the pool would run out of slots before a capture can arrive.</summary>
    private Frame Enqueue(long timestamp, int width = 1920)
    {
        Assert.InRange(Interlocked.Increment(ref _busy), 1, WgcFrameInbox<Frame>.PoolSize);
        var frame = new Frame(timestamp, width, () => Interlocked.Decrement(ref _busy));
        _created.Add(frame);
        _ready.Enqueue(frame);
        return frame;
    }

    /// <summary>Publish a notification and wait for the corresponding drain.</summary>
    private void Arrive()
    {
        _inbox.SignalArrival();
        Flush();
    }

    /// <summary>Wait in FIFO order without sleeps or timing assumptions.</summary>
    private void Flush() => _pump.Run(static () => { }, Timeout);

    /// <summary>Stop on the owning thread and account for every frame.</summary>
    public void Dispose()
    {
        _generation.Deactivate();
        Assert.True(WgcCapturePump.WaitWithoutWrapping(_pump.Retire(_inbox.Clear), Timeout));
        while (_ready.TryDequeue(out var frame)) frame.Dispose();
        Assert.All(_created, f => Assert.Equal(1, f.Releases));
        Assert.Equal(0, _busy);
    }

    /// <summary>A native frame occupies a slot until the renderer or producer releases it.</summary>
    private sealed class Frame(long timestamp, int width, Action release) : IDisposable
    {
        /// <summary>Exposure in native units.</summary>
        public long Timestamp => timestamp;
        /// <summary>Bounds belonging to this exposure.</summary>
        public SizeInt32 Bounds => new() { Width = width, Height = 1080 };
        /// <summary>Used at teardown to detect missing or duplicate disposals.</summary>
        public int Releases;

        /// <summary>Release the simulated native slot once, counting all attempts.</summary>
        public void Dispose()
        {
            if (Interlocked.Increment(ref Releases) == 1) release();
        }
    }

    /// <summary>The renderer can hold one frame while the inbox keeps up with 120 arrivals.</summary>
    [Fact]
    public void SlowConsumerKeepsLatestExposureAndRealReceiptTime()
    {
        Enqueue(1);
        Arrive();
        using var rendering = _inbox.Take(out _, out _);
        for (var i = 2; i <= 121; i++)
        {
            Enqueue(i);
            Arrive();
        }

        var received = _clock;
        _clock += 1000;
        using var latest = _inbox.Take(out var source, out var size);
        Assert.Same(_created[0], rendering);
        Assert.Same(_created[^1], latest);
        Assert.Equal(1920, size.Width);
        Assert.Equal(new GameCaptureSourceInfo(_generation.Epoch, 121, received), source);
        Assert.Null(_inbox.Take(out var cached, out _));
        Assert.Null(cached);
        Assert.Equal(2, _busy);
    }

    /// <summary>Many callbacks behind a blocked driver should only schedule one drain.</summary>
    [Fact]
    public void BurstOfCallbacksQueuesOneDrain()
    {
        _pump.Run(() =>
        {
            Enqueue(10);
            Enqueue(11);
            Enqueue(12);
            for (var i = 0; i < 500; i++) _inbox.SignalArrival();
            Assert.Equal(0, _pulls);
        }, Timeout);
        Flush();
        Assert.Equal(500L, _generation.Arrivals);
        Assert.Equal(3, _pulls);
        using var frame = _inbox.Take(out _, out _);
        Assert.Same(_created[^1], frame);
    }

    /// <summary>Ignore an exposure even if it arrives after the newer one was consumed or cleared.</summary>
    [Theory]
    [InlineData(0)]
    [InlineData(-1)]
    [InlineData(15)]
    [InlineData(16)]
    public void EarlierFramesCannotRefillTheSlot(long badTime)
    {
        Enqueue(16);
        Enqueue(badTime);
        Arrive();
        using var frame = _inbox.Take(out _, out _);
        Assert.Same(_created[0], frame);
        Enqueue(badTime);
        Arrive();
        Assert.Null(_inbox.Take(out _, out _));

        Enqueue(19);
        Arrive();
        _pump.Run(_inbox.Clear, Timeout);
        Enqueue(19);
        Arrive();
        Assert.Null(_inbox.Take(out _, out _));
    }

    /// <summary>An arrival during the last pull queues another pass after the current one.</summary>
    [Fact]
    public void NotificationDuringLastPullIsNotLost()
    {
        Enqueue(1);
        Enqueue(2);
        Enqueue(3);

        // The third pull happens after frame 1 has been returned. Leave a
        // fourth frame in the pool for a follow-up job on the same pump.
        _duringPull = () => _duringPull = () => _duringPull = () =>
        {
            Enqueue(4);
            _inbox.SignalArrival();
        };
        Arrive();
        Flush();
        using var latest = _inbox.Take(out var source, out _);
        Assert.Same(_created[^1], latest);
        Assert.Equal(4L, source!.SourceTimestamp100ns);
    }

    /// <summary>The owner releases pending pixels before the pool changes dimensions.</summary>
    [Fact]
    public void ResizeDropsPendingOldBounds()
    {
        var old = Enqueue(1, 1600);
        Arrive();
        _pump.Run(() =>
        {
            _inbox.Clear();
            Assert.Equal(1, old.Releases);
        }, Timeout);
        Assert.Null(_inbox.Take(out _, out _));
        var newSize = Enqueue(2, 1920);
        Arrive();
        using var frame = _inbox.Take(out _, out var size);
        Assert.Same(newSize, frame);
        Assert.Equal(newSize.Bounds, size);
    }

    /// <summary>A native error reaches the consumer; recovery doesn't require a new arrival.</summary>
    [Fact]
    public void InterruptedBatchReportsItsFailureAndCanResume()
    {
        var old = Enqueue(1);
        Arrive();
        var next = Enqueue(2);
        var error = new InvalidOperationException("native read");
        _duringPull = () => throw error;
        Arrive();
        var stoppedAt = _pulls;
        Arrive();
        Assert.Equal(stoppedAt, _pulls);
        Assert.Equal(1, old.Releases);

        var timing = new GameCaptureCallTiming();
        Assert.Same(error, Assert.Throws<InvalidOperationException>(() => _inbox.Take(out _, out _, timing)));
        Assert.Equal("pool", timing.FailureStage);
        Assert.Equal("threw", timing.PoolResult);
        Flush();

        using var frame = _inbox.Take(out _, out _);
        Assert.Same(next, frame);
    }

    /// <summary>The producer cannot publish a frame after the session that owns it stops.</summary>
    [Fact]
    public void StopDuringNativeReadDefersCleanupButRefusesPublication()
    {
        using var entered = new ManualResetEventSlim();
        using var resume = new ManualResetEventSlim();
        var frame = Enqueue(1);
        _duringPull = () =>
        {
            entered.Set();
            if (!resume.Wait(Timeout)) throw new TimeoutException("Test did not release fake WGC read");
        };
        _inbox.SignalArrival();
        Assert.True(entered.Wait(Timeout));
        Task retired;
        try
        {
            _generation.Deactivate();
            retired = _pump.Retire(_inbox.Clear);
            Assert.False(_pump.TryPostFrameRead(static () => throw new InvalidOperationException()));
            Assert.False(retired.IsCompleted);
            Assert.Equal(0, frame.Releases);
        }
        finally
        {
            resume.Set();
        }

        Assert.True(WgcCapturePump.WaitWithoutWrapping(retired, Timeout));
        Assert.Equal(1, frame.Releases);
        _inbox.SignalArrival();
        Assert.Null(_inbox.Take(out _, out _));
    }

    /// <summary>A pending image is rejected when its generation becomes inactive.</summary>
    [Fact]
    public void StopAfterArrivalInvalidatesPendingFrame()
    {
        var frame = Enqueue(1);
        Arrive();
        _generation.Deactivate();
        var timing = new GameCaptureCallTiming();
        Assert.Null(_inbox.Take(out _, out _, timing));
        Assert.Equal(1, frame.Releases);
        Assert.Equal("rejected_identity", timing.PoolResult);
    }

    /// <summary>Measure only the work the consumer performed, even if many images preceded the read.</summary>
    [Fact]
    public void ConsumerTimingDoesNotReportNativePulls()
    {
        Enqueue(1);
        var last = Enqueue(2);
        Arrive();

        var timing = new GameCaptureCallTiming();
        using var frame = _inbox.Take(out var source, out _, timing);
        Assert.Same(last, frame);
        Assert.Equal(source, timing.AcquiredSource);
        Assert.Equal("latest", timing.FrameDelivery);
        Assert.Equal("acquired", timing.PoolResult);
        Assert.NotNull(timing.PoolStartedAtTicks);
        Assert.True(timing.PoolCompletedAtTicks >= timing.PoolStartedAtTicks);
        Assert.Equal(0, timing.PoolPullCount);
        Assert.Equal(0, timing.PoolFrameCount);
        Assert.Equal(0, timing.PoolDiscardedFrameCount);

        timing = new GameCaptureCallTiming();
        Assert.Null(_inbox.Take(out _, out _, timing));
        Assert.Equal("empty", timing.PoolResult);
        Assert.Null(timing.AcquiredSource);
    }

    /// <summary>A misspelled control condition must fail before creating a pool.</summary>
    [Fact]
    public void ArrivalDeliveryIsDefaultAndTheComparisonIsExplicit()
    {
        Assert.True(WgcFrameInbox<Frame>.UseLatest(null));
        Assert.True(WgcFrameInbox<Frame>.UseLatest([]));
        Assert.True(WgcFrameInbox<Frame>.UseLatest(new() { ["FrameDelivery"] = "latest" }));
        Assert.False(WgcFrameInbox<Frame>.UseLatest(new() { ["FrameDelivery"] = "on_demand" }));
        Assert.Throws<ArgumentException>(() => WgcFrameInbox<Frame>.UseLatest(new() { ["FrameDelivery"] = "ltest" }));
    }
}

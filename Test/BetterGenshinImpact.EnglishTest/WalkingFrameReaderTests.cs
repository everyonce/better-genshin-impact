using BetterGenshinImpact.Core.Script.Dependence;
using BetterGenshinImpact.GameTask.Model.Area;
using Microsoft.ClearScript.V8;
using OpenCvSharp;
using Xunit;

namespace BetterGenshinImpact.EnglishTest;

/// <summary>Exercise native image ownership while the pilot must keep responding to Stop.</summary>
public sealed class WalkingFrameReaderTests
{
    /// <summary>A hung capture cannot block cancellation or leak into a later walk.</summary>
    [Theory]
    [InlineData("discard")]
    [InlineData("stop")]
    [InlineData("cancel")]
    [InlineData("replace")]
    public async Task AbandonedCaptureDoesNotEscape(string reason)
    {
        using var finish = new ManualResetEventSlim();
        using var session = new CancellationTokenSource();
        using var pixels = new Mat(1, 1, MatType.CV_8UC3);
        var started = new TaskCompletionSource<int>(TaskCreationOptions.RunContinuationsAsynchronously);
        var reader = new WalkingFrameReader((pid, _) =>
        {
            started.SetResult(pid);
            finish.Wait();
            return new WalkingFrame(new ImageRegion(pixels, 0, 0), 100, Guid.NewGuid(), 4);
        });

        Assert.False(reader.Begin("s", "walk", 1));
        reader.Bind("s", 42, session.Token);
        Assert.False(reader.Begin("other", "walk", 1));
        Assert.True(reader.Begin("s", "walk", 1));
        try
        {
            Assert.Equal(42, await started.Task.WaitAsync(TimeSpan.FromSeconds(3)));

            // Require the caller to return before unblocking the capture.
            await Task.Run(() =>
            {
                Assert.Null(reader.TryTake("s", "walk", 1));
                Assert.False(reader.Begin("s", "walk", 2));
                switch (reason)
                {
                    case "discard": reader.Discard(); break;
                    case "stop": reader.Close(); break;
                    case "cancel": session.Cancel(); break;
                    case "replace": reader.Bind("s", 43, CancellationToken.None); break;
                }
            }).WaitAsync(TimeSpan.FromSeconds(1));
        }
        finally { finish.Set(); }

        Assert.True(SpinWait.SpinUntil(() => pixels.IsDisposed, TimeSpan.FromSeconds(3)));
        Assert.Null(reader.TryTake("s", "walk", 1));
    }

    /// <summary>A frame acquired after release may still contain a render from before key release.</summary>
    [Theory]
    [InlineData("fresh")]
    [InlineData("old")]
    [InlineData("restart")]
    [InlineData("stopped")]
    public void ReadEarlyRenderFromScript(string situation)
    {
        const long afterRelease = 1_900_000_000_040L;
        var epoch = Guid.NewGuid();
        using var js = new V8ScriptEngine(V8ScriptEngineFlags.UseCaseInsensitiveMemberBinding);
        using var pixels = new Mat(1, 1, MatType.CV_8UC3);
        using var stop = new CancellationTokenSource();

        var reads = 0;
        var reader = new WalkingFrameReader((_, _) => throw new Exception("Should not run OCR."),
            (pid, _) =>
            {
                Assert.Equal(42, pid);
                reads++;
                if (situation == "stopped") stop.Cancel();
                return new WalkingFrame(new ImageRegion(pixels, 0, 0),
                    situation == "old" ? afterRelease - 1 : afterRelease,
                    situation == "restart" ? Guid.NewGuid() : epoch, 42);
            });
        reader.Bind("session", 42, stop.Token);
        Assert.Null(reader.CaptureAfter("other", epoch.ToString("N"), afterRelease));
        Assert.Equal(0, reads);

        js.AddHostObject("walking", reader);
        js.Execute($"var sample = walking.captureAfter('session','{epoch:N}',{afterRelease});");
        reader.Close();
        Assert.Equal(1, reads);
        Assert.Equal(situation == "fresh", js.Evaluate("!!sample"));

        if (situation == "fresh")
        {
            Assert.False(pixels.IsDisposed);
            js.Execute("sample.dispose()");
        }
        Assert.True(pixels.IsDisposed);
    }

    /// <summary>The script gets one consumable result and owns it past reader shutdown.</summary>
    [Fact]
    public void ScriptCanBorrowTheExactCapture()
    {
        using var js = new V8ScriptEngine(V8ScriptEngineFlags.UseCaseInsensitiveMemberBinding);
        using var pixels = new Mat(1, 1, MatType.CV_8UC3);
        var reader = new WalkingFrameReader((_, _) =>
            new WalkingFrame(new ImageRegion(pixels, 0, 0), 100, Guid.NewGuid(), long.MaxValue));
        reader.Bind("s", 42, CancellationToken.None);

        js.AddHostObject("walking", reader);
        Assert.Equal(true, js.Evaluate("walking.begin('s','request',3)"));
        js.Execute("var sample=null;");
        Assert.True(SpinWait.SpinUntil(() =>
        {
            Assert.Null(reader.TryTake("s", "unrelated", 3));
            Assert.Null(reader.TryTake("s", "request", 4));
            return (bool)js.Evaluate("!!(sample=walking.tryTake('s','request',3))");
        }, TimeSpan.FromSeconds(3)));
        Assert.Equal(long.MaxValue.ToString(), js.Evaluate("sample.source"));
        reader.Close();
        Assert.Null(reader.TryTake("s", "request", 3));
        Assert.False(pixels.IsDisposed);
        Assert.Equal(1, js.Evaluate("sample.image.width"));
        js.Execute("sample.dispose()");
        Assert.True(pixels.IsDisposed);
    }
}

using BetterGenshinImpact.Core.Script;
using BetterGenshinImpact.Core.Script.Dependence;
using BetterGenshinImpact.GameTask.Model.Area;
using Microsoft.ClearScript.V8;
using OpenCvSharp;
using System.IO;
using System.Text.Json;
using Xunit;

namespace BetterGenshinImpact.EnglishTest;

/// <summary>Tests the contract between a walking capture, HUD recognition and retained evidence.</summary>
public sealed class WalkingEvidenceTests : IDisposable
{
    /// <summary>Private scratch directory and its ActOnePilot evidence tree.</summary>
    private readonly string _temp = Directory.CreateTempSubdirectory("walking-").FullName;
    /// <summary>Models the folder authorized to request in-motion images.</summary>
    private readonly string _root;

    /// <summary>Create an observation folder as a moving patrol would.</summary>
    public WalkingEvidenceTests()
    {
        _root = Path.Combine(_temp, "ActOnePilot");
        Directory.CreateDirectory(Path.Combine(_root, "observations", "trial"));
    }

    /// <summary>A distinctive source image whose pixel values must survive PNG encoding.</summary>
    private static WalkingFrame NewFrame() => new(
        new ImageRegion(new Mat(2, 2, MatType.CV_8UC1, new Scalar(17)), 0, 0), 100, Guid.NewGuid(), 1);

    /// <summary>Remove this test's evidence tree.</summary>
    public void Dispose() => Directory.Delete(_temp, true);

    /// <summary>Exercise publication through the real V8-to-C# boundary.</summary>
    [Fact]
    public async Task PublishedScreenshotMatchesTheSourceEvenAfterAnEditAndDisposalInScript()
    {
        using var source = NewFrame();
        source.PrepareEvidence(_root, default, () => source.Image.SrcMat.SetTo(Scalar.Black));
        bool? saved = null;
        await ScriptExecution.ExecuteAsync(_ =>
        {
            var engine = new V8ScriptEngine(V8ScriptEngineFlags.UseCaseInsensitiveMemberBinding
                | V8ScriptEngineFlags.EnableTaskPromiseConversion);
            engine.AddHostObject("file", new LimitedFile(_root));
            engine.AddHostObject("image", source);
            engine.AddHostObject("publish", new Action<bool>(value => saved = value));
            return engine;
        }, engine => engine.Evaluate("""
            (async () => {
                if (typeof file.writeImageAsync !== 'function') throw new Error('Missing async image method');
                const pending = file.writeWalkingFrameAsync('observations/trial/frame-1.png', image);
                image.dispose();
                publish(JSON.parse(await pending).saved);
            })()
            """), CancellationToken.None).WaitAsync(TimeSpan.FromSeconds(15));
        Assert.Equal(true, saved);
        using var written = Cv2.ImRead(Path.Combine(_root, "observations", "trial", "frame-1.png"), ImreadModes.Grayscale);
        Assert.Equal((byte)17, written.At<byte>(0, 0));
        Assert.Null(source.OriginalPng);
    }

    /// <summary>Speculative work must never create its own evidence or widen file access.</summary>
    [Fact]
    public async Task UnrecognizedAndUnusedImagesAreNeverWritten()
    {
        using var frame = NewFrame();
        var file = new LimitedFile(_root);

        async Task Refuses(string path)
        {
            using var receipt = JsonDocument.Parse(await file.WriteWalkingFrameAsync(path, frame));
            Assert.False(receipt.RootElement.GetProperty("saved").GetBoolean());
            Assert.Empty(Directory.EnumerateFiles(_temp, "*.png", SearchOption.AllDirectories));
        }

        const string destination = "observations/trial/frame-1.png";
        await Refuses(destination);
        frame.PrepareEvidence(_root, default, () => { });
        Assert.NotNull(frame.OriginalPng);
        await Refuses("frame-1.png");
        await Refuses("../observations/trial/frame-1.png");
        await Refuses("observations/trial/frame-1.jpg");
        await Refuses("observations/trial/settings.png");
        frame.Dispose();
        await Refuses(destination);
    }

    /// <summary>Neither a stop nor an OCR error may orphan an encoder holding native pixels.</summary>
    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task ReadWaitsForEncodeOnCancelAndFailure(bool cancel)
    {
        using var frame = NewFrame();
        using var token = new CancellationTokenSource();
        using var encoding = new ManualResetEventSlim();
        using var release = new ManualResetEventSlim();
        using var inspected = new ManualResetEventSlim();
        Mat? snapshot = null;
        var limit = TimeSpan.FromSeconds(30);

        var read = Task.Run(() => frame.PrepareEvidence(_root, token.Token,
            () =>
            {
                Assert.True(encoding.Wait(limit));
                if (cancel) token.Cancel();
                inspected.Set();
                if (!cancel) throw new IOException("HUD unavailable.");
            },
            image =>
            {
                snapshot = image;
                encoding.Set();
                Assert.True(release.Wait(limit));
                return [42];
            }));
        bool concurrent;
        try
        {
            concurrent = await Task.Run(() => inspected.Wait(limit) && !read.IsCompleted &&
                snapshot?.IsDisposed == false);
        }
        finally { release.Set(); }
        if (cancel) await Assert.ThrowsAnyAsync<OperationCanceledException>(() => read.WaitAsync(limit));
        else await Assert.ThrowsAsync<IOException>(() => read.WaitAsync(limit));

        Assert.True(concurrent);
        Assert.True(snapshot!.IsDisposed);
        Assert.Null(frame.OriginalPng);
    }

    /// <summary>Prepared and ordinary screenshots share one bounded writer.</summary>
    [Fact]
    public async Task APreparedWriteHoldsItsSlotUntilFailureAndThenReturnsIt()
    {
        var queue = new CaptureWriteQueue(1);
        using var frame = NewFrame();
        using var release = new ManualResetEventSlim();
        var pending = queue.TryWriteEncodedAsync(() =>
        {
            Assert.True(release.Wait(TimeSpan.FromSeconds(30)));
            throw new IOException("Write failed.");
        });

        bool accepted;
        try { accepted = await queue.TryWriteAsync(frame.Image.SrcMat, _ => true); }
        finally { release.Set(); }

        await Assert.ThrowsAsync<IOException>(() => pending);
        Assert.False(accepted);
        Assert.True(await queue.TryWriteAsync(frame.Image.SrcMat, _ => true));
    }

    /// <summary>On encoder failure the captured image remains owned by the reader.</summary>
    [Fact]
    public void FailedEncodeCannotPublish()
    {
        using var frame = NewFrame();
        Mat? snapshot = null;
        Assert.Throws<IOException>(() => frame.PrepareEvidence(_root, default, () => { }, image =>
        {
            snapshot = image;
            throw new IOException("PNG unavailable.");
        }));
        Assert.True(snapshot?.IsDisposed);
        Assert.False(frame.Image.SrcMat.IsDisposed);
        Assert.Null(frame.OriginalPng);
    }
}

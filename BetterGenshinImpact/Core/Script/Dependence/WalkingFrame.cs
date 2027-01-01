using BetterGenshinImpact.Core.Recognition;
using BetterGenshinImpact.GameTask;
using BetterGenshinImpact.GameTask.Model.Area;
using BetterGenshinImpact.GameTask.Runtime;
using Newtonsoft.Json;
using OpenCvSharp;
using System;
using System.Diagnostics;
using System.Linq;
using System.IO;
using System.Threading;
using System.Threading.Tasks;

namespace BetterGenshinImpact.Core.Script.Dependence;

/// <summary>A timestamped game image and its two HUD text regions, read from the same pixels.</summary>
public sealed class WalkingFrame : IDisposable
{
    /// <summary>The script may borrow this image until it disposes the frame.</summary>
    public ImageRegion Image { get; }

    /// <summary>Conservative source time, using the same clock and provider metadata as the GPU feed.</summary>
    public long CapturedAt { get; }

    /// <summary>Generation reported by the capture provider.</summary>
    public string Epoch { get; }

    /// <summary>Source frame as a string to preserve its precision in JavaScript.</summary>
    public string Source { get; }

    /// <summary>JSON avoids retaining native OCR regions or crossing the host boundary once per word.</summary>
    public string Hud { get; private set; } = "";

    /// <summary>True once the owned image has been released.</summary>
    private bool _disposed;

    /// <summary>Lossless screenshot from before OCR or any later edits through Image.SrcMat.</summary>
    private byte[]? _png;

    /// <summary>Immutable bytes for the native evidence writer. Never exposed to script.</summary>
    internal byte[]? OriginalPng => Volatile.Read(ref _png);

    /// <summary>Milliseconds spent encoding the screenshot alongside HUD recognition.</summary>
    public double EncodeMs { get; private set; }

    /// <summary>Milliseconds the reader still had to wait for that PNG after recognizing the HUD.</summary>
    public double EncodeWaitMs { get; private set; }

    /// <summary>Read the HUD and prepare evidence within the reader's single outstanding operation.</summary>
    internal void PrepareEvidence(string root, CancellationToken token, Action inspect, Func<Mat, byte[]>? encode = null)
    {
        ObjectDisposedException.ThrowIf(_disposed, this);
        if (OriginalPng != null) throw new InvalidOperationException("Screenshot already prepared.");
        token.ThrowIfCancellationRequested();
        CaptureStorageBudget.Check(Path.Combine(root, "observations"), CaptureStorageBudget.FrameReserveBytes);

        using var snapshot = Image.SrcMat.Clone();
        var worker = Task.Run(() =>
        {
            var start = Stopwatch.GetTimestamp();
            var png = encode == null ? CaptureImageWriter.Encode(root, snapshot, null) : encode(snapshot);
            EncodeMs = Stopwatch.GetElapsedTime(start).TotalMilliseconds;
            return png;
        }, token);

        // Join even on cancellation or failed OCR. The worker must finish before
        // we dispose its pixels or admit the next walking frame.
        byte[] prepared;
        try { inspect(); }
        finally
        {
            var start = Stopwatch.GetTimestamp();
            prepared = worker.GetAwaiter().GetResult();
            EncodeWaitMs = Stopwatch.GetElapsedTime(start).TotalMilliseconds;
        }

        token.ThrowIfCancellationRequested();
        Volatile.Write(ref _png, prepared);
    }

    /// <summary>Take ownership of the captured region.</summary>
    internal WalkingFrame(ImageRegion image, long capturedAt, Guid epoch, long source)
    {
        Image = image;
        CapturedAt = capturedAt;
        Epoch = epoch.ToString("N");
        Source = source.ToString("D");
    }

    /// <summary>Check the actual game window each time. The outer RDP window may stay minimized.</summary>
    private static bool Available(GameRuntime runtime, int pid) =>
        !runtime.IsStopping && runtime.Window.IsAlive && runtime.Window.ProcessId == pid &&
        runtime.Window.IsForeground && !runtime.Window.IsMinimized && runtime.Capture.IsCapturing;

    /// <summary>Capture once without retrying or starting a different capture session.</summary>
    internal static WalkingFrame? Capture(GameRuntime runtime, int pid, CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        if (!Available(runtime, pid)) return null;

        long start = Stopwatch.GetTimestamp();
        using var capture = runtime.Capture.Capture();
        long utc = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        if (capture == null || capture.Frame.Empty() || capture.Frame.Width != 1920 || capture.Frame.Height != 1080)
            return null;

        var timing = QuestFramePublisher.SourceTiming(capture.SourceInfo, capture.HostSnapshotInfo,
            runtime.IsDesktopCapture, start, Stopwatch.GetTimestamp());
        if (timing?.Source is not { } source || timing.Value.AgeMs is < 0 or > 100)
            return null;

        // Copy before recognition. Neither a new capture nor disposal of the
        // provider's frame can invalidate the pixels the script will inspect.
        Mat owned = capture.Frame.Clone();
        ImageRegion region;
        try { region = new CaptureContent(owned, 0, 0, runtime.SystemInfo).CaptureRectArea; }
        catch { owned.Dispose(); throw; }

        var result = new WalkingFrame(region, utc - (long)Math.Ceiling(timing.Value.AgeMs), source.Epoch, source.Id);
        try
        {
            if (!token.IsCancellationRequested && Available(runtime, pid))
                return result;
        }
        catch
        {
            result.Dispose();
            throw;
        }
        result.Dispose();
        return null;
    }

    /// <summary>Background experiment that also reads the text regions before offering the image.</summary>
    internal static WalkingFrame? Read(GameRuntime runtime, int pid, CancellationToken token, string root)
    {
        var result = Capture(runtime, pid, token);
        if (result == null) return null;
        try
        {
            result.PrepareEvidence(root, token, () => result.ReadHud(token));
            token.ThrowIfCancellationRequested();
            if (Available(runtime, pid)) return result;
            result.Dispose();
            return null;
        }
        catch
        {
            result.Dispose();
            throw;
        }
    }

    /// <summary>Release all borrowed detection regions before publishing plain text and boxes.</summary>
    private object ReadRows(int x, int y, int width, int height)
    {
        var start = Stopwatch.GetTimestamp();
        var regions = Image.FindMulti(RecognitionObject.Ocr(x, y, width, height));
        try
        {
            var rows = regions.Select(r => new { text = r.Text, x = r.X, y = r.Y, width = r.Width, height = r.Height });
            return new { rows = rows.ToArray(), elapsedMs = Stopwatch.GetElapsedTime(start).TotalMilliseconds };
        }
        finally
        {
            foreach (var region in regions)
                region.Dispose();
        }
    }

    /// <summary>Use exactly the rectangles read by the pilot's ordinary walking observations.</summary>
    private void ReadHud(CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        var full = ReadRows(0, 0, 1920, 1080);
        token.ThrowIfCancellationRequested();
        var tracker = ReadRows(65, 230, 630, 85);
        Hud = JsonConvert.SerializeObject(new { full, tracker, readAt = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() });
    }

    /// <summary>Release the native pixel buffer.</summary>
    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;
        Interlocked.Exchange(ref _png, null);
        Image.Dispose();
    }
}

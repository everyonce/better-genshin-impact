using System;
using System.IO;
using System.Threading;
using System.Threading.Tasks;
using OpenCvSharp;
using System.Security.Cryptography;
using System.Text.RegularExpressions;

namespace BetterGenshinImpact.Core.Script.Dependence;

internal sealed class CaptureImageWriter
{
    private static readonly object Gate = new();

    /// <summary>
    /// During the timing trial, overlap PNG encoding with a read of data that
    /// is likely to be needed during rotation. Join that work within the same
    /// admission slot, before attempting any exclusive open.
    /// </summary>
    internal static byte[] Encode(string root, Mat pixels, CaptureWriteTiming? timing)
    {
        using CancellationTokenSource? stop = timing?.ReadAhead == true ? new() : null;
        var read = stop == null
            ? Task.CompletedTask
            : Task.Run(() => new CaptureRetention(root).WarmOldestFrame(stop.Token));
        try
        {
            Cv2.ImEncode(".png", pixels, out var png);
            return png;
        }
        finally
        {
            timing?.Finished("encode");
            if (stop != null)
            {
                stop.Cancel();
                read.GetAwaiter().GetResult();
                timing?.Finished("readAheadWait");
            }
        }
    }

    internal static bool Applies(string root, string path) =>
        string.Equals(Path.GetFileName(Path.TrimEndingDirectorySeparator(root)), "ActOnePilot", StringComparison.OrdinalIgnoreCase) &&
        Path.GetRelativePath(root, path).Replace('\\', '/').StartsWith("observations/", StringComparison.OrdinalIgnoreCase);

    internal void Write(string root, string path, byte[] png, Func<long>? availableBytes = null, CaptureWriteTiming? timing = null)
    {
        root = Path.GetFullPath(root);
        path = Path.GetFullPath(path);
        var relative = Path.GetRelativePath(root, path).Replace('\\', '/');
        if (!Regex.IsMatch(relative, @"^observations/[A-Za-z0-9_-]+/frame-[0-9]+\.png$"))
            throw new IOException("Invalid immutable capture path.");
        lock (Gate)
        {
            timing?.Finished("lock");
            var retention = new CaptureRetention(root);
            retention.Sweep(DateTime.UtcNow, png.LongLength, 1, timing);
            timing?.Finished("rotation");
            var parent = Path.GetDirectoryName(path)!;
            CaptureStorageBudget.AssertOrdinaryPath(parent);
            CaptureStorageBudget.Check(Path.Combine(root, "observations"), png.LongLength, availableBytes);
            if (File.Exists(path)) throw new IOException("Capture evidence already exists; overwriting is forbidden.");
            timing?.Finished("quota");
            var hash = Convert.ToHexString(SHA256.HashData(png));
            // Each frame retains its original path, metadata and exact PNG bytes.
            // Even identical captures need independent file identities: strict evidence
            // readers reject hard links. Logical storage quotas remain unchanged.
            timing?.Finished("hash");
            using (var stream = new FileStream(path, FileMode.CreateNew, FileAccess.Write, FileShare.Read))
            {
                stream.Write(png);
            }
            timing?.Finished("write");
            retention.Register(path, png.LongLength, hash);
            timing?.Finished("register");
        }
    }
}

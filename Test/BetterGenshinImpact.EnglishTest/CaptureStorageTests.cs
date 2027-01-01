using BetterGenshinImpact.Core.Script.Dependence;
using Xunit;
using BetterGenshinImpact.Core.Script;
using Microsoft.ClearScript.V8;
using OpenCvSharp;
using Newtonsoft.Json.Linq;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using Microsoft.Win32.SafeHandles;

namespace BetterGenshinImpact.EnglishTest;

public sealed class CaptureStorageTests : IDisposable
{
    private readonly string _root = Path.Combine(Path.GetTempPath(), "BetterGI-retention-" + Guid.NewGuid().ToString("N"), "ActOnePilot");
    public CaptureStorageTests() => Directory.CreateDirectory(Path.Combine(_root, "observations", "session"));
    private string Frame(int number) => Path.Combine(_root, "observations", "session", $"frame-{number:0000}.png");
    private static long Plenty() => 8L * 1024 * 1024 * 1024;

    /// <summary>Windows FILE_STANDARD_INFO layout for exact file-only link-count checks.</summary>
    [StructLayout(LayoutKind.Sequential)]
    private struct FileStandardInformation
    {
        /// <summary>Allocated storage, retained to match the native metadata layout.</summary>
        public long AllocationSize;
        /// <summary>Logical file length, retained to match the native metadata layout.</summary>
        public long EndOfFile;
        /// <summary>Number of directory entries referring to this file identity.</summary>
        public uint NumberOfLinks;
        /// <summary>Whether deletion is pending for the open file.</summary>
        [MarshalAs(UnmanagedType.U1)] public bool DeletePending;
        /// <summary>Whether the open handle refers to a directory.</summary>
        [MarshalAs(UnmanagedType.U1)] public bool Directory;
    }

    /// <summary>Read metadata from an existing fixture handle without opening any application.</summary>
    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool GetFileInformationByHandleEx(SafeFileHandle handle, int informationClass,
        out FileStandardInformation information, uint bufferSize);

    /// <summary>Use the real Windows metadata to detect shared capture-file identities.</summary>
    private static uint LinkCount(string path)
    {
        using var handle = File.OpenHandle(path, FileMode.Open, FileAccess.Read, FileShare.Read);
        // FileStandardInfo is information class 1; no runtime, capture or input is involved.
        Assert.True(GetFileInformationByHandleEx(handle, 1, out var information,
            (uint)Marshal.SizeOf<FileStandardInformation>()), $"File metadata failed: {Marshal.GetLastWin32Error()}");
        return information.NumberOfLinks;
    }

    [Fact]
    public void LowDiskRefusesWriteAndPreservesExistingEvidence()
    {
        File.WriteAllText(Frame(1), "original");
        Assert.Throws<IOException>(() => new CaptureImageWriter().Write(_root, Frame(2), [1, 2, 3],
            () => CaptureStorageBudget.MinimumFreeBytes));
        Assert.Equal("original", File.ReadAllText(Frame(1)));
        Assert.False(File.Exists(Frame(2)));
    }

    [Fact]
    public void UnchangedImagesRetainEveryFramePathAndTransitionsRemainDistinct()
    {
        var writer = new CaptureImageWriter();
        writer.Write(_root, Frame(1), [1, 2, 3], Plenty);
        writer.Write(_root, Frame(2), [1, 2, 3], Plenty);
        writer.Write(_root, Frame(3), [4, 5, 6], Plenty);
        Assert.Equal(File.ReadAllBytes(Frame(1)), File.ReadAllBytes(Frame(2)));
        Assert.Equal(new byte[] { 4, 5, 6 }, File.ReadAllBytes(Frame(3)));
        // Identical PNG payloads must still pass the strict single-link evidence readers.
        Assert.Equal(1u, LinkCount(Frame(1)));
        Assert.Equal(1u, LinkCount(Frame(2)));
        Assert.Equal(1u, LinkCount(Frame(3)));
        Assert.Throws<IOException>(() => writer.Write(_root, Frame(1), [9], Plenty));
        Assert.Equal(new byte[] { 1, 2, 3 }, File.ReadAllBytes(Frame(1)));
    }

    [Fact]
    public void QuotaSurvivesWriterRestartAndDoesNotDeleteAnyFile()
    {
        for (var i = 1; i <= CaptureStorageBudget.MaxFiles; i++) File.WriteAllText(Frame(i), "x");
        Assert.Throws<IOException>(() => new CaptureImageWriter().Write(_root, Frame(5000), [1], Plenty));
        Assert.Equal(CaptureStorageBudget.MaxFiles, Directory.GetFiles(Path.GetDirectoryName(Frame(1))!).Length);
    }

    [Fact]
    public void ByteQuotaAndOversizedFrameAreRejectedWithoutWriting()
    {
        Assert.Throws<IOException>(() => CaptureStorageBudget.CheckUsage(CaptureStorageBudget.MaxBytes, 1, 1, Plenty()));
        Assert.Throws<IOException>(() => CaptureStorageBudget.Check(_root, CaptureStorageBudget.FrameReserveBytes + 1, Plenty));
        Assert.False(File.Exists(Frame(2)));
    }

    [Theory]
    [InlineData("../outside.png")]
    [InlineData("User/config.json")]
    [InlineData("observations/../frame-1.png")]
    public void UnsafeDestinationsAreRejected(string relative)
    {
        Assert.Throws<IOException>(() => new CaptureImageWriter().Write(_root, Path.Combine(_root, relative), [1], Plenty));
        Assert.Empty(Directory.GetFiles(_root, "*.png", SearchOption.AllDirectories));
    }

    /// <summary>An edit after the last full read buffer still protects the image from rotation.</summary>
    [Fact]
    public void RotationVerifiesTheTailOfLargeImages()
    {
        var retention = new CaptureRetention(_root);
        var bytes = new byte[2 * 1024 * 1024 + 1];
        for (var i = 1; i <= 4; i++)
        {
            bytes[0] = (byte)i;
            File.WriteAllBytes(Frame(i), bytes);
            retention.Register(Frame(i), bytes.Length, Convert.ToHexString(SHA256.HashData(bytes)));
        }

        using (var edit = File.OpenWrite(Frame(1)))
        {
            edit.Seek(-1, SeekOrigin.End);
            edit.WriteByte(42);
        }

        retention.Sweep(DateTime.UtcNow.AddDays(2));
        Assert.Equal((byte)42, File.ReadAllBytes(Frame(1))[^1]);
        Assert.False(File.Exists(Frame(2)));
        Assert.True(File.Exists(Frame(3)));
        Assert.True(File.Exists(Frame(4)));
    }

    [Fact]
    public void RotationPreservesPinsLockedChangedAndHistoricalFiles()
    {
        var retention = new CaptureRetention(_root);
        for (var i = 1; i <= 300; i++)
        {
            var bytes = System.Text.Encoding.UTF8.GetBytes("image-" + i);
            File.WriteAllBytes(Frame(i), bytes);
            retention.Register(Frame(i), bytes.Length, Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(bytes)));
            var metadata = Path.ChangeExtension(Frame(i), ".json");
            File.WriteAllText(metadata, "{}");
            retention.RegisterMetadata(metadata, Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(System.Text.Encoding.UTF8.GetBytes("{}"))));
        }
        retention.Pin("session", 1);
        File.WriteAllText(Frame(4), "changed externally");
        File.WriteAllText(Frame(9999), "historical unregistered evidence");
        using (var locked = new FileStream(Frame(3), FileMode.Open, FileAccess.Read, FileShare.None))
        {
            // Encoding can read a candidate but must never modify the ledger or retire it.
            var ledger = Path.Combine(_root, "capture-retention.tsv");
            var before = File.ReadAllBytes(ledger);
            using var source = new Mat(2, 2, MatType.CV_8UC1, new Scalar(17));
            Assert.Equal(CaptureImageWriter.Encode(_root, source, null),
                CaptureImageWriter.Encode(_root, source, new CaptureWriteTiming { ReadAhead = true }));
            retention.WarmOldestFrame(CancellationToken.None);
            using (new FileStream(Frame(2), FileMode.Open, FileAccess.Read, FileShare.None))
            {
                // Even an exclusive lock on the oldest candidate must not prevent encoding.
                retention.WarmOldestFrame(CancellationToken.None);
            }
            Assert.Equal("image-2", File.ReadAllText(Frame(2)));
            Assert.Equal(before, File.ReadAllBytes(ledger));

            // The same registered hashes still control the actual eviction.
            var timing = new CaptureWriteTiming();
            retention.Sweep(DateTime.UtcNow, timing: timing);
            Assert.True(timing.RetirementAttempts > 0);
            var ms = JObject.Parse(timing.Report(true))["retention"]!["ms"]!;
            foreach (var phase in new[] { "path", "open", "verify", "mark", "close" })
                Assert.True((double?)ms[phase] >= 0, phase);
            Assert.True(File.Exists(Frame(1)));
            Assert.True(File.Exists(Frame(3)));
            Assert.True(File.Exists(Frame(4)));
            Assert.True(File.Exists(Frame(9999)));
            Assert.False(File.Exists(Frame(2)));
            Assert.False(File.Exists(Path.ChangeExtension(Frame(2), ".json")));
            Assert.True(File.Exists(Frame(300)));
        }
        retention.Sweep(DateTime.UtcNow.AddDays(2));
        Assert.False(File.Exists(Frame(3)));
        Assert.True(File.Exists(Frame(299)));
        Assert.True(File.Exists(Frame(300)));
        Assert.True(File.Exists(Frame(1)));
        Assert.True(File.Exists(Frame(4)));
        Assert.True(File.Exists(Frame(9999)));
    }

    [Fact]
    public void ChangedOldMetadataDoesNotBlockAdmissionWhenOtherOwnedFramesCanExpire()
    {
        var retention = new CaptureRetention(_root);
        for (var i = 1; i <= 288; i++)
        {
            var bytes = System.Text.Encoding.UTF8.GetBytes("image-" + i);
            File.WriteAllBytes(Frame(i), bytes);
            retention.Register(Frame(i), bytes.Length, Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(bytes)));
            var metadata = Path.ChangeExtension(Frame(i), ".json");
            File.WriteAllText(metadata, "{}");
            retention.RegisterMetadata(metadata, Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(System.Text.Encoding.UTF8.GetBytes("{}"))));
            if (i > 256) retention.Pin("session", i);
        }
        File.WriteAllText(Path.ChangeExtension(Frame(1), ".json"), "altered evidence to preserve");

        new CaptureImageWriter().Write(_root, Frame(289), [1, 2, 3], Plenty);

        Assert.True(File.Exists(Frame(1)));
        Assert.Equal("altered evidence to preserve", File.ReadAllText(Path.ChangeExtension(Frame(1), ".json")));
        Assert.False(File.Exists(Frame(2)));
        Assert.False(File.Exists(Path.ChangeExtension(Frame(2), ".json")));
        Assert.True(File.Exists(Frame(255)));
        Assert.True(File.Exists(Frame(256)));
        Assert.True(File.Exists(Frame(257)));
        Assert.True(File.Exists(Frame(289)));
        Assert.Equal(288, Directory.GetFiles(Path.Combine(_root, "observations"), "*.png", SearchOption.AllDirectories).Length);
    }

    [Theory]
    [InlineData(1, 32)]
    [InlineData(16 * 1024 * 1024, 4)]
    public void ContinuousEvidencePinsStayBoundedAndOldEvidenceExpires(long recordedBytes, int expectedPins)
    {
        var retention = new CaptureRetention(_root);
        for (var i = 1; i <= 400; i++)
        {
            var bytes = System.Text.Encoding.UTF8.GetBytes("evidence-" + i);
            File.WriteAllBytes(Frame(i), bytes);
            retention.Register(Frame(i), recordedBytes, Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(bytes)));
            retention.Pin("session", i);
        }
        var pinned = File.ReadAllLines(Path.Combine(_root, "capture-retention.tsv"))
            .Select(line => line.Split('\t')).Where(fields => fields[4] == "1").ToArray();
        Assert.Equal(expectedPins, pinned.Length);
        Assert.True(pinned.Sum(fields => long.Parse(fields[1])) <= CaptureRetention.PinnedBytes);
        new CaptureRetention(_root).Sweep(DateTime.UtcNow.AddDays(2));
        Assert.False(File.Exists(Frame(1)));
        Assert.True(File.Exists(Frame(400)));
        Assert.Equal(expectedPins + 2, Directory.GetFiles(Path.GetDirectoryName(Frame(1))!, "*.png").Length);
    }

    [Fact]
    public void CaptureAdmissionNeverExceedsTheFrameCapBetweenSweeps()
    {
        var writer = new CaptureImageWriter();
        var retention = new CaptureRetention(_root);
        for (var frame = 1; frame <= 320; frame++)
        {
            writer.Write(_root, Frame(frame), BitConverter.GetBytes(frame), Plenty);
            if (frame <= CaptureRetention.PinnedFrames) retention.Pin("session", frame);
            Assert.True(Directory.GetFiles(Path.GetDirectoryName(Frame(1))!, "*.png").Length <= CaptureRetention.LatestFrames + CaptureRetention.PinnedFrames);
        }
        Assert.True(File.Exists(Frame(1)));
        Assert.False(File.Exists(Frame(33)));
        Assert.True(File.Exists(Frame(320)));
    }

    /// <summary>Timings in a receipt describe the same immutable, completed PNG.</summary>
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ScriptCanReadScreenshotTimings(bool compare)
    {
        using var source = new Mat(2, 2, MatType.CV_8UC1, new Scalar(27));
        await ScriptExecution.ExecuteAsync(_ =>
        {
            var js = new V8ScriptEngine(V8ScriptEngineFlags.UseCaseInsensitiveMemberBinding
                | V8ScriptEngineFlags.EnableTaskPromiseConversion);
            js.AddHostObject("file", new LimitedFile(_root));
            js.AddHostObject("image", source);
            js.Script.compare = compare;
            return js;
        }, js => js.Evaluate("""
            (async () => {
                const path = 'observations/session/frame-0001.png';
                const write = compare ? file.compareImageWritesAsync(path, image) : file.writeImageWithTimingAsync(path, image);
                image.dispose();
                const {saved, elapsedMs, retention} = JSON.parse(await write);
                if (retention.attempts !== 0 || !Number.isFinite(retention.ms.count)) throw Error('Missing empty sweep');
                if (!compare && retention.readAhead) throw Error('Comparison enabled without opt-in');
                if (retention.readAhead !== Number.isFinite(elapsedMs.readAheadWait)) throw Error('Missing join timing');
                if (saved !== true) throw Error('PNG was refused');
                for (const step of ['dispatch','preflight','encode','lock','rotation','quota','hash','write','register','completion']) {
                    if (!(Number.isFinite(elapsedMs[step]) && elapsedMs[step] >= 0)) throw Error(step);
                }
            })()
            """), CancellationToken.None).WaitAsync(TimeSpan.FromSeconds(15));
        using var written = Cv2.ImRead(Frame(1), ImreadModes.Grayscale);
        Assert.Equal((byte)27, written.At<byte>(0, 0));
    }

    [Fact]
    public void UnregisteredEvidenceCannotExpandTheImageByteCap()
    {
        var archive = Directory.CreateDirectory(Path.Combine(_root, "observations", "archived", "session"));
        var unknown = Path.Combine(archive.FullName, "frame-9999.PNG");
        using (var image = File.Create(unknown)) image.SetLength(CaptureRetention.RecentBytes + CaptureRetention.PinnedBytes);
        File.SetAttributes(unknown, FileAttributes.Hidden);
        using var reader = new FileStream(unknown, FileMode.Open, FileAccess.Read, FileShare.None);
        Assert.Throws<IOException>(() => new CaptureImageWriter().Write(_root, Frame(1), [1], Plenty));
        Assert.True(File.Exists(unknown));
        Assert.False(File.Exists(Frame(1)));
    }

    [Fact]
    public async Task LedgerReplacementToleratesTransientDeleteSharingLock()
    {
        var destination = Path.Combine(_root, "ledger");
        var temporary = destination + ".tmp";
        File.WriteAllText(destination, "old");
        File.WriteAllText(temporary, "new");
        var reader = new FileStream(destination, FileMode.Open, FileAccess.Read, FileShare.ReadWrite);
        var release = Task.Run(() => { Thread.Sleep(100); reader.Dispose(); });
        try { CaptureReportWriter.PublishPending(temporary, destination); }
        finally { await release; }
        Assert.Equal("new", File.ReadAllText(destination));
        Assert.False(File.Exists(temporary));
    }

    [Fact]
    public void LedgerReplacementDoesNotOverridePersistentDenial()
    {
        var destination = Path.Combine(_root, "ledger");
        var temporary = destination + ".tmp";
        File.WriteAllText(destination, "old");
        File.WriteAllText(temporary, "new");
        using var reader = new FileStream(destination, FileMode.Open, FileAccess.Read, FileShare.ReadWrite);
        var error = Record.Exception(() => CaptureReportWriter.PublishPending(temporary, destination));
        Assert.True(error is IOException or UnauthorizedAccessException);
        Assert.Equal("old", File.ReadAllText(destination));
        Assert.True(File.Exists(temporary));
    }

    [Fact]
    public async Task VolatileFileRenamesDoNotRejectIndependentReportWrites()
    {
        var reports = Directory.CreateDirectory(Path.Combine(_root, "reports")).FullName;
        for (int i = 0; i < 12; i++) File.WriteAllText(Path.Combine(reports, $"previous-{i}.json"), "{}");
        var pending = Path.Combine(reports, "suggestion.pending");
        var latest = Path.Combine(reports, "latest.json");
        using var stop = new CancellationTokenSource();
        using var started = new ManualResetEventSlim();
        var writer = Task.Run(() =>
        {
            while (!stop.IsCancellationRequested)
            {
                File.WriteAllText(pending, "{}");
                started.Set();
                Thread.SpinWait(1800);
                try { File.Move(pending, latest, true); }
                catch (IOException ex) when ((ex.HResult & 0xffff) is 5 or 32 or 33) { }
                catch (UnauthorizedAccessException ex) when ((ex.HResult & 0xffff) == 5) { }
            }
        });
        try
        {
            Assert.True(started.Wait(TimeSpan.FromSeconds(3)));
            for (int i = 0; i < 100; i++)
                CaptureStorageBudget.Check(reports, 15119, Plenty, maxBytes: 64L * 1024 * 1024);
        }
        finally { stop.Cancel(); await writer; }
        Assert.Throws<IOException>(() => CaptureStorageBudget.Check(reports, 1, Plenty, maxBytes: 16));
    }

    [Fact]
    public async Task ReportReplacementKeepsTheOldSnapshotUntilTheExactNewBytesCanBePublished()
    {
        var reports = Directory.CreateDirectory(Path.Combine(_root, "reports")).FullName;
        var path = Path.Combine(reports, "session.json");
        File.WriteAllText(path, "previous");
        using var reader = File.Open(path, FileMode.Open, FileAccess.Read, FileShare.Read);
        var release = Task.Run(() => { Thread.Sleep(100); reader.Dispose(); });
        const string report = "{ \"checked\": true }\n";
        CaptureReportWriter.Replace(path, report);
        await release;
        Assert.Equal(System.Text.Encoding.UTF8.GetBytes(report), File.ReadAllBytes(path));
        using var persistent = File.Open(path, FileMode.Open, FileAccess.Read, FileShare.Read);
        var failure = Record.Exception(() => CaptureReportWriter.Replace(path, "must not replace"));
        Assert.True(failure is IOException or UnauthorizedAccessException);
        Assert.Equal(report, File.ReadAllText(path));
        Assert.Empty(Directory.EnumerateFiles(reports, ".bgi-report-*.tmp"));
    }

    public void Dispose() => Directory.Delete(Path.GetDirectoryName(_root)!, true);
}

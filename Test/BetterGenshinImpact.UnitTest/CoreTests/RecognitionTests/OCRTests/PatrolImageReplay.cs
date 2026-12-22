using System.Diagnostics;
using System.IO;
using System.Security.Cryptography;
using System.Text.Json;
using BetterGenshinImpact.Core.Config;
using BetterGenshinImpact.Core.Recognition.OCR;
using BetterGenshinImpact.Core.Recognition.OCR.Paddle;
using BetterGenshinImpact.Core.Recognition.ONNX;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.ML.OnnxRuntime;
using OpenCvSharp;

namespace BetterGenshinImpact.UnitTest.CoreTests.RecognitionTests.OCRTests;

/// <summary>Replay saved patrol images against BetterGI's V6 detector and recognizer without launching the game.</summary>
public sealed class PatrolImageReplay
{
    /// <summary>Record the current-equivalent CPU reader or an explicitly selected acceleration candidate.</summary>
    [SavedPatrolImages]
    public void ReadFramesAndControlCrop()
    {
        var input = Path.GetFullPath(Setting("BETTERGI_PATROL_IMAGES"));
        var frames = Directory.GetFiles(input, "*.png").Order(StringComparer.Ordinal).ToArray();
        Assert.NotEmpty(frames);
        var region = ParseCrop(Environment.GetEnvironmentVariable("BETTERGI_PATROL_CROP"));
        var engine = Environment.GetEnvironmentVariable("BETTERGI_REPLAY_ENGINE") ?? "cpu";
        var runtime = engine switch
        {
            "cpu" => Cpu(2),
            "cpu4" => Cpu(4),
            "directml" => DirectMl(),
            _ => throw new ArgumentException("Choose cpu, cpu4 or directml for BETTERGI_REPLAY_ENGINE.")
        };
        var timer = Stopwatch.StartNew();
        var factory = new BgiOnnxSessionFactory(NullLogger<BgiOnnxFactory>.Instance, runtime);
        using var reader = new PaddleOcrService(factory, PaddleOcrService.PaddleOcrModelType.V6);
        using (var warmup = Cv2.ImRead(frames[0], ImreadModes.Unchanged))
            _ = reader.OcrResult(warmup);
        var warmupMs = timer.Elapsed.TotalMilliseconds;

        // Each profile sees the same immutable images, in the same order, over three passes.
        var samples = new List<object>();
        for (var pass = 1; pass <= 3; pass++)
        foreach (var path in frames)
        {
            var bytes = File.ReadAllBytes(path);
            using var image = Cv2.ImDecode(bytes, ImreadModes.Unchanged);
            Assert.Equal(new Size(1920, 1080), image.Size());
            using var crop = image[region];
            using var control = crop.Resize(new Size(region.Width * 3, region.Height * 3));
            samples.Add(new { pass, name = Path.GetFileName(path), sha256 = Convert.ToHexStringLower(SHA256.HashData(bytes)),
                screen = Measure(reader, image), crop = Measure(reader, control) });
        }
        // OCR rows can contain account details. Save them only in the local fixture directory.
        using var output = File.Open(Path.Combine(input, $"{engine}.json"), FileMode.CreateNew, FileAccess.Write);
        JsonSerializer.Serialize(output, new { engine, device = runtime.Device.Name, warmupMs,
            rectangle = new { region.X, region.Y, region.Width, region.Height }, samples });
    }

    /// <summary>Accept a rectangle wholly inside a 1080p frame. An unset option replays the account check.</summary>
    internal static Rect ParseCrop(string? setting)
    {
        if (setting is null)
            return new Rect(1734, 1040, 150, 40);

        if (setting.Split(',') is not [var left, var top, var width, var height] ||
            !int.TryParse(left, out var x) || !int.TryParse(top, out var y) ||
            !int.TryParse(width, out var w) || !int.TryParse(height, out var h) ||
            x < 0 || y < 0 || w <= 0 || h <= 0 || x > 1920 - w || y > 1080 - h)
            throw new ArgumentException("BETTERGI_PATROL_CROP must be x,y,width,height within 1920 × 1080.");

        return new Rect(x, y, w, h);
    }

    /// <summary>Fail before loading a model if the replay would measure the wrong region.</summary>
    [Theory]
    [InlineData("")]
    [InlineData("1,0,1920,1080")]
    [InlineData("0,1080,1,1")]
    [InlineData("2147483647,0,1,1")]
    [InlineData("-1,0,10,10")]
    [InlineData("0,0,0,10")]
    public void RejectsInvalidCrop(string value) => Assert.Throws<ArgumentException>(() => ParseCrop(value));

    /// <summary>Read a required local replay setting without falling back to the live app.</summary>
    private static string Setting(string name) => Environment.GetEnvironmentVariable(name)
        ?? throw new ArgumentException($"Set {name} to run this profile.");

    /// <summary>Reproduce the CPU threading policy while varying the number of intra-op threads.</summary>
    private static ResolvedInferenceRuntime Cpu(int threads) => ResolvedInferenceRuntime.Cpu() with
    {
        PaddleOcrCpu = new PaddleOcrCpuOptions { Mode = PaddleOcrCpuMode.Custom, DetectionThreads = threads,
            RecognitionThreads = threads, InterOpThreads = 1, ParallelExecution = false, AllowSpinning = true }
    };

    /// <summary>Require the requested adapter and the DirectML provider to be present.</summary>
    private static ResolvedInferenceRuntime DirectMl()
    {
        Assert.Contains("DmlExecutionProvider", OrtEnv.Instance().GetAvailableProviders());
        var name = Setting("BETTERGI_REPLAY_ADAPTER");
        var adapter = new InferenceDeviceDiscovery().GetDevices(InferenceDeviceType.DirectML, AppContext.BaseDirectory)
            .Single(device => device.Name == name);
        return Cpu(2) with { Engine = InferenceDeviceType.DirectML, CpuOcr = false, Device = adapter };
    }

    /// <summary>Measure detection and recognition only. Decoding and formatting are outside the timed section.</summary>
    private static object Measure(IOcrService reader, Mat image)
    {
        var start = Stopwatch.GetTimestamp();
        var result = reader.OcrResult(image);
        var ms = Stopwatch.GetElapsedTime(start).TotalMilliseconds;
        var rows = result.Regions.Select(region =>
        {
            var box = region.Rect.BoundingRect();
            return new { text = region.Text, score = region.Score, x = box.X, y = box.Y, width = box.Width, height = box.Height };
        }).ToArray();
        return new { ms, rows };
    }
}

/// <summary>Keep hardware benchmarks out of unattended test discovery unless local fixtures are explicitly supplied.</summary>
public sealed class SavedPatrolImagesAttribute : FactAttribute
{
    /// <summary>Display a skip instead of reporting a measurement when no replay was requested.</summary>
    public SavedPatrolImagesAttribute()
    {
        if (string.IsNullOrWhiteSpace(Environment.GetEnvironmentVariable("BETTERGI_PATROL_IMAGES")))
            Skip = "Set BETTERGI_PATROL_IMAGES to a directory of saved 1080p PNGs.";
    }
}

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
        var scale = ParseCropScale(Environment.GetEnvironmentVariable("BETTERGI_PATROL_CROP_SCALE"));
        var engine = Environment.GetEnvironmentVariable("BETTERGI_REPLAY_ENGINE") ?? "cpu";
        var runtime = SelectRuntime(engine);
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
            using var control = scale == 1 ? crop.Clone() : crop.Resize(new Size(region.Width * scale, region.Height * scale));
            samples.Add(new { pass, name = Path.GetFileName(path), sha256 = Convert.ToHexStringLower(SHA256.HashData(bytes)),
                screen = Measure(reader, image), crop = Measure(reader, control) });
        }
        // OCR rows can contain account details. Save them only in the local fixture directory.
        using var output = File.Open(Path.Combine(input, $"{engine}.json"), FileMode.CreateNew, FileAccess.Write);
        using var process = Process.GetCurrentProcess();
        var privateBytes = process.PrivateMemorySize64;
        JsonSerializer.Serialize(output, new { engine, device = runtime.Device.Name, warmupMs, privateBytes, peakResidentBytes = process.PeakWorkingSet64,
            scale, rectangle = new { region.X, region.Y, region.Width, region.Height }, samples });
    }

    /// <summary>Match the 1:1 quest tracker crop or the enlarged inventory and account crops.</summary>
    internal static int ParseCropScale(string? setting) => setting switch
    {
        "1" => 1,
        "3" or null => 3,
        _ => throw new ArgumentException("BETTERGI_PATROL_CROP_SCALE must be 1 or 3.")
    };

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

    /// <summary>Time the V6 detector, perspective crop and recognizer separately on saved game frames.</summary>
    [SavedPatrolImages("BETTERGI_PROFILE_IMAGES")]
    public void MeasureStageLatency()
    {
        var input = Path.GetFullPath(Setting("BETTERGI_PROFILE_IMAGES"));
        var engine = Environment.GetEnvironmentVariable("BETTERGI_REPLAY_ENGINE") ?? "cpu";
        var factory = new BgiOnnxSessionFactory(NullLogger<BgiOnnxFactory>.Instance, SelectRuntime(engine));
        var models = PaddleOcrService.PaddleOcrModelType.V6.Build(factory);
        using var detector = models.Item1;
        using var recognizer = models.Item2;
        var frames = Directory.GetFiles(input, "*.png").Order(StringComparer.Ordinal).ToArray();
        Assert.NotEmpty(frames);
        var samples = new List<object>();
        foreach (var path in frames.Prepend(frames[0]))
        {
            using var image = Cv2.ImRead(path, ImreadModes.Color);
            var start = Stopwatch.GetTimestamp();
            var boxes = detector.RunBoxes(image);
            var found = Stopwatch.GetTimestamp();
            var crops = new List<Mat>(boxes.Length);
            try
            {
                foreach (var box in boxes)
                {
                    crops.Add(PaddleOcrService.GetRotateCropImage(image, box.Points));
                }

                var images = crops.ToArray();
                var cropped = Stopwatch.GetTimestamp();
                recognizer.Run(images);
                var end = Stopwatch.GetTimestamp();
                samples.Add(new
                {
                    image = Path.GetFileName(path), words = crops.Count,
                    detectionMs = Stopwatch.GetElapsedTime(start, found).TotalMilliseconds,
                    cropMs = Stopwatch.GetElapsedTime(found, cropped).TotalMilliseconds,
                    recognitionMs = Stopwatch.GetElapsedTime(cropped, end).TotalMilliseconds
                });
            }
            finally
            {
                foreach (var crop in crops) crop.Dispose();
            }
        }

        using var output = File.Open(Path.Combine(input, $"{engine}-stages.json"), FileMode.CreateNew);
        JsonSerializer.Serialize(output, new { engine, warmup = samples[0], samples = samples.Skip(1) });
    }

    /// <summary>Select the same engine and CPU limits for both measurements.</summary>
    private static ResolvedInferenceRuntime SelectRuntime(string engine) => engine switch
    {
        "cpu" => Cpu(2),
        "cpu4" => Cpu(4),
        "directml" => Gpu(InferenceDeviceType.DirectML, "DmlExecutionProvider"),
        "cuda" => Gpu(InferenceDeviceType.CUDA, "CUDAExecutionProvider"),
        "cuda-det" => Gpu(InferenceDeviceType.CUDA, "CUDAExecutionProvider", recognizeOnCpu: true),
        "patrol" => Patrol(false),
        "patrol-parallel" => Patrol(true),
        _ => throw new ArgumentException("Choose cpu, cpu4, directml, cuda cuda-det, patrol or patrol-parallel for BETTERGI_REPLAY_ENGINE.")
    };

    /// <summary>The game's CUDA detector with both variants of the same CPU recognition preset.</summary>
    private static ResolvedInferenceRuntime Patrol(bool parallel)
        => Gpu(InferenceDeviceType.CUDA, "CUDAExecutionProvider") with
        {
            PaddleOcrCpu = new() { UseCpuForRecognition = true, ReadWordsInParallel = parallel }
        };

    /// <summary>Decide at the actual detector resolution, after resizing and padding a crop.</summary>
    [Theory]
    [InlineData(640, 96, true)]
    [InlineData(448, 128, true)]
    [InlineData(128, 512, true)]
    [InlineData(160, 512, false)]
    [InlineData(960, 544, false)]
    public void KeepsOnlySmallCropsOnCpu(int width, int height, bool expected)
        => Assert.Equal(expected, Det.SmallHudCrop(new Size(width, height)));

    /// <summary>Fail before loading a model if the replay would measure the wrong region.</summary>
    [Theory]
    [InlineData("")]
    [InlineData("1,0,1920,1080")]
    [InlineData("0,1080,1,1")]
    [InlineData("2147483647,0,1,1")]
    [InlineData("-1,0,10,10")]
    [InlineData("0,0,0,10")]
    public void RejectsInvalidCrop(string value) => Assert.Throws<ArgumentException>(() => ParseCrop(value));

    /// <summary>Replay at one of the scales used by the pilot without changing the default.</summary>
    [Fact]
    public void UsesPilotCropScales()
    {
        Assert.Equal(3, ParseCropScale(null));
        Assert.Equal(3, ParseCropScale("3"));
        Assert.Equal(1, ParseCropScale("1"));
        Assert.Throws<ArgumentException>(() => ParseCropScale("0"));
        Assert.Throws<ArgumentException>(() => ParseCropScale("auto"));
    }

    /// <summary>Read a required local replay setting without falling back to the live app.</summary>
    private static string Setting(string name) => Environment.GetEnvironmentVariable(name)
        ?? throw new ArgumentException($"Set {name} to run this profile.");

    /// <summary>Reproduce the CPU threading policy while varying the number of intra-op threads.</summary>
    private static ResolvedInferenceRuntime Cpu(int threads) => ResolvedInferenceRuntime.Cpu() with
    {
        PaddleOcrCpu = new PaddleOcrCpuOptions { Mode = PaddleOcrCpuMode.Custom, DetectionThreads = threads,
            RecognitionThreads = threads, InterOpThreads = 1, ParallelExecution = false, AllowSpinning = true }
    };

    /// <summary>Require the requested adapter and its provider to be present.</summary>
    private static ResolvedInferenceRuntime Gpu(InferenceDeviceType engine, string provider, bool recognizeOnCpu = false)
    {
        Assert.Contains(provider, OrtEnv.Instance().GetAvailableProviders());
        var name = Setting("BETTERGI_REPLAY_ADAPTER");
        var adapter = new InferenceDeviceDiscovery().GetDevices(engine, AppContext.BaseDirectory)
            .Single(device => device.Name == name);
        var cpu = Cpu(2);
        return cpu with
        {
            Engine = engine, CpuOcr = false, Device = adapter,
            PaddleOcrCpu = cpu.PaddleOcrCpu with { UseCpuForRecognition = recognizeOnCpu }
        };
    }

    /// <summary>Measure detection and recognition only. Decoding and formatting are outside the timed section.</summary>
    private static object Measure(IOcrService reader, Mat image)
    {
        var before = GC.GetAllocatedBytesForCurrentThread();
        var start = Stopwatch.GetTimestamp();
        var result = reader.OcrResult(image);
        var ms = Stopwatch.GetElapsedTime(start).TotalMilliseconds;
        // Count only allocations on the calling thread. This excludes native ONNX model memory.
        var callingThreadBytes = GC.GetAllocatedBytesForCurrentThread() - before;
        var rows = result.Regions.Select(region =>
        {
            var box = region.Rect.BoundingRect();
            return new { text = region.Text, score = region.Score, x = box.X, y = box.Y, width = box.Width, height = box.Height };
        }).ToArray();
        return new { ms, callingThreadBytes, rows };
    }
}

/// <summary>Keep hardware benchmarks out of unattended test discovery unless local fixtures are explicitly supplied.</summary>
public sealed class SavedPatrolImagesAttribute : FactAttribute
{
    /// <summary>Display a skip instead of reporting a measurement when no replay was requested.</summary>
    public SavedPatrolImagesAttribute(string variable = "BETTERGI_PATROL_IMAGES")
    {
        if (string.IsNullOrWhiteSpace(Environment.GetEnvironmentVariable(variable)))
            Skip = $"Set {variable} to a directory of saved 1080p PNGs.";
    }
}

using BetterGenshinImpact.Core.Script.Dependence;
using BetterGenshinImpact.GameTask.Model.Area;
using Microsoft.ClearScript;
using Microsoft.ClearScript.V8;
using OpenCvSharp;
using System;
using System.IO;
using Xunit;

namespace BetterGenshinImpact.EnglishTest;

/// <summary>Checks the stationary minimap retry with the same V8, file and image types as the walking script.</summary>
public sealed class SkillLabelTests : IDisposable
{
    /// <summary>Shipped patrol script and its two cropped skill labels.</summary>
    private static string ScriptRoot =>
        Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "User", "JsScript", "ActOnePilot"));

    /// <summary>The script can read its own samples and the current game image.</summary>
    private readonly V8ScriptEngine _engine = new(V8ScriptEngineFlags.UseCaseInsensitiveMemberBinding
        | V8ScriptEngineFlags.EnableTaskPromiseConversion);

    /// <summary>Bind OpenCV and the sandboxed file reader as BetterGI does.</summary>
    public SkillLabelTests()
    {
        _engine.AddHostObject("OpenCvSharp", new HostTypeCollection(typeof(Mat).Assembly));
        _engine.AddHostObject("file", new LimitedFile(ScriptRoot));
        _engine.Execute(File.ReadAllText(Path.Combine(ScriptRoot, "bgi.js")));
    }

    /// <summary>Release the script engine between cases.</summary>
    public void Dispose() => _engine.Dispose();

    /// <summary>Draw a sample on an otherwise unrelated scene.</summary>
    private static void Draw(Mat image, string letter, int x)
    {
        var path = Path.Combine(ScriptRoot, "assets", $"skill-label-{letter}.png");
        using var sample = Cv2.ImRead(path);
        Assert.Equal(new Size(19, 19), sample.Size());
        using var region = new Mat(image, new Rect(x, 1032, 19, 19));
        if (image.Channels() == 4)
            Cv2.CvtColor(sample, region, ColorConversionCodes.BGR2BGRA);
        else
            sample.CopyTo(region);
    }

    /// <summary>Read labels in both capture formats. Require both exact glyphs at their own positions.</summary>
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void RequiresBothOriginalLabels(bool hasAlpha)
    {
        var type = hasAlpha ? MatType.CV_8UC4 : MatType.CV_8UC3;
        using var frame = new ImageRegion(new Mat(1080, 1920, type, new Scalar(45, 135, 105, 230)), 0, 0);
        var pixels = frame.SrcMat;
        _engine.AddHostObject("frame", frame);
        bool Visible() => (bool)_engine.Evaluate("actOneSeesSkillLabels(frame)");

        Draw(pixels, "e", 1690);
        Assert.False(Visible());
        Draw(pixels, "q", 1810);
        Assert.True(Visible());

        // Keep the Q while corrupting just one blue value in the E.
        using (var pixel = new Mat(pixels, new Rect(1697, 1037, 1, 1)))
            Cv2.BitwiseXor(pixel, new Scalar(1, 0, 0, 0), pixel);
        Assert.False(Visible());
        Draw(pixels, "e", 1690);
        Assert.True(Visible()); // A negative result cannot persist into the next capture.

        Draw(pixels, "e", 1810);
        Draw(pixels, "q", 1690);
        Assert.False(Visible());
    }

    /// <summary>Matching letters at the wrong resolution do not qualify a frame.</summary>
    [Fact]
    public void RefusesOtherResolutions()
    {
        using var frame = new ImageRegion(new Mat(1200, 1920, MatType.CV_8UC3, Scalar.White), 0, 0);
        _engine.AddHostObject("frame", frame);
        Draw(frame.SrcMat, "e", 1690);
        Draw(frame.SrcMat, "q", 1810);
        Assert.False((bool)_engine.Evaluate("actOneSeesSkillLabels(frame)"));
    }
}

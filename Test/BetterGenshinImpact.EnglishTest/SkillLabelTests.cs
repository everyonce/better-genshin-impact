using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;
using System.Text.Json;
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

    /// <summary>Swan's title touches both buttons as we walk past him in Mondstadt.</summary>
    [Fact]
    public void ReadTheKeysAndKeepTheWholeAccountLabel()
    {
        using var frame = new ImageRegion(new Mat(1080, 1920, MatType.CV_8UC4, new Scalar(0, 0, 0, 255)), 0, 0);
        _engine.AddHostObject("frame", frame);
        _engine.Execute("""
            var title = {text:'E <KnightQ Favo', x:1682, y:1026};
            var rows = [title, {text:'123456789', x:1728, y:1046, width:136, height:34}];
            var walk = {mission:'navigation', objective:'Explore for Adventure Rank',
                requireMeasuredGround:true, groundHandoff:'world'};
            var map = {map:'Teyvat', x:12, y:34};
            function corner(image, x, y, w, h) {
                if(image!==frame || x!==1680 || y!==1040 || w!==240 || h!==40)
                    throw Error('Wrong account crop');
                return [{text:label, x:6, y:27, width:531, height:66}];
            }
            function read(request=walk, here=map) {
                return readWalkingKeys(frame, rows, here, {current:1,max:1}, request, false, corner);
            }
            var label = 'UID:123456789';
            """);

        Draw(frame.SrcMat, "e", 1690);
        Assert.Null(_engine.Evaluate("read()"));
        Draw(frame.SrcMat, "q", 1810);
        Assert.True((bool)_engine.Evaluate("read().length===2 && read()[1].text===label"));
        // A complete corner read earlier in the same capture should only cost one OCR call.
        Assert.True((bool)_engine.Evaluate(
            "readWalkingKeys(frame, rows, map, {current:1,max:1}, walk, true)===rows"));

        // Surface a disagreement between the two OCR reads even when both keys are visible.
        _engine.Execute("label = 'UID:123456780';");
        Assert.Equal("UID:123456780", (string)_engine.Evaluate("read({mission:'observe'})[2].text"));
        Assert.Null(_engine.Evaluate("read(walk, null)"));
        Assert.Null(_engine.Evaluate("read({mission:'questStep', step:'actTwoFieldCombat'})"));
        _engine.Execute("rows.push({text:'Space', x:1650, y:1020});");
        Assert.Null(_engine.Evaluate("read()"));
    }

    /// <summary>Measure the shipped matcher on the same unmodified frames as PatrolImageReplay.</summary>
    [RecordedSkillLabels]
    public void CostOfReadingBothKeys()
    {
        var folder = Environment.GetEnvironmentVariable("BETTERGI_SKILL_LABEL_IMAGES")!;
        var samples = new List<object>();
        foreach (var path in Directory.GetFiles(folder, "*.png").Order(StringComparer.Ordinal))
        {
            using var frame = new ImageRegion(Cv2.ImRead(path, ImreadModes.Unchanged), 0, 0);
            Assert.False(frame.SrcMat.Empty());
            _engine.AddHostObject("frame", frame);
            for (var pass = 0; pass <= 3; pass++)
            {
                var start = Stopwatch.GetTimestamp();
                var visible = (bool)_engine.Evaluate("actOneSeesSkillLabels(frame)");
                var elapsed = Stopwatch.GetElapsedTime(start).TotalMilliseconds;

                // Exclude image decoding and warmup. Include V8 dispatch and template loads.
                if (pass > 0)
                    samples.Add(new { image = Path.GetFileName(path), pass, visible, ms = elapsed });
            }
        }
        Assert.NotEmpty(samples);
        using var output = new FileStream(Path.Combine(folder, "skill-labels.json"), FileMode.CreateNew);
        JsonSerializer.Serialize(output, samples);
    }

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

/// <summary>Enable this offline benchmark when a recording is supplied.</summary>
public sealed class RecordedSkillLabelsAttribute : FactAttribute
{
    /// <summary>Other test runs don’t need the recorded images.</summary>
    public RecordedSkillLabelsAttribute()
    {
        if (string.IsNullOrWhiteSpace(Environment.GetEnvironmentVariable("BETTERGI_SKILL_LABEL_IMAGES")))
            Skip = "Set BETTERGI_SKILL_LABEL_IMAGES to a folder of gameplay PNGs.";
    }
}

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

/// <summary>Read the HP digits through the same V8 and OpenCV bindings used on the patrol.</summary>
public sealed class WalkingHealthTests : IDisposable
{
    /// <summary>Shipped patrol script and the known full-health row.</summary>
    private static string ScriptRoot =>
        Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "User", "JsScript", "ActOnePilot"));

    /// <summary>The script can read its own samples and the current game image.</summary>
    private readonly V8ScriptEngine _engine = new(V8ScriptEngineFlags.UseCaseInsensitiveMemberBinding
        | V8ScriptEngineFlags.EnableTaskPromiseConversion);

    /// <summary>Bind OpenCV and the sandboxed file reader as BetterGI does.</summary>
    public WalkingHealthTests()
    {
        _engine.AddHostObject("OpenCvSharp", new HostTypeCollection(typeof(Mat).Assembly));
        _engine.AddHostObject("file", new LimitedFile(ScriptRoot));
        _engine.Execute(File.ReadAllText(Path.Combine(ScriptRoot, "bgi.js")));
        _engine.Execute("""
            var walk={mission:'navigation', groundHandoff:'world',
                objective:'Explore for Adventure Rank', requireMeasuredGround:true};
            function visible(frame,q=walk) {return actOneWalkingHp(frame,q)?.text==='4015/4015';}
            """);
    }

    /// <summary>Release the script engine between cases.</summary>
    public void Dispose() => _engine.Dispose();


    /// <summary>Paint the row and simulate losing part of the green fill and one of the digits.</summary>
    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public void RequireAllTheDigitsInThisImage(bool alpha)
    {
        var color = alpha ? MatType.CV_8UC4 : MatType.CV_8UC3;
        using var frame = new ImageRegion(new Mat(1080, 1920, color, Scalar.Black), 0, 0);
        _engine.AddHostObject("frame", frame);

        // The green fill alone does not establish HP.
        bool Read() => (bool)_engine.Evaluate("visible(frame)");
        using var tip = new Mat(frame.SrcMat, new Rect(1106, 1008, 4, 4));
        tip.SetTo(new Scalar(28, 209, 144, 200));
        Assert.False(Read());

        var path = Path.Combine(ScriptRoot, "assets", "hp-4015-of-4015.png");
        using var sample = Cv2.ImRead(path, ImreadModes.Grayscale);
        using var digits = new Mat(frame.SrcMat, new Rect(900, 1000, 120, 21));
        digits.SetTo(new Scalar(251, 251, 251, 170), sample);
        Assert.True(Read());
        Assert.False((bool)_engine.Evaluate("visible(frame, {...walk, mission:'questStep'})"));

        // One pixel fading can mean the health or character has changed.
        tip.SetTo(new Scalar(27, 209, 144, 0));
        Assert.False(Read());
        tip.SetTo(new Scalar(28, 209, 144, 0));
        Assert.True(Read());

        Cv2.MinMaxLoc(sample, out _, out _, out _, out var white);
        using var pixel = new Mat(digits, new Rect(white.X, white.Y, 1, 1));
        pixel.SetTo(new Scalar(251, 250, 251, 255));
        Assert.False(Read());
    }

    /// <summary>Time the matcher on captures previously read by the normal OCR path.</summary>
    [RecordedHudImages("BETTERGI_HEALTH_IMAGES")]
    public void ReadFullHealthOnTheRoad()
    {
        // Use matching full bars and negatives, including damage frames from the fight.
        var folder = Environment.GetEnvironmentVariable("BETTERGI_HEALTH_IMAGES")!;
        using var input = JsonDocument.Parse(File.ReadAllBytes(Path.Combine(folder, "health-images.json")));
        var samples = new List<object>();
        var frames = input.RootElement.EnumerateObject().SelectMany(p => p.Value.EnumerateArray()).ToArray();
        Assert.Contains(frames, r => !r.GetProperty("full").GetBoolean());
        Assert.Contains(frames, r => r.GetProperty("white").GetBoolean() && r.GetProperty("filled").GetBoolean());

        foreach (var row in frames)
        {
            var path = row.GetProperty("path").GetString()!;
            var matched = row.GetProperty("white").GetBoolean() && row.GetProperty("filled").GetBoolean();
            if (matched)
                Assert.True(row.GetProperty("full").GetBoolean(), path);

            using var frame = new ImageRegion(Cv2.ImRead(path, ImreadModes.Unchanged), 0, 0);
            Assert.False(frame.SrcMat.Empty());
            _engine.AddHostObject("frame", frame);
            for (var pass = 0; pass < 4; pass++)
            {
                // Exclude image loading. Include the file read, as the patrol would.
                var start = Stopwatch.GetTimestamp();
                var read = (bool)_engine.Evaluate("visible(frame)");
                var ms = Stopwatch.GetElapsedTime(start).TotalMilliseconds;
                Assert.True(read == matched, path);
                samples.Add(new { path, pass, ms, read });
            }
        }
        using var output = new FileStream(Path.Combine(folder, "read-times.json"), FileMode.CreateNew);
        JsonSerializer.Serialize(output, samples);
    }
}

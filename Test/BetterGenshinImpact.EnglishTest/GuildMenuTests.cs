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

/// <summary>Read the hint and selection from Katheryne’s farewell menu through the actual script bindings.</summary>
public sealed class GuildMenuTests : IDisposable
{
    /// <summary>Shipped patrol script and the two menu samples.</summary>
    private static string ScriptRoot =>
        Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "User", "JsScript", "ActOnePilot"));

    /// <summary>The script can read its own samples and the current game image.</summary>
    private readonly V8ScriptEngine _engine = new(V8ScriptEngineFlags.UseCaseInsensitiveMemberBinding
        | V8ScriptEngineFlags.EnableTaskPromiseConversion);

    /// <summary>Bind OpenCV and the sandboxed file reader as BetterGI does.</summary>
    public GuildMenuTests()
    {
        _engine.AddHostObject("OpenCvSharp", new HostTypeCollection(typeof(Mat).Assembly));
        _engine.AddHostObject("file", new LimitedFile(ScriptRoot));
        _engine.Execute(File.ReadAllText(Path.Combine(ScriptRoot, "bgi.js")));
    }

    /// <summary>Release the script engine between cases.</summary>
    public void Dispose() => _engine.Dispose();

    /// <summary>Change one BGR channel across the white cutoff on a single letter pixel.</summary>
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void RequireEveryStrokeOfTheF(bool alpha)
    {
        var color = alpha ? MatType.CV_8UC4 : MatType.CV_8UC3;
        using var frame = new ImageRegion(new Mat(1080, 1920, color, Scalar.Black), 0, 0);
        _engine.AddHostObject("frame", frame);
        bool Visible() => (bool)_engine.Evaluate(
            "actOneMatchesGuildLabel(frame,'guild-first-option-f',{x:1218,y:643,width:21,height:23})");
        Assert.False(Visible());

        var asset = Path.Combine(ScriptRoot, "assets", "guild-first-option-f.png");
        using var sample = Cv2.ImRead(asset, ImreadModes.Grayscale);
        using var key = new Mat(frame.SrcMat, new Rect(1218, 643, 21, 23));
        key.SetTo(new Scalar(216, 216, 216, 17), sample);
        Assert.True(Visible());

        // Reuse this frame to ensure the result never carries over to later reads.
        Cv2.MinMaxLoc(sample, out _, out _, out _, out var white);
        using var pixel = new Mat(key, new Rect(white.X, white.Y, 1, 1));
        pixel.SetTo(new Scalar(216, 216, 215, 255));
        Assert.False(Visible());
    }

    /// <summary>Recover both labels missed in the same capture, without running OCR.</summary>
    [RecordedHudImages("BETTERGI_GUILD_MENU_IMAGES")]
    public void ReadTheTwoMissingLabels()
    {
        // Positive examples have F next to the reward. Negative images include her greeting.
        var folder = Environment.GetEnvironmentVariable("BETTERGI_GUILD_MENU_IMAGES")!;
        var paths = JsonSerializer.Deserialize<Dictionary<string, bool>>(
            File.ReadAllText(Path.Combine(folder, "menus.json")))!;
        Assert.Contains(true, paths.Values);
        Assert.Contains(false, paths.Values);

        _engine.Execute("""
            function readMissing(frame) {
                var requested={mission:'dialogue',talkTo:'Katheryne'};
                var rows=[
                    {text:'Use the scroll wheel or W S keys to',x:804,y:187},
                    {text:'G',x:1202,y:633}, {text:'Goodbye.',x:1317,y:779},
                    {text:'Katheryne',x:867,y:851}
                ];
                var restored=actOneGuildHint(rows,requested,frame);
                restored=actOneNamedMenuMarker(restored,requested,()=>[],frame);
                return restored.some(r=>r.text==='switch options') && restored.some(r=>r.text==='F');
            }
            """);
        var samples = new List<object>();
        foreach (var (path, menu) in paths)
        {
            using var frame = new ImageRegion(Cv2.ImRead(path, ImreadModes.Unchanged), 0, 0);
            Assert.False(frame.SrcMat.Empty());
            _engine.AddHostObject("frame", frame);
            for (var pass = 0; pass < 4; pass++)
            {
                var start = Stopwatch.GetTimestamp();
                var found = (bool)_engine.Evaluate("readMissing(frame)");
                var ms = Stopwatch.GetElapsedTime(start).TotalMilliseconds;
                Assert.True(found == menu, path);

                // After one warmup, include V8 dispatch and both reads of the template files.
                if (pass > 0)
                    samples.Add(new { path, found, ms });
            }
        }
        using var output = new FileStream(Path.Combine(folder, "letter-times.json"), FileMode.CreateNew);
        JsonSerializer.Serialize(output, samples);
    }
}

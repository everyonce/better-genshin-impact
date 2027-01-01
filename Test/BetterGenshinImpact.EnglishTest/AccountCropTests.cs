using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;
using System.Text.Json;
using System.IO;
using Microsoft.ClearScript;
using Microsoft.ClearScript.V8;
using OpenCvSharp;
using Xunit;

namespace BetterGenshinImpact.EnglishTest;

/// <summary>Keep the entire account label when separating it from world text.</summary>
public class AccountCropTests
{
    /// <summary>Even a white digit on the far right should still reach the reader.</summary>
    [Theory]
    [InlineData(3)]
    [InlineData(4)]
    public void EnlargeWhiteTextAtFullWidth(int channels)
    {
        using var js = new V8ScriptEngine(V8ScriptEngineFlags.UseCaseInsensitiveMemberBinding);
        LoadReader(js);

        // Use the brightest gold measured on SIREN for the background.
        using var view = new Mat(1080, 1920, channels == 4 ? MatType.CV_8UC4 : MatType.CV_8UC3,
            new Scalar(216, 229, 236, 255));
        Cv2.PutText(view, "123456789", new Point(1680, 1076), HersheyFonts.HersheySimplex,
            0.8, Scalar.White, 2);
        Cv2.Rectangle(view, new Rect(1918, 1040, 2, 40), Scalar.White, -1);
        js.AddHostObject("image", view);
        using var actual = (Mat)js.Evaluate("whiteAccountCrop(image, OpenCvSharp.OpenCvSharp)");

        // What the enlarged region should look like if only the digits were there.
        using var expected = new Mat(40, 240, MatType.CV_8UC3, Scalar.Black);
        Cv2.PutText(expected, "123456789", new Point(0, 36), HersheyFonts.HersheySimplex,
            0.8, Scalar.White, 2);
        Cv2.Rectangle(expected, new Rect(238, 0, 2, 40), Scalar.White, -1);
        using var enlarged = expected.Resize(new Size(720, 120));

        Assert.Equal(0d, Cv2.Norm(enlarged, actual, NormTypes.L1));
    }

    /// <summary>The account at the gate has more right padding in the full-screen OCR box.</summary>
    [Theory]
    [InlineData(3)]
    [InlineData(4)]
    public void CheckThatBothReadsContainThePrintedDigits(int channels)
    {
        using var js = new V8ScriptEngine(V8ScriptEngineFlags.UseCaseInsensitiveMemberBinding);
        LoadReader(js);
        var type = channels == 4 ? MatType.CV_8UC4 : MatType.CV_8UC3;
        using var image = new Mat(1080, 1920, type, Scalar.Black);
        void Ink(int x, int width, int y = 1056, int height = 16) =>
            Cv2.Rectangle(image, new Rect(x, y, width, height), Scalar.White, -1);

        Ink(1685, 13);
        Ink(1702, 4);
        Ink(1710, 13);
        Ink(1726, 3, 1061, 2);
        Ink(1726, 3, 1068, 3);
        for (var i = 0; i < 9; i++)
            Ink(1739 + i * 13, 10);

        js.AddHostObject("image", image);
        AddBoxesFromTheGate(js);
        Assert.True((bool)js.Evaluate("one()"));

        // Keep both reads when they disagree or either box misses part of the last digit.
        Assert.False((bool)js.Evaluate("one({text:'UID:123456788'})"));
        Assert.False((bool)js.Evaluate("one({width:511})"));
        Ink(1857, 6);
        Assert.False((bool)js.Evaluate("one()"));
    }

    /// <summary>Time the check with the two boxes from the Mondstadt gate on saved game images.</summary>
    [RecordedHudImages("BETTERGI_ACCOUNT_IMAGES")]
    public void CostOfCheckingTheRightEdge()
    {
        var folder = Environment.GetEnvironmentVariable("BETTERGI_ACCOUNT_IMAGES")!;
        using var js = new V8ScriptEngine(V8ScriptEngineFlags.UseCaseInsensitiveMemberBinding);
        LoadReader(js);
        AddBoxesFromTheGate(js);

        var samples = new List<object>();
        foreach (var path in Directory.GetFiles(folder, "frame-????.png").Order(StringComparer.Ordinal))
        {
            using var image = Cv2.ImRead(path, ImreadModes.Unchanged);
            Assert.False(image.Empty());
            js.AddHostObject("image", image);
            for (var pass = 0; pass <= 3; pass++)
            {
                var start = Stopwatch.GetTimestamp();
                var merged = (bool)js.Evaluate("one()");
                var elapsed = Stopwatch.GetElapsedTime(start).TotalMilliseconds;

                if (pass > 0)
                    samples.Add(new { image = Path.GetFileName(path), pass, merged, ms = elapsed });
            }
        }

        Assert.NotEmpty(samples);
        using var output = new FileStream(Path.Combine(folder, "printed-account.json"), FileMode.CreateNew);
        JsonSerializer.Serialize(output, samples);
    }

    /// <summary>Read a zoomed and a full-screen OCR box using this frame's pixels.</summary>
    private static void LoadReader(V8ScriptEngine js)
    {
        js.AddHostObject("OpenCvSharp", new HostTypeCollection(typeof(Mat).Assembly));
        js.Execute(File.ReadAllText(Path.Combine(
            AppContext.BaseDirectory, "User/JsScript/ActOnePilot/bgi.js")));
    }

    /// <summary>Use a synthetic account number at the recorded box positions.</summary>
    private static void AddBoxesFromTheGate(V8ScriptEngine js)
    {
        js.Execute("""
            var screen = {text:'123456789', x:1732, y:1052, width:133, height:23};
            var crop = {text:'UID:123456789', x:5, y:38, width:533, height:64};
            function one(changes) {
                return actOneMergeControlCropRows([screen],[{...crop,...changes}],
                    1680,1040,{srcMat:image}).length === 1;
            }
            """);
    }
}

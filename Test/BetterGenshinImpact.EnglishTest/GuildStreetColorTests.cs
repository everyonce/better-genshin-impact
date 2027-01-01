using System.IO;
using Microsoft.ClearScript;
using Microsoft.ClearScript.V8;
using OpenCvSharp;
using Xunit;

namespace BetterGenshinImpact.EnglishTest;

/// <summary>Runs the shipped script's scenery check through the native V8 and OpenCV bindings.</summary>
public class GuildStreetColorTests
{
    /// <summary>Reproduce the sunset flower-box fragment and test what would keep it in the enemy scan.</summary>
    [Fact]
    public void RecognizesThePetalOnlyWithItsOrangeSurroundings()
    {
        using var image = new Mat(1080, 1920, MatType.CV_8UC3, Scalar.Black);
        using var engine = new V8ScriptEngine(V8ScriptEngineFlags.UseCaseInsensitiveMemberBinding);
        engine.AddHostObject("OpenCvSharp", new HostTypeCollection(typeof(Mat).Assembly));
        engine.AddHostObject("source", image);
        engine.Execute(File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "User/JsScript/ActOnePilot/bgi.js")));
        engine.Execute("""
            function petal(change={}, budget=1) {
                const cv=OpenCvSharp.OpenCvSharp;
                const capture={srcMat:source, deriveCrop:(x,y,w,h)=>({srcMat:new cv.Mat(source,new cv.Rect(x,y,w,h))})};
                const candidate={x:661.5,y:835,width:3,height:4,rectangularity:.16,...change};
                return actOneGuildMaterial(capture,{map:'Teyvat',x:-918,y:2235},candidate,
                    v=>v&&(v.srcMat||v).dispose(),{remaining:budget});
            }
            """);

        // A saturated fleck like this one triggered the stop on the way down to the bridge.
        var orange = new Scalar(82, 98, 241);
        Cv2.Rectangle(image, new Rect(660, 833, 3, 4), orange, -1);
        Assert.True((bool)engine.Evaluate("petal() === null"));
        Cv2.Rectangle(image, new Rect(658, 831, 7, 8), orange, -1);
        Assert.Equal(12, (int)engine.Evaluate("petal().warmRedPixels"));
        Assert.True((bool)engine.Evaluate("petal({}, 0) === null"));

        // Warning icons at either side of the screen stay unresolved even over orange material.
        foreach (var x in new[] { 465, 1455 })
        {
            Cv2.Rectangle(image, new Rect(x - 4, 535, 9, 10), orange, -1);
            Assert.True((bool)engine.Evaluate($"petal({{x:{x}.5,y:540}}) === null"));
        }

        // Preserve even one pink core pixel from an almost depleted bar.
        image.Set(834, 661, new Vec3b(93, 93, 244));
        Assert.True((bool)engine.Evaluate("petal() === null"));
    }

    /// <summary>Compare the seam that stalled the patrol with actual warnings, including the sunlit ones.</summary>
    [Fact]
    public void ChecksTheWholeWarningWindow()
    {
        using var image = new Mat(1080, 1920, MatType.CV_8UC3, Scalar.Black);
        using var engine = new V8ScriptEngine(V8ScriptEngineFlags.UseCaseInsensitiveMemberBinding);
        engine.AddHostObject("OpenCvSharp", new HostTypeCollection(typeof(Mat).Assembly));
        engine.AddHostObject("source", image);
        engine.Execute(File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "User/JsScript/ActOnePilot/bgi.js")));
        engine.Execute("""
            function measure(change={}) {
                const cv=OpenCvSharp.OpenCvSharp;
                const capture={deriveCrop:(x,y,w,h)=>({srcMat:new cv.Mat(source,new cv.Rect(x,y,w,h))})};
                return actOneGuildRoofWindow(capture,{x:1452,y:476,width:12,height:9,...change},v=>v&&(v.srcMat||v).dispose());
            }
            """);
        Assert.True((bool)engine.Evaluate("measure() === null"));

        // Left to right, six arrows, two health bars, five roof seams and the fringe before and after reopening the world.
        using var stream = typeof(GuildStreetColorTests).Assembly.GetManifestResourceStream("WarningWindows.png");
        using var windows = Mat.FromStream(stream!, ImreadModes.Color);
        Assert.Equal(new Size(15 * 57, 49), windows.Size());
        using var region = new Mat(image, new Rect(1424, 452, 57, 49));
        for (var i = 0; i < 15; i++)
        {
            using var tile = new Mat(windows, new Rect(i * 57, 0, 57, 49));
            tile.CopyTo(region);
            if (i < 8)
            {
                Assert.True((bool)engine.Evaluate("measure() === null"));
                continue;
            }

            if (i >= 13)
            {
                Assert.Equal(i == 13 ? 2428 : 2396, (int)engine.Evaluate("measure().orangePixels"));
                Assert.Equal(i == 13 ? 962 : 1028, (int)engine.Evaluate("measure().fringe.redPixels"));
                Assert.Equal(143, (int)engine.Evaluate("measure().fringe.orangeCenterPixels"));

                // A dark stitch in the component fails the material check.
                region.Set(24, 28, new Vec3b(0, 0, 0));
                Assert.True((bool)engine.Evaluate("measure() === null"));
                tile.CopyTo(region);
            }
            else
            {
                Assert.Equal(57 * 49, (int)engine.Evaluate("measure().orangePixels"));
            }
            Assert.True((bool)engine.Evaluate("measure({x:1300}) === null"));
            Assert.True((bool)engine.Evaluate("measure({width:31}) === null"));

            if (i == 14)
            {
                Assert.Equal(195, (int)engine.Evaluate("measure({width:13,height:11}).fringe.orangeCenterPixels"));

                // Brighten one of the shaded pixels until a warning might be visible there.
                Assert.Equal(new Vec3b(80, 95, 216), region.At<Vec3b>(20, 12));
                foreach (byte red in new byte[] {220, 230, 255})
                {
                    region.Set(20, 12, new Vec3b(80, 95, red));
                    Assert.True((bool)engine.Evaluate("measure() === null"));
                }
                tile.CopyTo(region);

                // Include a margin around the lighter warning drawn in direct sunlight.
                region.Set(48, 56, new Vec3b(134, 118, 245));
                Assert.True((bool)engine.Evaluate("measure() === null"));
                tile.CopyTo(region);
            }

            // This single pink pixel is inside the warm BGR range. It fails the G−B test.
            region.Set(48, 56, new Vec3b(122, 92, 245));
            Assert.True((bool)engine.Evaluate("measure() === null"));
        }
    }
}

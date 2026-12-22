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
}

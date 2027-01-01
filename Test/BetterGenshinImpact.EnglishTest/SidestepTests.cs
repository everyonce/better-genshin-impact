using System.IO;
using Microsoft.ClearScript;
using Microsoft.ClearScript.V8;
using OpenCvSharp;
using Xunit;

namespace BetterGenshinImpact.EnglishTest;

/// <summary>Does the blue arrow confirm a turn into the road at the tower?</summary>
public class SidestepTests
{
    /// <summary>Read the same views BetterGI sees after pressing A and letting go.</summary>
    [Theory]
    [InlineData(3)]
    [InlineData(4)]
    public void ReadThePlayerArrow(int channels)
    {
        using var engine = new V8ScriptEngine(V8ScriptEngineFlags.UseCaseInsensitiveMemberBinding);
        engine.AddHostObject("cv", new HostTypeCollection(typeof(Mat).Assembly));
        var pilot = Path.Combine(AppContext.BaseDirectory, "User/JsScript/ActOnePilot");
        engine.Execute(File.ReadAllText(Path.Combine(pilot, "turn-compass.js")));
        engine.Execute("const compass = TurnCompass.tracker(cv.OpenCvSharp)");

        using var data = GetType().Assembly.GetManifestResourceStream("Sidestep.png");
        Assert.NotNull(data);
        using var strip = Mat.FromStream(data, ImreadModes.Color);
        using var reference = Cv2.ImRead(Path.Combine(pilot, "assets/tower-left.png"));
        engine.AddHostObject("reference", reference);

        // Fresh images of frames 764, 765 and 766, at their original minimap position.
        using var frame = new Mat(1080, 1920, channels == 3 ? MatType.CV_8UC3 : MatType.CV_8UC4, Scalar.Black);
        using var center = frame.SubMat(new Rect(152, 109, 32, 32));
        engine.AddHostObject("frame", frame);
        engine.Execute("var was, now = {frameId:0, session:'siren'}, marker");

        // Feed one crop as a new, consecutive observation.
        void Observe(int index, bool wrongTurn = false, bool blocked = false)
        {
            using var crop = strip.SubMat(new Rect(32 * index, 0, 32, 32));
            if (channels == 3)
                crop.CopyTo(center);
            else
                Cv2.CvtColor(crop, center, ColorConversionCodes.BGR2BGRA);
            if (wrongTurn)
                Cv2.Rotate(center, center, RotateFlags.Rotate180);
            if (blocked)
                Cv2.Circle(center, new Point(15, 15), 4, Scalar.Black, -1);

            engine.Execute("""
                was = now;
                now = {...now, frameId:was.frameId+1};
                compass.observe(frame,now);
                marker = compass.playerArrow(was,now,reference);
                """);
        }

        try
        {
            Observe(0);
            Assert.Null(engine.Evaluate("marker"));
            Observe(1);
            Assert.True((bool)engine.Evaluate("marker.turnedLeft"));
            Observe(2);
            Assert.True((bool)engine.Evaluate("marker.stillFacingLeft && !marker.turnedLeft"));

            // The right picture at the wrong time cannot authorize a move.
            Assert.Null(engine.Evaluate("compass.playerArrow(now,now,reference)"));
            Assert.Null(engine.Evaluate("compass.playerArrow(was,{...now,session:'local'},reference)"));

            // The arrow may be facing away, or partially obscured.
            Observe(2, wrongTurn: true);
            Assert.False((bool)engine.Evaluate("marker.stillFacingLeft || marker.turnedLeft"));
            Observe(2, blocked: true);
            Assert.False((bool)engine.Evaluate("marker.stillFacingLeft || marker.turnedLeft"));
        }
        finally
        {
            engine.Execute("compass.clear()");
        }
    }
}

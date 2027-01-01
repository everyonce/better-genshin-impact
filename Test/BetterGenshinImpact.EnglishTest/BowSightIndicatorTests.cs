using BetterGenshinImpact.Core.Script.Dependence;
using Microsoft.ClearScript.V8;
using OpenCvSharp;
using Xunit;

namespace BetterGenshinImpact.EnglishTest;

/// <summary>The optional control read requires both parts of the aiming HUD.</summary>
public sealed class BowSightIndicatorTests
{
    /// <summary>Draw a ring, a white X and the five points of a crosshair.</summary>
    private static void DrawSight(Mat screen, int radius = 30)
    {
        Cv2.Circle(screen, new Point(1724, 1005), 21, new Scalar(182, 170, 19), 4);
        Cv2.Line(screen, new Point(1719, 1000), new Point(1729, 1010), Scalar.White);
        Cv2.Line(screen, new Point(1729, 1000), new Point(1719, 1010), Scalar.White);
        var center = new Point(960, 540);
        foreach (var offset in new Point[] { new(radius, 0), new(-radius, 0), new(0, -radius), new(0, radius) })
            Cv2.Circle(screen, center + offset, 1, Scalar.White, -1);
        Cv2.Circle(screen, new Point(960, 540), 1, Scalar.White, -1);
    }

    /// <summary>The visible arms expand in unison. Samples at mismatched radii are insufficient.</summary>
    [Theory]
    [InlineData(30)]
    [InlineData(38)]
    [InlineData(44)]
    public void RecognizesSightAtDifferentStagesOfAim(int radius)
    {
        using var screen = new Mat(1080, 1920, MatType.CV_8UC4, Scalar.Black);
        DrawSight(screen, radius);
        Assert.True(BowSightIndicator.IsVisible(screen));

        Cv2.Circle(screen, new Point(960 + radius, 540), 2, Scalar.Black, -1);
        var mismatched = radius == 30 ? 44 : 30;
        Cv2.Circle(screen, new Point(960 + mismatched, 540), 1, Scalar.White, -1);
        Assert.False(BowSightIndicator.IsVisible(screen));
    }

    /// <summary>Bright attack effects and partial UI matches must fall back to OCR.</summary>
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void RequiresRingExitGlyphAndCenterReticle(bool alpha)
    {
        var type = alpha ? MatType.CV_8UC4 : MatType.CV_8UC3;
        using var screen = new Mat(1080, 1920, type, Scalar.Black);
        DrawSight(screen);
        Assert.True(BowSightIndicator.IsVisible(screen));

        // A leftover exit icon alone is insufficient.
        Cv2.Circle(screen, new Point(960, 540), 1, Scalar.Black, -1);
        Assert.False(BowSightIndicator.IsVisible(screen));

        // The ring alone is insufficient during a white flash.
        DrawSight(screen);
        Cv2.Circle(screen, new Point(1724, 1005), 10, Scalar.White, -1);
        Assert.False(BowSightIndicator.IsVisible(screen));
    }

    /// <summary>Uncalibrated capture formats keep using the existing control crop.</summary>
    [Fact]
    public void UnsupportedCapturesUseOcr()
    {
        using var mono = new Mat(1080, 1920, MatType.CV_8UC1, Scalar.White);
        using var smaller = new Mat(720, 1280, MatType.CV_8UC4, Scalar.White);
        Assert.False(BowSightIndicator.IsVisible(mono));
        Assert.False(BowSightIndicator.IsVisible(smaller));
        Assert.False(BowSightIndicator.IsVisible(null));

        var disposed = new Mat();
        disposed.Dispose();
        Assert.False(BowSightIndicator.IsVisible(disposed));
    }
    /// <summary>The pilot must be able to call the actual reader using its JavaScript spelling.</summary>
    [Fact]
    public void ScriptCanReadTheCurrentSight()
    {
        using var screen = new Mat(1080, 1920, MatType.CV_8UC4, Scalar.Black);
        DrawSight(screen);

        // No window, pipe or game runtime is needed for this pure image read.
        using var engine = new V8ScriptEngine(V8ScriptEngineFlags.UseCaseInsensitiveMemberBinding);
        engine.AddHostObject("questFrames", new QuestFrameObserver(null!, default, "."));
        engine.AddHostObject("image", screen);

        Assert.Equal("function", engine.Evaluate("typeof questFrames.isBowSightVisible"));
        Assert.True((bool)engine.Evaluate("questFrames.isBowSightVisible(image)"));
        screen.SetTo(Scalar.Black);
        Assert.False((bool)engine.Evaluate("questFrames.isBowSightVisible(image)"));
    }

}

using System;
using System.Linq;
using OpenCvSharp;

namespace BetterGenshinImpact.Core.Script.Dependence;

/// <summary>Recognize the 1080p bow-exit icon and crosshair to avoid a redundant control-strip read.</summary>
internal static class BowSightIndicator
{
    /// <summary>Center of the cyan bow-exit ring above the R key hint.</summary>
    private static readonly Point ExitIcon = new(1724, 1005);

    /// <summary>Unit offsets along the arms of the sight.</summary>
    private static readonly Point[] Directions = [new(1, 0), new(0, 1), new(-1, 0), new(0, -1)];

    /// <summary>Evenly spaced samples on the ring. The R hint can obscure its lower edge.</summary>
    private static readonly Point[] Ring = Enumerable.Range(0, 24).Select(i =>
    {
        var (sy, sx) = Math.SinCos(Math.Tau * i / 24);
        return ExitIcon + new Point((int)Math.Round(21 * sx), (int)Math.Round(21 * sy));
    }).ToArray();

    /// <summary>Return false for any unsupported capture so the caller can keep using OCR.</summary>
    internal static bool IsVisible(Mat? image)
    {
        if (image is null || image.IsDisposed || image.Width != 1920 || image.Height != 1080)
            return false;

        var bgra = image.Type() == MatType.CV_8UC4;
        if (!bgra && image.Type() != MatType.CV_8UC3)
            return false;

        // Test the exit glyph's white diagonals and darker spaces between them.
        foreach (var dx in (ReadOnlySpan<int>)[-4, 4])
        foreach (var dy in (ReadOnlySpan<int>)[-4, 4])
        {
            if (!IsWhite(image, bgra, ExitIcon + new Point(dx, dy), 230))
                return false;
        }

        // Require independent evidence from the middle of the same physical frame.
        var center = new Point(960, 540);
        if (!IsWhite(image, bgra, center, 230))
            return false;

        foreach (var direction in Directions)
        {
            if (IsWhite(image, bgra, ExitIcon + direction * 6, 210))
                return false;
        }

        // The four triangles move toward the center as the sight settles.
        if (!(HasArms(image, bgra, center, 30)
              || HasArms(image, bgra, center, 38)
              || HasArms(image, bgra, center, 44)))
            return false;

        // Allow up to three partly occluded ring samples.
        var missing = 0;
        foreach (var point in Ring)
        {
            var (b, g, r) = Color(image, bgra, point);
            var cyan = b >= 150 && g >= 145 && Math.Min(g, b) - r >= 60;
            if (!cyan && ++missing > 3)
                return false;
        }

        return true;
    }

    /// <summary>Require all four arms at the same radius on one capture.</summary>
    private static bool HasArms(Mat image, bool bgra, Point center, int radius)
    {
        foreach (var direction in Directions)
        {
            if (!IsWhite(image, bgra, center + direction * radius, 230))
                return false;
        }

        return true;
    }

    /// <summary>Test white edges without mistaking saturated or gold hit effects for sight pixels.</summary>
    private static bool IsWhite(Mat image, bool bgra, Point point, int threshold)
    {
        var (b, g, r) = Color(image, bgra, point);
        return b >= threshold && g >= threshold && r >= threshold;
    }

    /// <summary>Read one pixel in native channel order without copying a region.</summary>
    private static (byte B, byte G, byte R) Color(Mat image, bool bgra, Point point)
    {
        if (bgra)
        {
            var p = image.At<Vec4b>(point.Y, point.X);
            return (p.Item0, p.Item1, p.Item2);
        }

        var pixel = image.At<Vec3b>(point.Y, point.X);
        return (pixel.Item0, pixel.Item1, pixel.Item2);
    }
}

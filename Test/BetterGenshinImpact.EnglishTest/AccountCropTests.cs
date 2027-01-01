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
        js.AddHostObject("cv", new HostTypeCollection(typeof(Mat).Assembly));
        js.Execute(File.ReadAllText(Path.Combine(
            AppContext.BaseDirectory, "User/JsScript/ActOnePilot/bgi.js")));

        // Use the brightest gold measured on SIREN for the background.
        using var view = new Mat(1080, 1920, channels == 4 ? MatType.CV_8UC4 : MatType.CV_8UC3,
            new Scalar(216, 229, 236, 255));
        Cv2.PutText(view, "123456789", new Point(1680, 1076), HersheyFonts.HersheySimplex,
            0.8, Scalar.White, 2);
        Cv2.Rectangle(view, new Rect(1918, 1040, 2, 40), Scalar.White, -1);
        js.AddHostObject("image", view);
        using var actual = (Mat)js.Evaluate("whiteAccountCrop(image, cv.OpenCvSharp)");

        // What the enlarged region should look like if only the digits were there.
        using var expected = new Mat(40, 240, MatType.CV_8UC3, Scalar.Black);
        Cv2.PutText(expected, "123456789", new Point(0, 36), HersheyFonts.HersheySimplex,
            0.8, Scalar.White, 2);
        Cv2.Rectangle(expected, new Rect(238, 0, 2, 40), Scalar.White, -1);
        using var enlarged = expected.Resize(new Size(720, 120));

        Assert.Equal(0d, Cv2.Norm(enlarged, actual, NormTypes.L1));
    }
}

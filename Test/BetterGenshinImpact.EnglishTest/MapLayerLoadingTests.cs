using System.IO;
using BetterGenshinImpact.GameTask.Common.Map.Maps.Base;
using OpenCvSharp;
using Xunit;

namespace BetterGenshinImpact.EnglishTest;

/// <summary>Check overview and detail lifetimes during cold navigation startup.</summary>
public class MapLayerLoadingTests
{
    /// <summary>Coarse loading is independent of the detail image. Concurrent readers share the recovered pixels.</summary>
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task OverviewLoadsBeforeDetailAndReadersShareTheRepairedImage(bool oversized)
    {
        var dir = Directory.CreateTempSubdirectory("map-").FullName;
        try
        {
            using var source = new Mat(128, 128, MatType.CV_8UC3);
            Cv2.Randu(source, Scalar.All(0), Scalar.All(255));
            var overview = Path.Combine(dir, "测试_color.webp");
            File.WriteAllBytes(overview, source.ImEncode(".webp"));

            // LoadLayer populates the overview matcher as it does for deserialized map metadata.
            var layer = new BaseMapLayerByTemplateMatch
            {
                LayerId = "测试", IsOverSize = oversized, CoarseColorMatcher = null!
            };
            layer.LoadLayer(dir);
            using var matcher = layer.CoarseColorMatcher;
            File.Delete(overview);
            Assert.Equal(source.Size(), matcher.Source[0].Size());
            Assert.Throws<FileNotFoundException>(() => layer.FineGrayMap);

            var here = new Point2f(-256, -256);
            Assert.True(layer.ShouldPrefetch(here, layer.Floor));
            Assert.False(layer.ShouldPrefetch(here, layer.Floor + 1));
            Assert.False(layer.ShouldPrefetch(new Point2f(-4096, -256), layer.Floor));

            // A missing neighbour must not fail navigation in the current layer.
            layer.Prefetch();
            Assert.False(layer.ShouldPrefetch(here, layer.Floor));

            var format = oversized ? ".png" : ".webp";
            var detail = Path.Combine(dir, "测试_gray" + format);
            File.WriteAllBytes(detail, [0, 1, 2, 3]);
            Assert.Throws<InvalidDataException>(() => layer.FineGrayMap);

            // Compare every decoded pixel against the result of reading the same asset eagerly.
            var bytes = source.ImEncode(format);
            File.WriteAllBytes(detail, bytes);
            var readers = await Task.WhenAll(Enumerable.Range(0, 8).Select(_ => Task.Run(() => layer.FineGrayMap)));
            using var decoded = layer.FineGrayMap;
            Assert.All(readers, mat => Assert.Same(decoded, mat));
            File.Delete(detail);
            Assert.Same(decoded, layer.FineGrayMap);
            using var expected = Cv2.ImDecode(bytes, ImreadModes.Grayscale);
            Assert.False(expected.Empty());
            Assert.Equal(0d, Cv2.Norm(expected, decoded));
        }
        finally
        {
            Directory.Delete(dir, true);
        }
    }
}

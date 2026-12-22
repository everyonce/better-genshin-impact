using BetterGenshinImpact.Core.Recognition.OCR;
using BetterGenshinImpact.Core.Recognition.OCR.Paddle;

namespace BetterGenshinImpact.UnitTest.CoreTests.RecognitionTests.OCRTests;

/// <summary>Check the word and confidence decoded directly from a model's output span.</summary>
public class RecognitionScoreTests
{
    /// <summary>A repeat belongs to the current word unless separated by a blank. The final label represents a space.</summary>
    [Fact]
    public void BlanksTiesAndBatchBoundaries()
    {
        float[] scores =
        [
            0, .5f, .5f, 0,
            0, .9f,   0, 0,
            1,   0,   0, 0,
            0,   1,   0, 0,

            0, .5f,   0, 0,
            0,   0,   0, 1,
            0,   0, .75f, 0,
            1,   0,   0, 0
        ];
        var words = Rec.Decode(scores, [2, 4, 4], ["A", "B"]);
        var expected = new OcrRecognizerResult[] { new("AA", .75f), new("A B", .75f) };
        Assert.Equal(expected, words);
    }

    /// <summary>A V6-sized vector with its tied winners at the very end exercises the vectorized reduction.</summary>
    [Fact]
    public void FinalLabelSurvivesNonFiniteRows()
    {
        const int labelCount = 18_710;
        var scores = new float[4 * labelCount];
        scores.AsSpan().Fill(float.NaN);

        scores[labelCount + 1] = float.NegativeInfinity;
        scores[2 * labelCount] = float.MinValue;
        scores[^2] = .75f;
        scores[^1] = .75f;

        var alphabet = new string[labelCount - 2];
        alphabet[^1] = "F";
        var word = Assert.Single(Rec.Decode(scores, [1, 4, labelCount], alphabet));
        Assert.Equal(new OcrRecognizerResult("F", .75f), word);
    }

    /// <summary>Positive and negative zero tie. Token order still determines the letter.</summary>
    [Fact]
    public void SignedZeroTie()
    {
        var word = Assert.Single(Rec.Decode([-1, -0f, 0f], [1, 1, 3], ["F"]));
        Assert.Equal(new OcrRecognizerResult("F", 0), word);
    }
}

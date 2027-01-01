using System;
using Xunit;

namespace BetterGenshinImpact.EnglishTest;

/// <summary>Enable this offline benchmark when a recording is supplied.</summary>
public sealed class RecordedHudImagesAttribute : FactAttribute
{
    /// <summary>Other test runs don’t need the recorded images.</summary>
    public RecordedHudImagesAttribute(string setting)
    {
        if (string.IsNullOrWhiteSpace(Environment.GetEnvironmentVariable(setting)))
            Skip = $"Set {setting} to a folder of gameplay PNGs.";
    }
}

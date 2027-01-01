using BetterGenshinImpact.GameTask.AutoFight.Model;

namespace BetterGenshinImpact.UnitTest.GameTaskTests.AutoFight;

/// <summary>Read cooldown settings through the same character catalog used by party setup.</summary>
public sealed class PartyCooldownSettingsTests
{
    /// <summary>Match whole names and honor the last entry in mixed-language lists.</summary>
    [Theory]
    [InlineData("Zhongli,12", 12d)]
    [InlineData("钟离,9; zhongli,12;Bennett", 12d)]
    [InlineData("Zhongli,12;钟离", -1d)]
    [InlineData("Zhongli,invalid", -1d)]
    [InlineData("NotZhongli,12", null)]
    [InlineData("", null)]
    public void ResolvePartyCooldown(string input, double? expected) =>
        Assert.Equal(expected, Avatar.ReadPartyCooldown("钟离", input));

    /// <summary>The public script helper accepts literal names without needing a catalog entry.</summary>
    [Fact]
    public void ScriptCanStillLookUpALiteralName() =>
        Assert.Equal(4d, Avatar.ParseActionSchedulerByCd("Custom", "Custom,4;Other,8"));
}

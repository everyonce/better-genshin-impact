using BetterGenshinImpact.GameTask.AutoFight.Strategy;

namespace BetterGenshinImpact.UnitTest.GameTaskTests.AutoFightTests;

/// <summary>Walk a script through the same preview the strategy picker shows.</summary>
[Collection("CombatStrategyFiles")]
public sealed class CombatStrategyMetadataProviderTests
{
    /// <summary>The preview should identify the command the user needs to fix.</summary>
    [Fact]
    public async Task GetAsync_UnknownTextCommandReturnsPreviewErrorWithoutApplicationStartup()
    {
        using var files = new StrategyTestFiles();
        var path = files.Fight("unknown-command.txt", "钟离 not_a_command(1)");
        var node = new CombatStrategyNode
        {
            Name = Path.GetFileNameWithoutExtension(path),
            RelativePath = Path.GetFileName(path),
            Strategy = CombatStrategyResolver.Parse(path),
            LastWriteTimeUtc = File.GetLastWriteTimeUtc(path),
            FileCount = 1,
        };
        var metadata = (await CombatStrategyMetadataProvider.GetAsync([node], default))[node.Strategy!.Path];
        Assert.Equal("Unknown method in combat strategy script: not_a_command", metadata.Error);
        Assert.Contains(metadata.Error!, metadata.Summary);
    }
}

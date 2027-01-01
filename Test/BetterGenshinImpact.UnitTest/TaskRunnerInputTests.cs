using BetterGenshinImpact.GameTask;
using BetterGenshinImpact.UnitTest.GameTaskTests;
using BetterGenshinImpact.UnitTest.GameTaskTests.AutoFishingTests;
using Vanara.PInvoke;
using Xunit;

namespace BetterGenshinImpact.UnitTest;

/// <summary>Task startup must use its own runtime even if the global input binding changes.</summary>
public sealed class TaskRunnerInputTests
{
    /// <summary>The runtime's inputs are released without attaching it to the global hub.</summary>
    [Fact]
    public void ReleasesInputsOwnedByTheTask()
    {
        var input = new FakeInputChannel();
        using var runtime = TestGameRuntime.Create(new FakeSystemInfo(new RECT(0, 0, 1920, 1080), 1), input);

        TaskRunner.PrepareGameInput(runtime);

        Assert.Equal(1, input.ReleaseCount);
    }
}

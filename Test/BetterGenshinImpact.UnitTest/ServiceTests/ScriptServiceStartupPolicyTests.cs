using BetterGenshinImpact.Core.Script.Group;
using BetterGenshinImpact.Service;
using BetterGenshinImpact.Service.GameHosting;
using Microsoft.Extensions.Logging.Abstractions;

namespace BetterGenshinImpact.UnitTest.ServiceTests;

public class ScriptServiceStartupPolicyTests
{
    /// <summary>An abandoned request must be cancelled before reserving a worker or starting the game runtime.</summary>
    [Fact]
    public async Task CancelledGroupStartDoesNotAcquireWorker()
    {
        var activity = new WorkerActivity();
        // A retired worker rejects Begin, making even a short-lived reservation observable.
        Assert.True(activity.TryRetire(() => true));
        var runner = new ScriptGroupRunner(null!, NullLogger<ScriptGroupRunner>.Instance, activity);
        var token = new CancellationToken(canceled: true);

        var error = await Assert.ThrowsAnyAsync<OperationCanceledException>(() => runner.RunAsync([], requestToken: token));

        Assert.Equal(token, error.CancellationToken);
        Assert.False(activity.HasActiveWork);
    }

    [Fact]
    public void ShouldWaitForMainUi_WhenDefaultOrEmpty()
    {
        Assert.False(new ScriptGroupConfig().AllowNonMainUiStart);
        Assert.True(ScriptService.ShouldWaitForMainUi([]));
        Assert.True(ScriptService.ShouldWaitForMainUi([CreateProject(allowNonMainUiStart: false)]));
        Assert.True(ScriptService.ShouldWaitForMainUi([new ScriptGroupProject()]));
    }

    [Fact]
    public void ShouldWaitForMainUi_WhenAnyProjectHasNotOptedIn()
    {
        var optedIn = CreateProject(allowNonMainUiStart: true);
        var optedOut = CreateProject(allowNonMainUiStart: false);

        Assert.True(ScriptService.ShouldWaitForMainUi([optedIn, optedOut]));
    }

    [Fact]
    public void ShouldNotWaitForMainUi_WhenEveryProjectHasOptedIn()
    {
        Assert.False(ScriptService.ShouldWaitForMainUi([
            CreateProject(allowNonMainUiStart: true),
            CreateProject(allowNonMainUiStart: true)
        ]));
    }

    private static ScriptGroupProject CreateProject(bool allowNonMainUiStart)
    {
        var group = new ScriptGroup
        {
            Config = new ScriptGroupConfig { AllowNonMainUiStart = allowNonMainUiStart }
        };
        var project = new ScriptGroupProject();
        group.AddProject(project);
        return project;
    }
}

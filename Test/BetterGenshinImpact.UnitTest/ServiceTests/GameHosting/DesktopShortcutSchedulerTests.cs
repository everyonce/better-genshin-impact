using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using BetterGenshinImpact.Pulonia.Models;
using BetterGenshinImpact.Service.GameHosting;

namespace BetterGenshinImpact.UnitTest.ServiceTests.GameHosting;

/// <summary>验证无人值守计划只会操作它选定的远程账号。</summary>
public sealed class DesktopShortcutSchedulerTests
{
    /// <summary>模拟快捷方式调用真实调度器，等待进入持久队列。</summary>
    private static Task<IReadOnlyList<string>> SubmitAsync(RunScheduleTestHost host, PuloniaTaskPlan plan, params string[] names) =>
        host.Scheduler.SubmitAsync(new AccountRunRequest(new PuloniaTaskRequest { PlanId = plan.Id }, names.Select(host.Id).ToArray())
        {
            RequiresDesktop = true
        });

    /// <summary>不能回退至主桌面、云账号或默认账号。</summary>
    [Theory]
    [InlineData(GamePlace.Desktop, false)]
    [InlineData(GamePlace.Local, true)]
    [InlineData(GamePlace.Cloud, true)]
    public async Task DesktopShortcut_RequiresExplicitRdpAccount(GamePlace place, bool selected)
    {
        await using var host = await RunScheduleTestHost.CreateAsync(("Pilot", place));
        var plan = await host.SavePlanAsync();
        await Assert.ThrowsAsync<PuloniaTaskValidationException>(() => SubmitAsync(host, plan, selected ? ["Pilot"] : []));
        Assert.Empty(host.Events);
    }

    /// <summary>不允许 RDP 计划在结束时关闭主程序或物理主机。</summary>
    [Theory]
    [InlineData(PuloniaCompletionAction.CloseApp)]
    [InlineData(PuloniaCompletionAction.CloseGameAndApp)]
    [InlineData(PuloniaCompletionAction.Shutdown)]
    public async Task DesktopShortcut_RefusesHostWideActions(PuloniaCompletionAction action)
    {
        await using var host = await RunScheduleTestHost.CreateAsync(("Pilot", GamePlace.Desktop));
        var plan = await host.SavePlanAsync(action: action);
        await Assert.ThrowsAsync<PuloniaTaskValidationException>(() => SubmitAsync(host, plan, "Pilot"));
        Assert.Empty(host.Events);
    }

    /// <summary>第一次执行占据远程桌面。将还在排队的第二个账号改为本机后，不得为它打开游戏。</summary>
    [Fact]
    public async Task DesktopShortcut_RejectsPlaceChangeWhileQueued()
    {
        await using var host = await RunScheduleTestHost.CreateAsync(("First", GamePlace.Desktop), ("Second", GamePlace.Desktop));
        var plan = await host.SavePlanAsync();
        await host.SubmitAsync(plan, ["First"]);
        string[] expected = ["打开 First", "开始 First"];
        await host.ExpectEventsAsync(expected);
        var id = Assert.Single(await SubmitAsync(host, plan, "Second"));

        var (queue, problem) = await host.Store.LoadRunScheduleAsync();
        Assert.Null(problem);
        Assert.NotNull(queue);
        Assert.True(Assert.Single(queue.Groups, group => group.Runs.Any(run => run.RunId == id)).RequiresDesktop);

        var settings = await host.Accounts.LoadAccountsAsync();
        settings.Accounts.Single(account => account.Name == "Second").Place = GamePlace.Local;
        await host.Store.SaveAccountSettingsAsync(settings);

        await host.FinishAsync("First");
        var record = await host.WaitForRecordAsync(id);
        Assert.Equal(PuloniaTaskRunStatus.Failed, record.Status);
        // The refusal emits one notification and must never open or switch a game for Second.
        await host.ExpectEventsAsync([.. expected, $"通知 “Second”没有做“{plan.Name}”：{record.Message}"]);
    }

    /// <summary>已打开的远程游戏属于另一个账号，调度器不能将它关闭以执行快捷方式。</summary>
    [Fact]
    public async Task DesktopShortcut_LeavesOtherRdpGameAlone()
    {
        await using var host = await RunScheduleTestHost.CreateAsync(("User", GamePlace.Desktop), ("Pilot", GamePlace.Desktop));
        host.OpenByUser("User", GamePlace.Desktop);
        var plan = await host.SavePlanAsync();
        var id = Assert.Single(await SubmitAsync(host, plan, "Pilot"));

        var record = await host.WaitForRecordAsync(id);
        Assert.Equal(PuloniaTaskRunStatus.Failed, record.Status);
        await host.ExpectEventsAsync($"通知 “Pilot”没有做“{plan.Name}”：{record.Message}");
        Assert.Equal(host.Id("User"), Assert.Single(host.GetAll()).AccountId);
    }

    /// <summary>可以在物理桌面已有游戏时完成 RDP 任务。</summary>
    [Fact]
    public async Task DesktopShortcut_PlaysBesideTheUsersLocalGame()
    {
        await using var host = await RunScheduleTestHost.CreateAsync(("User", GamePlace.Local), ("Pilot", GamePlace.Desktop));
        host.OpenByUser("User", GamePlace.Local);
        var plan = await host.SavePlanAsync();
        var id = Assert.Single(await SubmitAsync(host, plan, "Pilot"));

        string[] expected = ["后台启动 Pilot", "换号打开 Pilot", "开始 Pilot"];
        await host.ExpectEventsAsync(expected);
        await host.FinishAsync("Pilot");
        Assert.Equal(PuloniaTaskRunStatus.Succeeded, (await host.WaitForRecordAsync(id)).Status);
        // Only the game opened by this run is closed at completion.
        await host.ExpectEventsAsync([.. expected, "关闭 Pilot"]);
        Assert.Contains(host.GetAll(), game => game.AccountId == host.Id("User") && game.IsOpen);
        Assert.DoesNotContain(host.GetAll(), game => game.AccountId == host.Id("Pilot") && game.IsOpen);
    }
}

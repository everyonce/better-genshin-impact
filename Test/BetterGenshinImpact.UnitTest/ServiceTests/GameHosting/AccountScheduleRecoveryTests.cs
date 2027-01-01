using BetterGenshinImpact.Pulonia.Models;
using BetterGenshinImpact.Pulonia.Services;
using System;
using System.Collections.Generic;
using System.IO;
using System.Threading;
using System.Threading.Tasks;

namespace BetterGenshinImpact.UnitTest.ServiceTests.GameHosting;

/// <summary>Protect saved jobs across account scheduler upgrades, interrupted startup and failed reads.</summary>
public sealed class AccountScheduleRecoveryTests
{
    /// <summary>An upgrade can close before loading, or after validating its queues, without canceling saved jobs.</summary>
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ClosingHeldUpgrade_LeavesBothScheduleFilesAndJobsIntact(bool initialize)
    {
        await using var host = await RunScheduleTestHost.CreateAsync(("大号", GamePlace.Local), ("小号", GamePlace.Cloud));
        var runs = await SaveRunningGroupAsync(host);

        var path = host.Store.RunSchedulePath;
        var primary = await File.ReadAllBytesAsync(path);
        var backup = await File.ReadAllBytesAsync(path + ".bak");

        // Try both stages of an upgrade. Neither stage permits execution.
        var hold = new PuloniaStartupHold(true);
        host.StartScheduler(hold);
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(15));
        var loading = host.Scheduler.VerifyForResumeAsync(timeout.Token);
        Assert.False(loading.IsCompleted);
        if (initialize)
        {
            hold.AllowInitialization();
            await loading;
        }
        Assert.Null(host.Scheduler.FindAccount(runs[0]));
        await host.Scheduler.StopAsync().WaitAsync(timeout.Token);
        await host.StopSchedulerAsync();

        if (!initialize)
            await Assert.ThrowsAnyAsync<OperationCanceledException>(() => loading);
        Assert.False(timeout.IsCancellationRequested);
        Assert.Equal(primary, await File.ReadAllBytesAsync(path));
        Assert.Equal(backup, await File.ReadAllBytesAsync(path + ".bak"));

        // Start normally and let the same jobs finish.
        host.StartScheduler();
        await FinishFirstJobAsync(host, runs);
    }

    /// <summary>Unreadable saved jobs cannot be replaced by an empty queue during an upgrade.</summary>
    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task CorruptScheduleDuringUpgrade_LeavesJobsHeldUnlessBackupIsUsable(bool usableBackup)
    {
        await using var host = await RunScheduleTestHost.CreateAsync(("大号", GamePlace.Local), ("小号", GamePlace.Cloud));
        var runs = await SaveRunningGroupAsync(host);
        var events = host.Events;
        var path = host.Store.RunSchedulePath;
        var original = await File.ReadAllTextAsync(path);
        await File.WriteAllTextAsync(path, "{");
        await File.WriteAllTextAsync(path + ".bak", usableBackup ? original : "[");
        var primary = await File.ReadAllBytesAsync(path);
        var backup = await File.ReadAllBytesAsync(path + ".bak");
        var hold = new PuloniaStartupHold(true);
        host.StartScheduler(hold);
        hold.AllowInitialization();

        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(15));
        var verification = host.Scheduler.VerifyForResumeAsync(timeout.Token);
        if (usableBackup)
        {
            await verification;
        }
        else
        {
            var refusal = await Assert.ThrowsAsync<InvalidOperationException>(() => verification);
            Assert.Contains("schedule.json", refusal.Message);
        }

        Assert.True(hold.IsHeld);
        Assert.Null(host.Scheduler.FindAccount(runs[0]));
        await host.StopSchedulerAsync();
        Assert.Equal(events, host.Events);
        Assert.Equal(primary, await File.ReadAllBytesAsync(path));
        Assert.Equal(backup, await File.ReadAllBytesAsync(path + ".bak"));
    }

    /// <summary>A first installation has no old jobs or backup to recover.</summary>
    [Fact]
    public async Task NoSavedSchedule_CanVerifyWithoutLaunchingOrPublishingFiles()
    {
        await using var host = RunScheduleTestHost.CreateEmpty();
        var path = host.Store.RunSchedulePath;
        Assert.False(File.Exists(path));
        Assert.False(File.Exists(path + ".bak"));
        var events = host.Events;
        var hold = new PuloniaStartupHold(true);
        host.StartScheduler(hold);
        hold.AllowInitialization();
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(15));
        await host.Scheduler.VerifyForResumeAsync(timeout.Token);
        Assert.True(hold.IsHeld);
        await host.StopSchedulerAsync();
        Assert.Equal(events, host.Events);
        Assert.False(File.Exists(path));
        Assert.False(File.Exists(path + ".bak"));
    }

    /// <summary>An older build must not mistake new fields for corruption and roll the queue back.</summary>
    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task FutureSchedule_StopsBeforeRestoringOrSaving(bool duringUpgrade)
    {
        await using var host = await RunScheduleTestHost.CreateAsync(("大号", GamePlace.Local), ("小号", GamePlace.Cloud));
        var runs = await SaveRunningGroupAsync(host);

        var path = host.Store.RunSchedulePath;
        var saved = await File.ReadAllBytesAsync(path);
        await File.WriteAllBytesAsync(path + ".bak", saved);
        const string newer = """{"future_job":{},"schema_version":32767}""";
        await File.WriteAllTextAsync(path, newer);

        var hold = new PuloniaStartupHold(duringUpgrade);
        host.StartScheduler(hold);
        hold.AllowInitialization();
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(15));
        var problem = await Assert.ThrowsAsync<InvalidOperationException>(
            () => host.Scheduler.VerifyForResumeAsync(timeout.Token));
        Assert.IsType<NotSupportedException>(problem.InnerException);
        Assert.Contains("format 32767", problem.Message);
        Assert.Null(host.Scheduler.FindAccount(runs[0]));

        await host.Scheduler.StopAsync();
        await host.StopSchedulerAsync();
        Assert.Equal(newer, await File.ReadAllTextAsync(path));
        Assert.Equal(saved, await File.ReadAllBytesAsync(path + ".bak"));
    }

    /// <summary>After revalidation, release the waiting scheduler and reattach to the same jobs.</summary>
    [Fact]
    public async Task ReleasedUpgrade_ContinuesTheExistingJobs()
    {
        await using var host = await RunScheduleTestHost.CreateAsync(("大号", GamePlace.Local), ("小号", GamePlace.Cloud));
        var runs = await SaveRunningGroupAsync(host);

        var hold = new PuloniaStartupHold(true);
        host.StartScheduler(hold);
        hold.AllowInitialization();
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(15));
        await host.Scheduler.VerifyForResumeAsync(timeout.Token);
        Assert.Null(host.Scheduler.FindAccount(runs[0]));

        hold.Release();
        await FinishFirstJobAsync(host, runs);
    }

    /// <summary>A sharing violation while loading must leave both files and their jobs intact.</summary>
    [Fact]
    public async Task LockedSchedule_CanStillRunAfterRestart()
    {
        await using var host = await RunScheduleTestHost.CreateAsync(("大号", GamePlace.Local), ("小号", GamePlace.Cloud));
        var runs = await SaveRunningGroupAsync(host);

        var path = host.Store.RunSchedulePath;
        var primary = await File.ReadAllBytesAsync(path);
        var backup = await File.ReadAllBytesAsync(path + ".bak");
        using (File.Open(path, FileMode.Open, FileAccess.ReadWrite, FileShare.None))
        {
            host.StartScheduler();
            using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(15));
            var problem = await Assert.ThrowsAsync<InvalidOperationException>(
                () => host.Scheduler.VerifyForResumeAsync(timeout.Token));
            Assert.IsType<IOException>(problem.InnerException);
        }

        await host.Scheduler.StopAsync();
        await host.StopSchedulerAsync();
        Assert.Equal(primary, await File.ReadAllBytesAsync(path));
        Assert.Equal(backup, await File.ReadAllBytesAsync(path + ".bak"));

        host.StartScheduler();
        await FinishFirstJobAsync(host, runs);
    }

    /// <summary>Save two sequential runs and stop the original scheduler while the first one is in progress.</summary>
    private static async Task<IReadOnlyList<string>> SaveRunningGroupAsync(RunScheduleTestHost host)
    {
        var runs = await host.SubmitAsync(await host.SavePlanAsync(), ["小号", "大号"], PuloniaAccountRunMode.Sequential, isAttended: true);
        await host.ExpectEventsAsync("打开 小号", "开始 小号");
        await host.StopSchedulerAsync();
        return runs;
    }

    /// <summary>Check host events as well as the saved result so a duplicate run fails the test.</summary>
    private static async Task FinishFirstJobAsync(RunScheduleTestHost host, IReadOnlyList<string> runs)
    {
        await RunScheduleTestHost.WaitAsync(() => host.Scheduler.FindAccount(runs[0]) is not null, "没有接回运行");
        await host.FinishAsync("小号");

        Assert.Equal(PuloniaTaskRunStatus.Succeeded, (await host.WaitForRecordAsync(runs[0])).Status);
        await host.ExpectEventsAsync("打开 小号", "开始 小号", "关闭 小号", "开始 大号");
    }
}

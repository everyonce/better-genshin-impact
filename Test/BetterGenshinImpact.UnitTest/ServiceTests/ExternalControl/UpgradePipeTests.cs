using System.IO;
using System.IO.Pipes;
using System.Reflection;
using BetterGenshinImpact.GameTask.SoloTask.Execution;
using BetterGenshinImpact.Pulonia.Models;
using BetterGenshinImpact.Service.ExternalAccess.Operations;
using BetterGenshinImpact.Service.GameHosting;
using BetterGenshinImpact.Service.Instance.MessageHandlers;
using BetterGenshinImpact.Service.Instance;
using BetterGenshinImpact.UnitTest.Pulonia;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;

namespace BetterGenshinImpact.UnitTest.ServiceTests.ExternalControl;

/// <summary>Isolates checks of the process-wide task semaphore from parallel game-task tests.</summary>
[CollectionDefinition(nameof(UpgradePipeCollection), DisableParallelization = true)]
public sealed class UpgradePipeCollection { }

/// <summary>Use the real hub, Windows pipe peer identification, framing and activity reader on an isolated pipe.</summary>
[Collection(nameof(UpgradePipeCollection))]
public sealed class UpgradePipeTests
{
    /// <summary>Startup and reconnect must consult the current worker, even when its PID has not changed.</summary>
    [Fact]
    public async Task OnlyFreshIdleRepliesFromTheCurrentChildAuthorizeResume()
    {
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(15));
        var ct = timeout.Token;
        var name = $"BetterGI-Upgrade-Test-{Guid.NewGuid():N}";
        var config = new MemoryConfigService(new());
        config.Get().ChildSessionConfig.GameMouseModeEnabled = false;
        var ledger = new ReadOnlyTaskLedger();
        var activity = new WorkerActivity();
        var solo = new SoloTaskExecutionService(null!, config, NullLogger<SoloTaskExecutionService>.Instance, activity);
        var reader = new ActivityReader(ledger, solo, null!);
        await using var services = new ServiceCollection().AddSingleton(reader).BuildServiceProvider();
        using var child = new BackgroundGameHost(null!, null!, null!, null!, null!, ledger, null!, null!, null!, null!,
            services, NullLogger<BackgroundGameHost>.Instance, activity);

        // Use a private bootstrap without setting InstanceBootstrap.Current or starting any application services.
        var context = new InstanceContext(BetterGiInstanceType.Primary, name, null);
        await using var server = InstancePipeFactory.CreateServer(name, firstPipeInstance: true);
        var constructor = typeof(InstanceBootstrap).GetConstructor(BindingFlags.Instance | BindingFlags.NonPublic,
            [typeof(InstanceContext), typeof(NamedPipeServerStream)]);
        var bootstrap = (InstanceBootstrap)constructor!.Invoke([context, server]);
        await using var hub = new BackgroundProcessHub(bootstrap, services, null!, config, null!,
            NullLogger<BackgroundProcessHub>.Instance)
        {
            CompleteWorkerRegistration = (_, register) => register()
        };
        await hub.StartAsync(ct);

        // A WebView worker exercises real registration without creating a second Windows session.
        await using var first = Client(name);
        await RegisterAsync(first, ct);
        var endpoint = Assert.Single(hub.GetConnected());
        Assert.Equal(Environment.ProcessId, endpoint.ProcessId);

        async Task<bool> CheckAsync()
        {
            var check = hub.IsUpgradeChildIdleAsync(endpoint, ct);
            await ReplyAsync(first, child, await ReceiveAsync(first, ct), ct);
            return await check;
        }

        Assert.True(await CheckAsync());
        foreach (var status in new[] { PuloniaTaskRunStatus.Queued, PuloniaTaskRunStatus.Running })
        {
            ledger.Runs.Add(new PuloniaTaskRunView(new PuloniaTaskRunRecord { Status = status }, isHistorical: false));
            Assert.False(await CheckAsync());
            ledger.Runs.Clear();
        }
        using (activity.Begin())
            Assert.False(await CheckAsync());
        Assert.True(await CheckAsync());

        // Keep the first pipe open, but deliver its idle reply only after the new connection is registered.
        var stale = hub.IsUpgradeChildIdleAsync(endpoint, ct);
        var request = await ReceiveAsync(first, ct);
        await using var second = Client(name);
        await RegisterAsync(second, ct);
        var replacement = Assert.Single(hub.GetConnected());
        Assert.NotSame(endpoint, replacement);
        Assert.Equal(endpoint.ProcessId, replacement.ProcessId);
        await ReplyAsync(first, child, request, ct);
        Assert.False(await stale);
        await Assert.ThrowsAsync<InvalidOperationException>(() => hub.IsUpgradeChildIdleAsync(endpoint, ct));

        // An EOF during the next check also leaves the hold in place.
        var disconnected = hub.IsUpgradeChildIdleAsync(replacement, ct);
        await ReceiveAsync(second, ct);
        await second.DisposeAsync();
        await Assert.ThrowsAnyAsync<IOException>(() => disconnected);
    }

    /// <summary>Keep connection cancellation and handle ownership local to the test.</summary>
    private static NamedPipeClientStream Client(string name) =>
        new(".", name, PipeDirection.InOut, PipeOptions.Asynchronous);

    /// <summary>Perform the production handshake against the real hub on the other end.</summary>
    private static async Task RegisterAsync(NamedPipeClientStream pipe, CancellationToken ct)
    {
        await pipe.ConnectAsync(ct);
        var hello = InstanceIpcEnvelope.Request(InstanceOperations.Hello,
            new HelloRequest { AccountId = "test", InstanceType = BetterGiInstanceType.WebView });
        await InstanceIpcProtocol.WriteJsonAsync(pipe, hello, ct);
        var response = await ReceiveAsync(pipe, ct);
        InstanceRequestException.ThrowIfFailed(response);
        Assert.True(response.Read<HelloResponse>().IsAccepted);
    }

    /// <summary>Decode one production pipe frame.</summary>
    private static async Task<InstanceIpcEnvelope> ReceiveAsync(PipeStream pipe, CancellationToken ct)
    {
        var frame = await InstanceIpcProtocol.ReadFrameAsync(pipe, ct) ?? throw new EndOfStreamException();
        return InstanceIpcProtocol.ReadJson(frame);
    }

    /// <summary>Use the actual child operation to answer, including task, queue and admission state.</summary>
    private static async Task ReplyAsync(PipeStream pipe, BackgroundGameHost child, InstanceIpcEnvelope request, CancellationToken ct)
    {
        Assert.Equal(InstanceOperations.Invoke, request.Operation);
        var invocation = request.Read<InvokeRequest>();
        Assert.Equal(BackgroundGameHost.CheckUpgradeIdleOperation, invocation.Operation);
        var envelope = InstanceIpcEnvelope.Response(request, await child.InvokeAsync(invocation, ct));
        await InstanceIpcProtocol.WriteJsonAsync(pipe, envelope, ct);
    }
}

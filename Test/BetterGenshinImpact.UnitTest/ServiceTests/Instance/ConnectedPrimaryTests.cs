using System.Diagnostics;
using System.IO;
using System.IO.Pipes;
using BetterGenshinImpact.Core.Config;
using BetterGenshinImpact.Core.Monitor;
using BetterGenshinImpact.Service.Instance;
using BetterGenshinImpact.Service.Instance.MessageHandlers;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Xunit;

namespace BetterGenshinImpact.UnitTest.ServiceTests.Instance;

/// <summary>Exercise the worker handshake between two real test hosts, without starting BetterGI.</summary>
public sealed class ConnectedPrimaryTests
{
    /// <summary>The second test host runs just this test as the worker.</summary>
    private const string WorkerPipe = "BETTERGI_TEST_CONNECTED_PRIMARY_PIPE";

    /// <summary>A hot replacement must be able to identify its primary long after that process started.</summary>
    [DesktopSessionFact]
    public async Task WorkerIdentifiesTheOriginalPrimary()
    {
        using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(30));
        if (Environment.GetEnvironmentVariable(WorkerPipe) is { } name)
        {
            await VerifyAsWorkerAsync(name, deadline.Token);
            return;
        }

        var pipeName = $"bettergi-test-primary-{Guid.NewGuid():N}";
        await using var pipe = new NamedPipeServerStream(pipeName, PipeDirection.InOut, 1, PipeTransmissionMode.Byte,
            PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly);
        var dotnet = Environment.GetEnvironmentVariable("DOTNET_HOST_PATH") ??
                     Path.Combine(Environment.GetEnvironmentVariable("DOTNET_ROOT") ?? "", "dotnet.exe");
        using var primary = Process.GetCurrentProcess();
        using var worker = Process.Start(new ProcessStartInfo(dotnet)
        {
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            ArgumentList =
            {
                "vstest", typeof(ConnectedPrimaryTests).Assembly.Location,
                $"/TestCaseFilter:FullyQualifiedName={typeof(ConnectedPrimaryTests).FullName}.{nameof(WorkerIdentifiesTheOriginalPrimary)}"
            },
            Environment = { [WorkerPipe] = pipeName }
        }) ?? throw new InvalidOperationException("Could not start the worker test.");
        var output = worker.StandardOutput.ReadToEndAsync(deadline.Token);
        var errors = worker.StandardError.ReadToEndAsync(deadline.Token);
        try
        {
            var exited = worker.WaitForExitAsync(deadline.Token);
            var connected = pipe.WaitForConnectionAsync(deadline.Token);
            if (await Task.WhenAny(connected, exited) != connected)
                throw new IOException(await output + await errors);
            await connected;
            // A valid Windows process can still decline a worker.
            foreach (var accepted in new[] { false, true })
            {
                var request = await InstanceIpcProtocol.ReadFrameAsync(pipe, deadline.Token)
                    ?? throw new IOException("Worker disconnected before hello.");
                var hello = InstanceIpcEnvelope.Response(InstanceIpcProtocol.ReadJson(request), new HelloResponse
                {
                    IsAccepted = accepted, RootProcessId = primary.Id, RootSessionId = primary.SessionId
                });
                await InstanceIpcProtocol.WriteJsonAsync(pipe, hello, deadline.Token);
                if (!accepted)
                {
                    Assert.Null(await InstanceIpcProtocol.ReadFrameAsync(pipe, deadline.Token));
                    pipe.Disconnect();
                    var reconnect = pipe.WaitForConnectionAsync(deadline.Token);
                    if (await Task.WhenAny(reconnect, exited) != reconnect)
                        throw new IOException("Worker treated a refusal as a successful connection. " + await output + await errors);
                    await reconnect;
                }
            }
            await exited;
            Assert.True(worker.ExitCode == 0, await output + await errors);
        }
        finally
        {
            if (!worker.HasExited)
            {
                worker.Kill(entireProcessTree: true);
                await worker.WaitForExitAsync();
            }
        }
    }

    /// <summary>Use the real connection loop, including its pipe, profile ownership and hello checks.</summary>
    private static async Task VerifyAsWorkerAsync(string pipe, CancellationToken ct)
    {
        // This test host runs only this method. Its peer must be the same test executable.
        Global.StartUpPath = Path.GetDirectoryName(Environment.ProcessPath)!;
        var context = new InstanceContext(BetterGiInstanceType.WebView, pipe, null, "test");
        using var services = new ServiceCollection().BuildServiceProvider();
        var monitor = new RawInputMonitor(NullLogger<RawInputMonitor>.Instance);
        await using var client = new RootProcessClient(context, services, monitor, NullLogger<RootProcessClient>.Instance);
        var connected = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        client.Connected += () => connected.TrySetResult();
        await client.StartAsync(ct);
        await connected.Task.WaitAsync(ct);

        Assert.True(client.TryGetConnectedRoot(out var root));
        Assert.NotNull(root);
        using var primary = Process.GetProcessById(root.ProcessId);
        Assert.Equal(primary.StartTime.ToUniversalTime(), root.StartedAt.UtcDateTime);
    }

    /// <summary>Creating a context later must still identify the same local process.</summary>
    [Fact]
    public void LocalEndpointRetainsWindowsCreationTime()
    {
        using var process = Process.GetCurrentProcess();
        var context = new InstanceContext(BetterGiInstanceType.Primary, "test", process.SessionId);
        Assert.Equal(process.StartTime.ToUniversalTime(), context.ToEndpoint().StartedAt.UtcDateTime);
    }

    /// <summary>The production pipe accepts connections only in interactive Windows sessions.</summary>
    private sealed class DesktopSessionFactAttribute : FactAttribute
    {
        /// <summary>Report a skipped test on a headless build agent.</summary>
        public DesktopSessionFactAttribute()
        {
            using var current = Process.GetCurrentProcess();
            if (!OperatingSystem.IsWindows() || current.SessionId == 0)
                Skip = "Needs an interactive Windows session.";
        }
    }
}

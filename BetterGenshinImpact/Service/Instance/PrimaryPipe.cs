using System;
using System.ComponentModel;
using System.IO;
using System.IO.Pipes;
using System.Security.Principal;
using System.Threading;
using System.Threading.Tasks;

namespace BetterGenshinImpact.Service.Instance;

/// <summary>Identify the primary before sending it arguments or using its profile.</summary>
internal static class PrimaryPipe
{
    /// <summary>Open an identified connection. Its owner is responsible for disposing the returned stream.</summary>
    internal static async Task<(NamedPipeClientStream Client, string Directory, InstanceEndpoint Primary)> ConnectAsync(
        string name, CancellationToken ct, InstanceContext? worker = null)
    {
        var stream = new NamedPipeClientStream(".", name, PipeDirection.InOut,
            PipeOptions.Asynchronous | PipeOptions.WriteThrough, TokenImpersonationLevel.Identification);
        try
        {
            await stream.ConnectAsync(ct).ConfigureAwait(false);
            if (!InstancePipePeerInfo.TryGetServerProcessAndSession(stream.SafePipeHandle, out var pid, out var session) ||
                pid <= 0 || pid == Environment.ProcessId || session <= 0)
            {
                throw new IOException("Could not identify the primary at the other end of the pipe.");
            }

            using var server = InstanceProcess.Open(pid);
            if (server is null)
                throw new IOException("The primary closed the connection.");

            try
            {
                if (worker is not null && !SessionsMatch(worker, session))
                {
                    throw new InvalidOperationException("The primary is in the wrong Windows session.");
                }

                var directory = server.VerifyBetterGiPeer();
                if (!server.InSession(session))
                    throw new IOException("The primary's session ended.");

                // Use the handle that passed the peer checks. The root may have started long before this connection.
                var primary = new InstanceEndpoint
                {
                    InstanceType = BetterGiInstanceType.Primary,
                    ProcessId = pid,
                    WindowsSessionId = session,
                    StartedAt = server.Created
                };
                return (stream, directory, primary);
            }
            catch (Win32Exception exception) when (server.Wait())
            {
                throw new IOException("The primary exited during the connection.", exception);
            }
        }
        catch
        {
            await stream.DisposeAsync().ConfigureAwait(false);
            throw;
        }
    }

    /// <summary>A cloud worker stays on the main desktop. An RDP worker must be on another desktop.</summary>
    private static bool SessionsMatch(InstanceContext worker, int session) => worker.InstanceType switch
    {
        BetterGiInstanceType.WebView => session == worker.WindowsSessionId,
        BetterGiInstanceType.ChildSession => session != worker.WindowsSessionId,
        _ => false
    };
}

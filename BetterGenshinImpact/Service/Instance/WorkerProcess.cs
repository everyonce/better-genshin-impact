using System;
using System.ComponentModel;
using System.Diagnostics;

namespace BetterGenshinImpact.Service.Instance;

/// <summary>Identify a particular background worker, even after another process reuses its PID.</summary>
internal static class WorkerProcess
{
    /// <summary>Use the process returned by launch or identified by Windows at the pipe.</summary>
    internal static InstanceEndpoint Read(Process process, BetterGiInstanceType role, string account)
    {
        ArgumentException.ThrowIfNullOrEmpty(account);
        if (role is not (BetterGiInstanceType.ChildSession or BetterGiInstanceType.WebView))
            throw new InvalidOperationException("Expected a background worker.");

        // Hold the same handle while reading and while the caller uses the result.
        _ = process.SafeHandle;
        var endpoint = new InstanceEndpoint
        {
            ProcessId = process.Id,
            WindowsSessionId = process.SessionId,
            StartedAt = process.StartTime.ToUniversalTime(),
            InstanceType = role,
            AccountId = account
        };
        if (endpoint.WindowsSessionId <= 0 || process.HasExited)
            throw new InvalidOperationException("The worker is no longer in an interactive session.");
        return endpoint;
    }

    /// <summary>Compare the worker's process and account without relying on object identity.</summary>
    internal static bool Matches(InstanceEndpoint a, InstanceEndpoint? b) =>
        b is not null && a.ProcessId == b.ProcessId && a.StartedAt == b.StartedAt &&
        a.WindowsSessionId == b.WindowsSessionId && a.InstanceType == b.InstanceType && a.AccountId == b.AccountId;

    /// <summary>An idle worker may name a successor only in its own account, role and session.</summary>
    internal static bool CanReplace(InstanceEndpoint current, InstanceEndpoint? next) =>
        next is { ProcessId: > 0 } && next.ProcessId != current.ProcessId &&
        next.StartedAt > current.StartedAt && current.WindowsSessionId == next.WindowsSessionId &&
        current.InstanceType == next.InstanceType && current.AccountId == next.AccountId;

    /// <summary>Return a handle to a live BetterGI worker. Access failures propagate.</summary>
    internal static InstanceProcess? Open(InstanceEndpoint endpoint, bool forShutdown = false)
    {
        var process = InstanceProcess.Open(endpoint.ProcessId, forShutdown);
        if (process is null)
            return null;

        try
        {
            if (endpoint.InstanceType is BetterGiInstanceType.ChildSession or BetterGiInstanceType.WebView &&
                endpoint.WindowsSessionId > 0 && process.Created == endpoint.StartedAt &&
                process.InSession(endpoint.WindowsSessionId))
            {
                process.VerifyBetterGiPeer();
                return process;
            }
        }
        catch (Win32Exception) when (process.Wait())
        {
            // The peer exited while Windows was checking its image or token.
        }
        catch
        {
            process.Dispose();
            throw;
        }

        process.Dispose();
        return null;
    }
}

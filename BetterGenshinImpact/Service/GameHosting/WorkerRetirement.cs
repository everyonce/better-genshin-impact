using System;
using System.Diagnostics;
using System.Threading;
using BetterGenshinImpact.Service.Instance;

namespace BetterGenshinImpact.Service.GameHosting;

/// <summary>Tell the primary what happened to the worker during a verified restart.</summary>
internal sealed class WorkerRetirement
{
    /// <summary>Set only after the new process has started.</summary>
    private volatile bool _replacing;

    /// <summary>The new worker, if its Windows identity was read successfully.</summary>
    private InstanceEndpoint? _successor;

    /// <summary>Record the process before the caller releases its handle.</summary>
    internal void Replacing(InstanceEndpoint current, Process next)
    {
        _replacing = true;
        var candidate = WorkerProcess.Read(next, current.InstanceType, current.AccountId!);
        if (!WorkerProcess.CanReplace(current, candidate))
            throw new InvalidOperationException("The replacement did not start in this account's Windows session.");
        if (Interlocked.CompareExchange(ref _successor, candidate, null) is not null)
            throw new InvalidOperationException("Another replacement was already launched.");
    }

    /// <summary>Keep the session open even if the successor exited before identification.</summary>
    internal GameReport FinalReport(GameReport current) => current with
    {
        IsExiting = !_replacing,
        Successor = Volatile.Read(ref _successor)
    };
}

using System.Linq;
using System;
using System.Threading;
using System.Threading.Tasks;
using BetterGenshinImpact.Helpers;

namespace BetterGenshinImpact.Service.ChildSession;

/// <summary>One immutable startup intent shared by the connection continuation and login callback.</summary>
internal sealed class ChildSessionStartupOperation(long generation, string mode, CancellationToken cancellationToken, string? accountId = null,
    CommandLineOptions? commandLine = null)
{
    /// <summary>Start only BetterGI's authenticated endpoint, without attaching or launching Genshin.</summary>
    internal const string ControlEndpoint = "controlEndpoint";
    /// <summary>Start the automated child and its game lifecycle.</summary>
    internal const string GameRuntime = "gameRuntime";
    /// <summary>Exact operation generation; delayed callbacks cannot adopt a subsequent request.</summary>
    internal long Generation { get; } = generation;
    /// <summary>Validated mode remains fixed for the operation's lifetime.</summary>
    internal string Mode { get; } = IsSupported(mode) ? mode : throw new ArgumentException("Unsupported child startup mode.", nameof(mode));

    /// <summary>Which account was requested, including an explicit choice on a multi-account desktop.</summary>
    internal string? AccountId { get; } = accountId;

    /// <summary>The CLI request to deliver after the chosen RDP worker opens, if this start came from a shortcut.</summary>
    internal CommandLineOptions? CommandLine { get; } = commandLine;

    /// <summary>Only identical launch requests may share an in-progress operation.</summary>
    internal bool Matches(string requestedMode, string? requestedAccount, CommandLineOptions? requestedCommand = null)
    {
        if (AccountId != requestedAccount) return false;

        if (CommandLine is null && requestedCommand is null)
        {
            // Remote clients read Mode and can explicitly start the game after joining an endpoint bootstrap.
            return CanJoin(requestedMode, Mode);
        }

        // A shortcut cannot finish a different request after it exits. Only acknowledge an identical launch.
        return Mode == requestedMode && CommandLine is { } cli && requestedCommand is { } other
            && cli.Action == other.Action && cli.PuloniaPlanId == other.PuloniaPlanId
            && cli.OneDragonConfigName == other.OneDragonConfigName && cli.Accounts.SequenceEqual(other.Accounts)
            && cli.GroupNames.SequenceEqual(other.GroupNames);
    }
    /// <summary>The startup workflow owns cancellation, independently of a control pipe request.</summary>
    internal CancellationToken CancellationToken { get; } = cancellationToken;
    /// <summary>Retain the first launch outcome, including uncertain failure, rather than redispatching.</summary>
    private Task? _dispatch;

    /// <summary>Strict wire values; omitted requests are normalized separately to the legacy game startup.</summary>
    internal static bool IsSupported(string? mode) => mode is ControlEndpoint or GameRuntime;

    /// <summary>Automation without a start action is endpoint-only; explicit start retains game startup.</summary>
    internal static string FromAction(CommandLineAction action) => action switch
    {
        CommandLineAction.None => ControlEndpoint,
        CommandLineAction.Start or CommandLineAction.StartOneDragon or CommandLineAction.StartGroups or CommandLineAction.PuloniaRun => GameRuntime,
        _ => throw new ArgumentOutOfRangeException(nameof(action))
    };

    /// <summary>A game request can finish an endpoint bootstrap explicitly; endpoint-only requests cannot join game startup.</summary>
    internal static bool CanJoin(string requested, string? active) => IsSupported(requested) && IsSupported(active)
        && (requested == GameRuntime || active == ControlEndpoint);

    /// <summary>Validate the captured generation after acquiring the shared launch gate, then dispatch at most once.</summary>
    internal async Task DispatchAsync(SemaphoreSlim gate, Func<bool> isCurrent, Func<Task> dispatch)
    {
        await gate.WaitAsync(CancellationToken);
        try
        {
            CancellationToken.ThrowIfCancellationRequested();
            if (!isCurrent()) throw new OperationCanceledException("The child startup operation was superseded.");
            _dispatch ??= InvokeAsync(dispatch);
            await _dispatch;
        }
        finally { gate.Release(); }
    }

    /// <summary>Preserve a synchronous launch exception as the shared terminal outcome too.</summary>
    private static async Task InvokeAsync(Func<Task> dispatch) => await dispatch();
}

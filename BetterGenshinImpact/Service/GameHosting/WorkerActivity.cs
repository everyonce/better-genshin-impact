using System;
using System.Threading;
using System.Threading.Tasks;

namespace BetterGenshinImpact.Service.GameHosting;

/// <summary>Keep an account worker alive while it has accepted work or is still queuing a run.</summary>
public sealed class WorkerActivity
{
    /// <summary>Serialize upgrades with the acceptance of new work.</summary>
    private readonly Lock _gate = new();

    /// <summary>Operations currently using this worker.</summary>
    private int _active;

    /// <summary>Kept until a launch fails or the worker shuts down.</summary>
    private bool _retiring;

    /// <summary>
    /// Check work that has started but may still be writing its first checkpoint.
    /// A successful retirement holds this same gate through the idle check.
    /// </summary>
    internal bool HasActiveWork
    {
        get { lock (_gate) return _active != 0; }
    }


    /// <summary>Take a reference before dispatching, even if the work hasn't reached the UI thread.</summary>
    internal IDisposable Begin()
    {
        lock (_gate)
        {
            if (_retiring)
            {
                throw new InvalidOperationException("This worker is changing builds. Wait for it to reconnect.");
            }

            ++_active;
            return new Ticket(this);
        }
    }

    /// <summary>Close admission only if the worker and queue are idle.</summary>
    /// <param name="queueIsIdle">Read Pulonia's queue. Its lock never needs to acquire this lock.</param>
    internal bool TryRetire(Func<bool> queueIsIdle)
    {
        lock (_gate)
        {
            if (_retiring || _active > 0 || !queueIsIdle())
                return false;

            _retiring = true;
            return true;
        }
    }

    /// <summary>Reopen admission only after an unsuccessful restart.</summary>
    internal void AbortRetirement()
    {
        lock (_gate)
        {
            _retiring = false;
        }
    }

    /// <summary>Count accepted work until it actually finishes on the dispatcher or thread pool.</summary>
    internal void Queue(Action<Func<Task>> submit, Func<Task> work)
    {
        var ticket = Begin();
        try
        {
            submit(async () =>
            {
                using (ticket)
                {
                    await work().ConfigureAwait(false);
                }
            });
        }
        catch
        {
            ticket.Dispose();
            throw;
        }
    }

    /// <summary>The caller may end an operation only once.</summary>
    private sealed class Ticket(WorkerActivity owner) : IDisposable
    {
        /// <summary>Protected by the owner's lock.</summary>
        private bool _disposed;

        /// <summary>Release the operation's reference.</summary>
        public void Dispose()
        {
            lock (owner._gate)
            {
                if (!_disposed)
                {
                    --owner._active;
                    _disposed = true;
                }
            }
        }
    }
}

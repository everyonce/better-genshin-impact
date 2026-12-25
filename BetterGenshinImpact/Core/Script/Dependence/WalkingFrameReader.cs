using System;
using System.Threading;
using System.Threading.Tasks;

namespace BetterGenshinImpact.Core.Script.Dependence;

/// <summary>
/// Read one image in parallel with a timed walk. Never wait for capture,
/// inference or cancellation on the script thread that must release W.
/// </summary>
public sealed class WalkingFrameReader
{
    /// <summary>Capture and read the HUD in the already pinned game process.</summary>
    private readonly Func<int, CancellationToken, WalkingFrame?> _capture;

    /// <summary>Same source, without OCR, so the caller can promptly check the image itself.</summary>
    private readonly Func<int, CancellationToken, WalkingFrame?>? _capturePixels;

    /// <summary>Protects the binding and the single image slot.</summary>
    private readonly object _gate = new();

    /// <summary>Session of the active RDP frame observer.</summary>
    private string? _session;

    /// <summary>Game process pinned at observer startup.</summary>
    private int _gameProcessId;

    /// <summary>Cancellation shared with the observer.</summary>
    private CancellationToken _token;

    /// <summary>Remains true until the worker has finished, even if its result is abandoned.</summary>
    private bool _reading;

    /// <summary>Walk and source frame for which the script still wants the result.</summary>
    private (string RequestId, int Frame)? _expected;

    /// <summary>The worker owns the image until it publishes it under the lock.</summary>
    private WalkingFrame? _ready;

    /// <summary>Use the session's capture source. Tests can substitute a delayed source.</summary>
    internal WalkingFrameReader(Func<int, CancellationToken, WalkingFrame?> capture,
        Func<int, CancellationToken, WalkingFrame?>? capturePixels = null)
    {
        _capture = capture;
        _capturePixels = capturePixels;
    }

    /// <summary>Only observer startup can authorize reads from a game.</summary>
    internal void Bind(string session, int gameProcessId, CancellationToken token)
    {
        lock (_gate)
        {
            Discard();
            _session = session;
            _gameProcessId = gameProcessId;
            _token = token;
        }
    }

    /// <summary>Reject new reads and any result still in flight.</summary>
    internal void Close()
    {
        lock (_gate)
        {
            _session = null;
            Discard();
        }
    }

    /// <summary>Discard a late image without waiting for its worker.</summary>
    public void Discard()
    {
        lock (_gate)
        {
            _expected = null;
            _ready?.Dispose();
            _ready = null;
        }
    }

    /// <summary>
    /// Copy one image after key release. Return it only if the same game has
    /// rendered it at or after the requested time. The script owns the result.
    /// </summary>
    public WalkingFrame? CaptureAfter(string session, string epoch, long earliestRenderMs)
    {
        if (_capturePixels == null || earliestRenderMs <= 0 || string.IsNullOrWhiteSpace(epoch)) return null;

        int pid;
        CancellationToken token;
        lock (_gate)
        {
            if (_session == null || _session != session || _token.IsCancellationRequested) return null;
            (pid, token) = (_gameProcessId, _token);
        }

        // Capture outside the lock so Stop can cancel a slow provider.
        var sample = _capturePixels(pid, token);
        if (sample == null) return null;

        lock (_gate)
        {
            if (_session == session && _gameProcessId == pid && _token == token && !token.IsCancellationRequested &&
                sample.Epoch == epoch && sample.CapturedAt >= earliestRenderMs)
                return sample;
        }
        sample.Dispose();
        return null;
    }

    /// <summary>Try once. A busy reader never queues game frames.</summary>
    public bool Begin(string session, string requestId, int frame)
    {
        lock (_gate)
        {
            if (_reading || _session == null || _session != session || _token.IsCancellationRequested ||
                string.IsNullOrWhiteSpace(requestId) || frame < 1)
                return false;

            Discard();
            int pid = _gameProcessId;
            var token = _token;
            IDisposable? operation = null;
            try
            {
                // The script host drains this operation before releasing the game runtime.
                operation = ScriptHostOperations.Enter();
                _reading = true;
                _expected = (requestId, frame);
                _ = Task.Run(() =>
                {
                    using (operation)
                    {
                        WalkingFrame? sample = null;
                        try
                        {
                            sample = _capture(pid, token);
                        }
                        catch (Exception) { /* Optional capture failed. Continue with a stationary read. */ }
                        finally
                        {
                            lock (_gate)
                            {
                                if (_expected.HasValue && !token.IsCancellationRequested)
                                    _ready = sample;
                                else
                                    sample?.Dispose();
                                _reading = false;
                            }
                        }
                    }
                });
                return true;
            }
            catch
            {
                operation?.Dispose();
                _reading = false;
                _expected = null;
                return false;
            }
        }
    }

    /// <summary>Take ownership only of a ready, matching result. Never wait for the worker.</summary>
    public WalkingFrame? TryTake(string session, string requestId, int frame)
    {
        lock (_gate)
        {
            if (_token.IsCancellationRequested)
                Discard();
            if (_session == null || _session != session || _expected != (requestId, frame) || _ready == null)
                return null;

            var frameResult = _ready;
            _ready = null;
            _expected = null;
            return frameResult;
        }
    }
}
